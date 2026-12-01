import fs from 'fs';
import os from 'os';
import path from 'path';
import { RuntimeInputs } from '../core/inputs';
import { getCommandOutput, runCommand } from '../core/process';
import { ensureCleanWorkingTree, redactSecrets, sanitizeName } from '../core/actionUtils';
import {
  PullRequestRecord,
  createPullRequestWithLabels,
  findOpenPullRequestByHead,
  findPullRequestsByHead,
  updateExistingPullRequest,
} from '../integrations/githubActions';
import { createGitAuth, githubRemoteUrl } from '../integrations/git';
import { bumpWithMelangeTool, loadPackageDoc, safePackageRelativePath } from '../integrations/melange';
import { UpdateEntry } from '../types';
import { reportPackageFailure } from './failureWorkflow';
import { PackageError, PackageMap, PrWorkflowResult, PullRequestResult, WorkflowContext } from './types';

interface RepoInfo {
  owner: string;
  repo: string;
  defaultBranch: string;
  remoteUrl: string;
}

export type BranchAction = 'bump' | 'reuse-open' | 'create-missing-pr' | 'suppressed-closed' | 'unchanged-merged';

export function decideBranchAction(options: {
  branchExists: boolean;
  currentVersion: string;
  targetVersion: string;
  pullRequests: PullRequestRecord[];
}): BranchAction {
  if (!options.branchExists || options.currentVersion !== options.targetVersion) return 'bump';
  const open = options.pullRequests.find((pull) => pull.state === 'open');
  if (open) return 'reuse-open';
  if (options.pullRequests.some((pull) => pull.state === 'closed' && !pull.merged_at)) {
    return 'suppressed-closed';
  }
  if (options.pullRequests.some((pull) => Boolean(pull.merged_at))) return 'unchanged-merged';
  return 'create-missing-pr';
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function inline(value: string): string {
  return value.replace(/[\r\n`]/g, ' ').trim();
}

function pullRequestBody(ctx: WorkflowContext, repoInfo: RepoInfo, pkgName: string, update: UpdateEntry): string {
  const from = encodeURIComponent(update.from);
  const to = encodeURIComponent(update.to);
  const compare = `https://github.com/${repoInfo.owner}/${repoInfo.repo}/compare/${from}...${to}`;
  const lines = [
    `This PR updates **${inline(pkgName)}** from \`${inline(update.from)}\` to \`${inline(update.to)}\`.`,
    '',
    `- Version: ${inline(update.from)} -> ${inline(update.to)}`,
  ];
  if (update.commit) lines.push(`- Source commit: \`${inline(update.commit)}\``);
  lines.push('', `[Compare upstream versions](${compare})`);
  return lines.join('\n');
}

async function resolveRepoInfo(ctx: WorkflowContext, inputs: RuntimeInputs): Promise<RepoInfo> {
  const [owner, repo] = inputs.targetRepo.split('/');
  const { data } = await ctx.octo.rest.repos.get({ owner, repo });
  return {
    owner,
    repo,
    defaultBranch: data.default_branch || 'main',
    remoteUrl: githubRemoteUrl(inputs.targetRepo),
  };
}

function normalizeRemoteUrl(value: string): string {
  const trimmed = value.trim();
  const patterns = [
    /^https:\/\/(?:[^@/]+@)?github\.com\/([^/]+)\/([^/]+?)(?:\.git)?\/?$/i,
    /^git@github\.com:([^/]+)\/([^/]+?)(?:\.git)?$/i,
    /^ssh:\/\/git@github\.com\/([^/]+)\/([^/]+?)(?:\.git)?$/i,
  ];
  for (const pattern of patterns) {
    const match = pattern.exec(trimmed);
    if (match) return `${match[1]}/${match[2]}`.toLowerCase();
  }
  return trimmed.toLowerCase();
}

export function preflightLocalRepository(ctx: WorkflowContext, targetRepo?: string): void {
  if (!fs.existsSync(ctx.absRepoPath)) {
    throw new Error(`Repository path does not exist: ${ctx.absRepoPath}`);
  }
  const topLevel = getCommandOutput('git', ['rev-parse', '--show-toplevel'], {
    cwd: ctx.absRepoPath,
  }).trim();
  if (!topLevel) throw new Error(`Not a Git worktree: ${ctx.absRepoPath}`);
  if (fs.realpathSync(topLevel) !== fs.realpathSync(ctx.absRepoPath)) {
    throw new Error(`repo_path must point at the repository root. Expected ${topLevel}, received ${ctx.absRepoPath}.`);
  }
  if (targetRepo) verifyTargetRepository(ctx, targetRepo);
  const dirtyReason = ensureCleanWorkingTree(ctx.absRepoPath);
  if (dirtyReason) throw new Error(dirtyReason);
}

function verifyTargetRepository(ctx: WorkflowContext, targetRepo: string): void {
  const origin = getCommandOutput('git', ['config', '--get', 'remote.origin.url'], {
    cwd: ctx.absRepoPath,
  }).trim();
  if (normalizeRemoteUrl(origin) !== targetRepo.toLowerCase()) {
    throw new Error('The checked-out repository origin does not match the requested target repository.');
  }
}

function configureGitIdentity(ctx: WorkflowContext, inputs: RuntimeInputs): void {
  runCommand('git', ['config', 'user.name', inputs.gitAuthorName], {
    cwd: ctx.absRepoPath,
  });
  runCommand('git', ['config', 'user.email', inputs.gitAuthorEmail], {
    cwd: ctx.absRepoPath,
  });
}

function fetchDefaultBranch(ctx: WorkflowContext, repoInfo: RepoInfo, env: NodeJS.ProcessEnv): string {
  runCommand('git', ['fetch', '--no-tags', repoInfo.remoteUrl, `refs/heads/${repoInfo.defaultBranch}`], {
    cwd: ctx.absRepoPath,
    env,
    timeoutMs: 120_000,
  });
  return getCommandOutput('git', ['rev-parse', 'FETCH_HEAD'], {
    cwd: ctx.absRepoPath,
    env,
  }).trim();
}

function remoteBranchSha(ctx: WorkflowContext, repoInfo: RepoInfo, branch: string, env: NodeJS.ProcessEnv): string {
  const output = getCommandOutput('git', ['ls-remote', '--heads', '--', repoInfo.remoteUrl, `refs/heads/${branch}`], {
    cwd: ctx.absRepoPath,
    env,
    timeoutMs: 60_000,
  }).trim();
  if (!output) return '';
  return output.split(/\s+/)[0] || '';
}

function fetchBranch(ctx: WorkflowContext, repoInfo: RepoInfo, branch: string, env: NodeJS.ProcessEnv): string {
  const localRef = `refs/remotes/melange-updater/${branch}`;
  runCommand('git', ['fetch', '--no-tags', repoInfo.remoteUrl, `refs/heads/${branch}:${localRef}`], {
    cwd: ctx.absRepoPath,
    env,
    timeoutMs: 120_000,
  });
  return getCommandOutput('git', ['rev-parse', localRef], {
    cwd: ctx.absRepoPath,
    env,
  }).trim();
}

function removeWorktree(ctx: WorkflowContext, worktree: string): void {
  try {
    runCommand('git', ['worktree', 'remove', '--force', worktree], {
      cwd: ctx.absRepoPath,
    });
  } catch (error) {
    ctx.logger.warn(`Failed to remove temporary worktree ${worktree}: ${errorMessage(error)}`);
    fs.rmSync(worktree, { recursive: true, force: true });
    try {
      runCommand('git', ['worktree', 'prune'], { cwd: ctx.absRepoPath });
    } catch (_) {
      // Best effort cleanup only.
    }
  }
}

async function applyUpdate(
  ctx: WorkflowContext,
  inputs: RuntimeInputs,
  repoInfo: RepoInfo,
  pkgName: string,
  packageFile: string,
  update: UpdateEntry,
  worktree: string,
  env: NodeJS.ProcessEnv,
  phaseRef: { value: string },
): Promise<boolean> {
  const relativePackagePath = safePackageRelativePath(ctx.absRepoPath, packageFile);
  const worktreePackage = path.join(worktree, relativePackagePath);

  phaseRef.value = 'melange bump';
  await bumpWithMelangeTool({
    repoPath: worktree,
    packageFile: worktreePackage,
    version: update.to,
    expectedCommit: update.commit,
    getBinary: () => ctx.melangeInstaller.getBinary(),
  });

  phaseRef.value = 'git commit';
  runCommand('git', ['add', '--', relativePackagePath], { cwd: worktree, env });
  const changedFiles = getCommandOutput('git', ['diff', '--cached', '--name-only', '-z'], {
    cwd: worktree,
    env,
  })
    .split('\0')
    .filter(Boolean);
  if (changedFiles.length === 0) {
    ctx.logger.info(`${pkgName}: no changes to commit after applying update.`);
    return false;
  }
  if (changedFiles.length !== 1 || changedFiles[0] !== relativePackagePath) {
    throw new Error(`Unexpected staged paths for ${pkgName}: ${changedFiles.join(', ') || '(none)'}`);
  }

  runCommand('git', ['commit', '-m', `chore(update): automatic update for ${pkgName}`], {
    cwd: worktree,
    env,
  });

  phaseRef.value = 'git push';
  runCommand('git', ['push', repoInfo.remoteUrl, `HEAD:refs/heads/melange-update-${sanitizeName(pkgName)}`], {
    cwd: worktree,
    env,
    timeoutMs: 120_000,
  });
  return true;
}

async function upsertPullRequest(
  ctx: WorkflowContext,
  inputs: RuntimeInputs,
  repoInfo: RepoInfo,
  pkgName: string,
  update: UpdateEntry,
  branch: string,
  pullRequests: PullRequestRecord[],
  phaseRef: { value: string },
): Promise<PullRequestResult> {
  phaseRef.value = 'PR creation';
  const title = `Automated update for ${inline(pkgName)}`;
  const body = pullRequestBody(ctx, repoInfo, pkgName, update);
  const existingOpen =
    pullRequests.find((pull) => pull.state === 'open') ||
    (await findOpenPullRequestByHead({
      octo: ctx.octo,
      owner: repoInfo.owner,
      repo: repoInfo.repo,
      head: branch,
    }));

  if (existingOpen) {
    const changed = await updateExistingPullRequest(ctx.octo, repoInfo.owner, repoInfo.repo, existingOpen, {
      title,
      body,
      labels: inputs.githubLabels,
      reviewer: inputs.githubReviewer,
    });
    ctx.logger.info(`${pkgName}: ${changed ? 'updated' : 'reused'} existing PR ${existingOpen.html_url}`);
    return {
      name: pkgName,
      url: existingOpen.html_url,
      status: changed ? 'updated' : 'reused',
    };
  }

  const created = await createPullRequestWithLabels({
    octo: ctx.octo,
    owner: repoInfo.owner,
    repo: repoInfo.repo,
    title,
    head: branch,
    base: repoInfo.defaultBranch,
    body,
    labels: inputs.githubLabels,
    reviewer: inputs.githubReviewer,
  });
  return { name: pkgName, url: created.html_url, status: 'created' };
}

export async function runPrWorkflow(
  ctx: WorkflowContext,
  inputs: RuntimeInputs,
  packages: PackageMap,
  nonManualUpdates: Array<[string, UpdateEntry]>,
): Promise<PrWorkflowResult> {
  const pullRequests: PullRequestResult[] = [];
  const failedPackages: string[] = [];
  const packageErrors: PackageError[] = [];

  preflightLocalRepository(ctx);
  const repoInfo = await resolveRepoInfo(ctx, inputs);
  verifyTargetRepository(ctx, inputs.targetRepo);
  configureGitIdentity(ctx, inputs);

  const branchOwners = new Map<string, string>();
  for (const [name] of nonManualUpdates) {
    const branch = sanitizeName(name);
    const owner = branchOwners.get(branch);
    if (owner && owner !== name) {
      const message = `Package names "${owner}" and "${name}" map to the same branch name.`;
      packageErrors.push({ name, phase: 'branch naming', message });
      failedPackages.push(name);
    } else {
      branchOwners.set(branch, name);
    }
  }

  const auth = createGitAuth(inputs.token, ctx.logger);
  const worktreeRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'melange-updater-worktrees-'));
  const worktrees = new Set<string>();

  try {
    const defaultSha = fetchDefaultBranch(ctx, repoInfo, auth.env);
    for (const [name, update] of nonManualUpdates) {
      if (failedPackages.includes(name)) continue;
      const pkg = packages[name];
      if (!pkg) {
        const message = 'Package metadata not found.';
        packageErrors.push({ name, phase: 'PR workflow', message });
        failedPackages.push(name);
        continue;
      }

      const branch = `melange-update-${sanitizeName(name)}`;
      const phaseRef = { value: 'PR preflight' };
      let worktree = '';

      try {
        const remoteSha = remoteBranchSha(ctx, repoInfo, branch, auth.env);
        const branchExists = Boolean(remoteSha);
        const baseSha = branchExists ? fetchBranch(ctx, repoInfo, branch, auth.env) : defaultSha;

        worktree = fs.mkdtempSync(path.join(worktreeRoot, 'pkg-'));
        fs.rmdirSync(worktree);
        runCommand('git', ['worktree', 'add', '--detach', worktree, baseSha], {
          cwd: ctx.absRepoPath,
          env: auth.env,
        });
        worktrees.add(worktree);

        const relativePackagePath = safePackageRelativePath(ctx.absRepoPath, pkg.file);
        const worktreePackage = path.join(worktree, relativePackagePath);
        phaseRef.value = 'branch inspection';
        const branchDoc = loadPackageDoc(worktreePackage);
        const branchVersion = branchDoc?.package?.version || branchDoc?.Package?.version || '';
        const pullRequestHistory = await findPullRequestsByHead({
          octo: ctx.octo,
          owner: repoInfo.owner,
          repo: repoInfo.repo,
          head: branch,
        });
        const action = decideBranchAction({
          branchExists,
          currentVersion: branchVersion,
          targetVersion: update.to,
          pullRequests: pullRequestHistory,
        });
        ctx.logger.info(`${name}: branch state is ${action}.`);

        if (action === 'suppressed-closed') {
          const closed = pullRequestHistory.find((pull) => pull.state === 'closed' && !pull.merged_at);
          ctx.logger.info(`${name}: target version PR was closed; not reopening it.`);
          if (closed) {
            pullRequests.push({
              name,
              url: closed.html_url,
              status: 'suppressed',
            });
          }
          continue;
        }
        if (action === 'unchanged-merged') {
          ctx.logger.info(`${name}: target version was already merged.`);
          continue;
        }
        if (action === 'reuse-open') {
          const result = await upsertPullRequest(
            ctx,
            inputs,
            repoInfo,
            name,
            update,
            branch,
            pullRequestHistory,
            phaseRef,
          );
          pullRequests.push(result);
          continue;
        }
        if (action === 'create-missing-pr') {
          const result = await upsertPullRequest(
            ctx,
            inputs,
            repoInfo,
            name,
            update,
            branch,
            pullRequestHistory,
            phaseRef,
          );
          pullRequests.push(result);
          continue;
        }

        const pushed = await applyUpdate(ctx, inputs, repoInfo, name, pkg.file, update, worktree, auth.env, phaseRef);
        if (!pushed) continue;

        const result = await upsertPullRequest(
          ctx,
          inputs,
          repoInfo,
          name,
          update,
          branch,
          pullRequestHistory,
          phaseRef,
        );
        pullRequests.push(result);
      } catch (error) {
        const safeMessage = redactSecrets(errorMessage(error));
        ctx.logger.warn(`Failed ${name} during ${phaseRef.value}: ${safeMessage}`);
        packageErrors.push({
          name,
          phase: phaseRef.value,
          message: safeMessage,
        });
        await reportPackageFailure(ctx, inputs, name, phaseRef.value, safeMessage);
        failedPackages.push(name);
      } finally {
        if (worktree) {
          removeWorktree(ctx, worktree);
          worktrees.delete(worktree);
        }
      }
    }
  } finally {
    for (const worktree of worktrees) removeWorktree(ctx, worktree);
    fs.rmSync(worktreeRoot, { recursive: true, force: true });
    auth.cleanup();
  }

  return { pullRequests, failedPackages, packageErrors };
}
