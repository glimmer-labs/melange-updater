import * as core from '@actions/core';
import { Octokit } from '@octokit/rest';
import { redactSecrets } from '../core/actionUtils';
import { createLogger } from '../core/logger';

const logger = createLogger('githubActions');

interface CreateIssueParams {
  octo: Octokit;
  targetRepo: string;
  token?: string;
  pkgName: string;
  message: string;
  phase?: string;
}

export async function createIssueForPackage({
  octo,
  targetRepo,
  token,
  pkgName,
  message,
  phase,
}: CreateIssueParams): Promise<unknown> {
  const safeMessage = redactSecrets(message);
  if (!token) {
    logger.warn(`Cannot create issue for ${pkgName} (${phase}): no token available.`);
    return null;
  }
  try {
    const [owner, repo] = targetRepo.split('/');
    const title = `melange updater failure for ${pkgName}`;
    const existing = (await octo.paginate(octo.rest.issues.listForRepo, {
      owner,
      repo,
      state: 'open',
      per_page: 100,
    })) as Array<{ title?: string; html_url?: string }>;
    const dup = existing.find((issue) => issue.title === title);
    if (dup) {
      logger.info(`Issue already exists for ${pkgName}: ${dup.html_url}`);
      return dup;
    }

    const body = `melange updater encountered an error ${
      phase ? `during ${phase} ` : ''
    }for package **${pkgName}**.\n\nError: ${safeMessage}`;
    const { data: issue } = await octo.rest.issues.create({
      owner,
      repo,
      title,
      body,
    });
    logger.info(`Created issue for ${pkgName}: ${title}`);
    return issue;
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    logger.warn(`Failed to create issue for ${pkgName}: ${msg}`);
    try {
      core.warning(msg);
    } catch (_) {
      // Ignore outside GitHub Actions.
    }
    return null;
  }
}

export interface PullRequestRecord {
  number: number;
  html_url: string;
  title: string;
  body?: string | null;
  state: string;
  merged_at?: string | null;
  labels?: Array<string | { name?: string }>;
  requested_reviewers?: Array<{ login?: string }>;
}

interface PullRequestChanges {
  title: string;
  body: string;
  labels?: string[];
  reviewer?: string;
}

interface FindPullRequestParams {
  octo: Octokit;
  owner: string;
  repo: string;
  head: string;
}

export async function findPullRequestsByHead({
  octo,
  owner,
  repo,
  head,
}: FindPullRequestParams): Promise<PullRequestRecord[]> {
  const pulls = (await octo.paginate(octo.rest.pulls.list, {
    owner,
    repo,
    state: 'all',
    head: `${owner}:${head}`,
    per_page: 100,
  })) as PullRequestRecord[];
  return pulls;
}

export async function findOpenPullRequestByHead(params: FindPullRequestParams): Promise<PullRequestRecord | null> {
  const pulls = await findPullRequestsByHead(params);
  return pulls.find((pull) => pull.state === 'open') || null;
}

function labelNames(labels: PullRequestRecord['labels']): string[] {
  return (labels || []).map((label) => (typeof label === 'string' ? label : label.name || '')).filter(Boolean);
}

async function applyPullRequestMetadata(
  octo: Octokit,
  owner: string,
  repo: string,
  pull: PullRequestRecord,
  changes: PullRequestChanges,
): Promise<boolean> {
  let changed = false;
  const title = changes.title || pull.title;
  const body = changes.body;
  if (pull.title !== title || (pull.body || '') !== body) {
    await octo.rest.pulls.update({
      owner,
      repo,
      pull_number: pull.number,
      title,
      body,
    });
    changed = true;
  }

  const currentLabels = new Set(labelNames(pull.labels));
  const missingLabels = (changes.labels || []).filter((label) => !currentLabels.has(label));
  if (missingLabels.length > 0) {
    try {
      await octo.rest.issues.addLabels({
        owner,
        repo,
        issue_number: pull.number,
        labels: missingLabels,
      });
      changed = true;
    } catch (error) {
      logger.warn(`Failed adding labels for PR ${pull.number}: ${errorMessage(error)}`);
    }
  }

  if (changes.reviewer) {
    const requested = new Set((pull.requested_reviewers || []).map((reviewer) => reviewer.login || '').filter(Boolean));
    if (!requested.has(changes.reviewer)) {
      try {
        await octo.rest.pulls.requestReviewers({
          owner,
          repo,
          pull_number: pull.number,
          reviewers: [changes.reviewer],
        });
        changed = true;
      } catch (error) {
        logger.warn(`Failed requesting review from ${changes.reviewer} for PR ${pull.number}: ${errorMessage(error)}`);
      }
    }
  }

  return changed;
}

interface CreatePullRequestParams {
  octo: Octokit;
  owner: string;
  repo: string;
  title: string;
  head: string;
  base: string;
  body: string;
  labels?: string[];
  reviewer?: string;
}

export async function createPullRequestWithLabels({
  octo,
  owner,
  repo,
  title,
  head,
  base,
  body,
  labels = [],
  reviewer = '',
}: CreatePullRequestParams): Promise<PullRequestRecord> {
  const { data: created } = await octo.rest.pulls.create({
    owner,
    repo,
    title,
    head,
    base,
    body,
  });
  const pull = created as PullRequestRecord;
  logger.info('Created PR:', pull.html_url);
  await applyPullRequestMetadata(octo, owner, repo, { ...pull, labels: [] }, { title, body, labels, reviewer });
  return pull;
}

export async function updateExistingPullRequest(
  octo: Octokit,
  owner: string,
  repo: string,
  pull: PullRequestRecord,
  changes: PullRequestChanges,
): Promise<boolean> {
  // Fetch once so labels/requested reviewers are current even when the list
  // response is abbreviated by GitHub.
  let current = pull;
  try {
    const { data } = await octo.rest.pulls.get({
      owner,
      repo,
      pull_number: pull.number,
    });
    current = data as PullRequestRecord;
  } catch (_) {
    // The list result is sufficient for best-effort reconciliation.
  }
  return applyPullRequestMetadata(octo, owner, repo, current, changes);
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
