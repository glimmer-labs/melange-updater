import * as core from '@actions/core';
import { getCommandOutput } from '../core/process';
import { normalizeGitRemote } from '../integrations/git';
import type { ProviderServices } from './githubConditionalClient';

const COMMIT_PATTERN = /^[0-9a-fA-F]{7,64}$/;

function resolveRemoteRef(repoUrl: string, ref: string): string {
  if (!repoUrl || !ref) return '';
  try {
    const output = getCommandOutput('git', ['ls-remote', '--', normalizeGitRemote(repoUrl), ref], {
      timeoutMs: 60_000,
      maxBuffer: 64 * 1024 * 1024,
    });
    const first = output.trim().split(/\r?\n/).find(Boolean);
    return first ? first.split(/\s+/)[0] || '' : '';
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    core.warning(`Failed to resolve ref ${ref} from ${repoUrl}: ${message}`);
    return '';
  }
}

export function resolveBranchHead(repoUrl: string, branch: string): string {
  return resolveRemoteRef(repoUrl, `refs/heads/${branch}`);
}

export function resolveTagCommit(repoUrl: string, tag: string): string {
  if (!repoUrl || !tag) return '';
  try {
    const output = getCommandOutput(
      'git',
      ['ls-remote', '--', normalizeGitRemote(repoUrl), `refs/tags/${tag}`, `refs/tags/${tag}^{}`],
      { timeoutMs: 60_000, maxBuffer: 64 * 1024 * 1024 },
    );
    const refs = new Map<string, string>();
    for (const line of output.split(/\r?\n/)) {
      const [sha, ref] = line.trim().split(/\s+/);
      if (sha && ref) refs.set(ref, sha);
    }
    return refs.get(`refs/tags/${tag}^{}`) || refs.get(`refs/tags/${tag}`) || '';
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    core.warning(`Failed to resolve tag ${tag} from ${repoUrl}: ${message}`);
    return '';
  }
}

interface GithubCommitResponse {
  data: { sha?: string };
}

interface GithubReleaseResponse {
  data: { target_commitish?: string };
}

export interface ResolveExpectedCommitArgs {
  source: string;
  tag?: string;
  tagCandidates?: string[];
  repoUrl?: string;
  branch?: string;
  owner?: string;
  repo?: string;
  octo: {
    rest: {
      repos: {
        getCommit(params: { owner: string; repo: string; ref: string }): Promise<GithubCommitResponse>;
        getReleaseByTag?(params: { owner: string; repo: string; tag: string }): Promise<GithubReleaseResponse>;
      };
    };
  };
  services?: ProviderServices;
  packageName: string;
}

async function resolveGithubCommit(
  owner: string,
  repo: string,
  ref: string,
  octo: ResolveExpectedCommitArgs['octo'],
  services?: ProviderServices,
): Promise<string> {
  if (services) return services.github.getCommit(owner, repo, ref);
  const { data } = await octo.rest.repos.getCommit({ owner, repo, ref });
  return data.sha || '';
}

async function resolveTagCommitCached(repoUrl: string, tag: string, services?: ProviderServices): Promise<string> {
  if (!services) return resolveTagCommit(repoUrl, tag);
  return services.memoizer.getOrCreate(`git-commit|${normalizeGitRemote(repoUrl)}|refs/tags/${tag}`, async () =>
    resolveTagCommit(repoUrl, tag),
  );
}

async function resolveBranchHeadCached(repoUrl: string, branch: string, services?: ProviderServices): Promise<string> {
  if (!services) return resolveBranchHead(repoUrl, branch);
  return services.memoizer.getOrCreate(`git-commit|${normalizeGitRemote(repoUrl)}|refs/heads/${branch}`, async () =>
    resolveBranchHead(repoUrl, branch),
  );
}

export async function resolveExpectedCommit({
  source,
  tag,
  tagCandidates = [],
  repoUrl,
  branch,
  owner,
  repo,
  octo,
  services,
  packageName,
}: ResolveExpectedCommitArgs): Promise<string> {
  const tagsToTry = Array.from(
    new Set([...(tagCandidates || []), tag].filter((value): value is string => Boolean(value))),
  );
  const primaryTag = tag || tagsToTry[0] || '';
  let commitSha = '';
  let lastError: unknown;

  if (source === 'github' && tagsToTry.length && owner && repo) {
    for (const tagName of tagsToTry) {
      try {
        commitSha = await resolveGithubCommit(owner, repo, tagName, octo, services);
        if (commitSha) return commitSha;
      } catch (error) {
        lastError = error;
      }
    }

    if (primaryTag) {
      try {
        const target = services
          ? await services.github.getReleaseTarget(owner, repo, primaryTag)
          : (await octo.rest.repos.getReleaseByTag?.({ owner, repo, tag: primaryTag }))?.data.target_commitish || '';
        if (COMMIT_PATTERN.test(target)) return target;
        if (target) {
          commitSha = await resolveGithubCommit(owner, repo, target, octo, services);
          if (commitSha) return commitSha;
        }
      } catch (_) {
        // Fall through to git tag resolution.
      }
    }

    const fallbackRepo = `https://github.com/${owner}/${repo}.git`;
    for (const tagName of tagsToTry) {
      commitSha = await resolveTagCommitCached(fallbackRepo, tagName, services);
      if (commitSha) return commitSha;
    }

    if (!commitSha && lastError) {
      const message = lastError instanceof Error ? lastError.message : String(lastError);
      core.warning(`${packageName}: failed to resolve commit for GitHub tags [${tagsToTry.join(', ')}]: ${message}`);
    }
  } else if (source === 'git' && repoUrl && tagsToTry.length) {
    for (const tagName of tagsToTry) {
      commitSha = await resolveTagCommitCached(repoUrl, tagName, services);
      if (commitSha) return commitSha;
    }
  } else if (source === 'release-monitor' && repoUrl && branch) {
    commitSha = await resolveBranchHeadCached(repoUrl, branch, services);
  }

  return commitSha;
}
