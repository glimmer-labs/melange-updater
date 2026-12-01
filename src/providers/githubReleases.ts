import { Octokit } from '@octokit/rest';
import { pickHighestVersion } from '../discovery/version';
import type { ProviderServices } from './githubConditionalClient';

export interface GithubReleaseOptions {
  useTag?: boolean;
  tagFilterPrefix?: string;
  tag_filter_prefix?: string;
  tagFilterContains?: string;
  tag_filter_contains?: string;
}

interface ReleaseLike {
  draft?: boolean;
  prerelease?: boolean;
  tag_name?: string | null;
  name?: string | null;
}

interface TagLike {
  name?: string;
}

function filters(options: GithubReleaseOptions): {
  prefix: string;
  contains: string;
} {
  return {
    prefix: options.tagFilterPrefix || options.tag_filter_prefix || '',
    contains: options.tagFilterContains || options.tag_filter_contains || '',
  };
}

function matches(value: string, options: GithubReleaseOptions): boolean {
  const { prefix, contains } = filters(options);
  if (prefix && !value.startsWith(prefix)) return false;
  if (contains && !value.includes(contains)) return false;
  return true;
}

export async function getGithubReleaseVersions(
  owner: string,
  repo: string,
  octo?: Octokit,
  options: GithubReleaseOptions = {},
  services?: ProviderServices,
): Promise<string[]> {
  const client = octo || new Octokit();

  if (options.useTag) {
    const tags = services
      ? ((await services.github.getRawTags(owner, repo)) as TagLike[])
      : ((await client.paginate(client.rest.repos.listTags, {
          owner,
          repo,
          per_page: 100,
        })) as TagLike[]);
    return (tags || []).map((tag) => tag.name || '').filter((name) => name && matches(name, options));
  }

  const releases = services
    ? ((await services.github.getRawReleases(owner, repo)) as ReleaseLike[])
    : ((await client.paginate(client.rest.repos.listReleases, {
        owner,
        repo,
        per_page: 100,
      })) as ReleaseLike[]);
  return (releases || [])
    .filter((release) => !release.draft && !release.prerelease)
    .map((release) => release.tag_name || release.name || '')
    .filter((name) => name && matches(name, options));
}

function looksPrerelease(version: string): boolean {
  return /(?:alpha|beta|rc|dev|preview|snapshot|nightly)(?:[._+-]?\d|$)/i.test(version);
}

export async function getLatestGithubRelease(
  owner: string,
  repo: string,
  octo?: Octokit,
  options: GithubReleaseOptions = {},
  services?: ProviderServices,
): Promise<string> {
  const versions = await getGithubReleaseVersions(owner, repo, octo, options, services);
  const stable = versions.filter((version) => !looksPrerelease(version));
  return pickHighestVersion(stable.length > 0 ? stable : versions) || '';
}
