import { Octokit } from '@octokit/rest';
import { resolveExpectedCommit } from '../providers/commitResolver';
import { getGitTags } from '../providers/gitTags';
import { getGithubReleaseVersions } from '../providers/githubReleases';
import type { ProviderServices } from '../providers/githubConditionalClient';
import { getGitBranchFromPipeline, getGitRepoFromPipeline } from './pipeline';
import { getReleaseVersions } from '../providers/releaseMonitor';
import { applyTransforms, shouldIgnoreVersion } from './transform';
import { normalizeKeys } from './updateConfig';
import { compareVersionStrings, isNewerVersion } from './version';
import { PackageInfo, UpdateConfig, UpdateEntry } from '../types';
import { createLogger, Logger } from '../core/logger';

interface DiscoverPackageUpdateArgs {
  name: string;
  pkg: PackageInfo;
  octo: Octokit;
  releaseMonitorToken: string;
  logger?: Logger;
  services?: ProviderServices;
}

interface VersionCandidate {
  rawVersion: string;
  source: 'release-monitor' | 'github' | 'git';
  repoUrl: string;
  branch: string;
  owner: string;
  repo: string;
}

interface SelectedCandidate {
  candidate: VersionCandidate;
  version: string;
}

function selectCandidate(
  candidates: VersionCandidate[],
  currentVersion: string,
  updateCfg: UpdateConfig,
  log: Logger,
): SelectedCandidate | null {
  let selected: SelectedCandidate | null = null;

  for (const candidate of candidates) {
    const transformed = applyTransforms(updateCfg, candidate.rawVersion);
    if (!transformed) {
      log.warn(`ignoring ${candidate.rawVersion}: transforms produced an empty version`);
      continue;
    }
    if (shouldIgnoreVersion(updateCfg, transformed, candidate.rawVersion)) {
      log.info(`version ${transformed} ignored by ignore-regex-patterns`);
      continue;
    }
    if (!isNewerVersion(currentVersion, transformed)) continue;

    if (!selected || compareVersionStrings(transformed, selected.version) > 0) {
      selected = { candidate, version: transformed };
    }
  }

  return selected;
}

function packageRequiresExpectedCommit(pkg: PackageInfo): boolean {
  return Boolean(
    pkg.doc.pipeline?.some((step) => step?.uses === 'git-checkout' && Boolean(step.with?.['expected-commit'])),
  );
}

export async function discoverPackageUpdate({
  name,
  pkg,
  octo,
  releaseMonitorToken,
  logger,
  services,
}: DiscoverPackageUpdateArgs): Promise<UpdateEntry | null> {
  const log = logger || createLogger(`discover:${name}`);
  const updateCfg = normalizeKeys(pkg.doc.update || {}) as UpdateConfig;

  if (updateCfg.enabled === false) {
    log.info('update.enabled is false - skipping');
    return null;
  }

  const isManual = updateCfg.manual === true;
  const currentVersion = pkg.doc.package?.version || pkg.doc.Package?.version || '';
  if (!currentVersion) {
    throw new Error('Package metadata has no version.');
  }

  let selected: SelectedCandidate | null = null;

  if (updateCfg.release_monitor?.identifier) {
    log.info(`querying release-monitor id ${updateCfg.release_monitor.identifier}`);
    const versions = await getReleaseVersions(updateCfg.release_monitor.identifier, {
      token: releaseMonitorToken,
      version_filter_prefix: updateCfg.release_monitor.version_filter_prefix,
      version_filter_contains: updateCfg.release_monitor.version_filter_contains,
    });
    const repoUrl = updateCfg.git?.repository || getGitRepoFromPipeline(pkg.doc);
    const branch = updateCfg.git?.branch || getGitBranchFromPipeline(pkg.doc);
    selected = selectCandidate(
      versions.map((rawVersion) => ({
        rawVersion,
        source: 'release-monitor',
        repoUrl,
        branch,
        owner: '',
        repo: '',
      })),
      currentVersion,
      updateCfg,
      log,
    );
  }

  if (!selected && updateCfg.github?.identifier) {
    const [owner, repo, extra] = (updateCfg.github.identifier || '').split('/');
    if (!owner || !repo || extra) {
      throw new Error(`Invalid update.github.identifier "${updateCfg.github.identifier}".`);
    }
    log.info(`querying GitHub releases ${owner}/${repo}`);
    const versions = await getGithubReleaseVersions(
      owner,
      repo,
      octo,
      {
        useTag: !!updateCfg.github.use_tag,
        tag_filter_prefix: updateCfg.github.tag_filter_prefix,
        tag_filter_contains: updateCfg.github.tag_filter_contains || updateCfg.github.tag_filter,
      },
      services,
    );
    selected = selectCandidate(
      versions.map((rawVersion) => ({
        rawVersion,
        source: 'github',
        repoUrl: `https://github.com/${owner}/${repo}.git`,
        branch: '',
        owner,
        repo,
      })),
      currentVersion,
      updateCfg,
      log,
    );
  }

  if (!selected && updateCfg.git) {
    const repoUrl = updateCfg.git.repository || getGitRepoFromPipeline(pkg.doc);
    if (!repoUrl) {
      throw new Error('update.git has no repository and the pipeline has no git-checkout repository.');
    }
    log.info(`querying git tags from ${repoUrl}`);
    const versions = getGitTags(repoUrl, {
      tag_filter_prefix: updateCfg.git.tag_filter_prefix,
      tag_filter_contains: updateCfg.git.tag_filter_contains || updateCfg.git.tag_filter,
    });
    const branch = updateCfg.git.branch || getGitBranchFromPipeline(pkg.doc) || '';
    selected = selectCandidate(
      versions.map((rawVersion) => ({
        rawVersion,
        source: 'git',
        repoUrl,
        branch,
        owner: '',
        repo: '',
      })),
      currentVersion,
      updateCfg,
      log,
    );
  }

  if (!selected) {
    log.info('no eligible candidate version found');
    return null;
  }

  const { candidate, version: transformed } = selected;
  log.info(`latest raw=${candidate.rawVersion} transformed=${transformed}`);
  log.info(`will update ${currentVersion} -> ${transformed}${isManual ? ' (manual)' : ''}`);

  let commitSha = '';
  if (!isManual) {
    const tagCandidates =
      candidate.source === 'github' || candidate.source === 'git'
        ? Array.from(new Set([candidate.rawVersion, transformed].filter((value) => Boolean(value))))
        : [];
    commitSha = await resolveExpectedCommit({
      source: candidate.source,
      tag: candidate.rawVersion,
      tagCandidates,
      repoUrl: candidate.repoUrl,
      branch: candidate.branch,
      owner: candidate.owner,
      repo: candidate.repo,
      octo,
      services,
      packageName: name,
    });

    if (commitSha && !/^[0-9a-fA-F]{7,64}$/.test(commitSha)) {
      throw new Error(`Resolved expected commit is not a valid Git SHA: ${commitSha}`);
    }
    if (!commitSha && packageRequiresExpectedCommit(pkg)) {
      throw new Error(
        `Could not resolve the expected commit for ${candidate.rawVersion}; refusing to publish stale source metadata.`,
      );
    }
  }

  return {
    from: currentVersion,
    to: transformed,
    file: pkg.file,
    manual: isManual,
    commit: commitSha,
  };
}
