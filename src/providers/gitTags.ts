import { getCommandOutput } from '../core/process';
import { normalizeGitRemote } from '../integrations/git';
import { pickHighestVersion } from '../discovery/version';

export interface TagOptions {
  tag_filter_prefix?: string;
  tagFilterPrefix?: string;
  tag_filter_contains?: string;
  tagFilterContains?: string;
}

export function getGitTags(repoUrl: string, opts: TagOptions = {}): string[] {
  if (!repoUrl) return [];
  const output = getCommandOutput('git', ['ls-remote', '--tags', '--', normalizeGitRemote(repoUrl)], {
    timeoutMs: 60_000,
    maxBuffer: 64 * 1024 * 1024,
  });

  const tags = new Set<string>();
  for (const line of output.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const ref = trimmed.split(/\s+/)[1] || '';
    if (!ref.startsWith('refs/tags/')) continue;
    const tag = ref.slice('refs/tags/'.length).replace(/\^\{\}$/, '');
    if (tag) tags.add(tag);
  }

  const prefix = opts.tag_filter_prefix || opts.tagFilterPrefix || '';
  const contains = opts.tag_filter_contains || opts.tagFilterContains || '';
  return Array.from(tags)
    .filter((tag) => (!prefix || tag.startsWith(prefix)) && (!contains || tag.includes(contains)))
    .sort();
}

export function getLatestGitTag(repoUrl: string, opts: TagOptions = {}): string {
  return pickHighestVersion(getGitTags(repoUrl, opts)) || '';
}
