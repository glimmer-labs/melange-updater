import { describe, expect, it, vi } from 'vitest';
import {
  createIssueForPackage,
  createPullRequestWithLabels,
  findOpenPullRequestByHead,
  findPullRequestsByHead,
  updateExistingPullRequest,
} from '../src/integrations/githubActions';

function pull(overrides: Record<string, unknown> = {}) {
  return {
    number: 1,
    html_url: 'https://github.test/pr/1',
    title: 'Update demo',
    body: 'old',
    state: 'open',
    labels: [],
    requested_reviewers: [],
    ...overrides,
  };
}

describe('GitHub API integration', () => {
  it('paginates pull requests and finds the open one', async () => {
    const octo = {
      rest: { pulls: { list: vi.fn() } },
      paginate: vi.fn().mockResolvedValue([pull({ state: 'closed' }), pull({ number: 2 })]),
    } as any;

    await expect(
      findOpenPullRequestByHead({
        octo,
        owner: 'owner',
        repo: 'repo',
        head: 'branch',
      }),
    ).resolves.toMatchObject({ number: 2 });
    expect(octo.paginate).toHaveBeenCalledWith(
      octo.rest.pulls.list,
      expect.objectContaining({ state: 'all', head: 'owner:branch' }),
    );
    await expect(
      findPullRequestsByHead({
        octo,
        owner: 'owner',
        repo: 'repo',
        head: 'branch',
      }),
    ).resolves.toHaveLength(2);
  });

  it('reuses an existing issue instead of duplicating it', async () => {
    const octo = {
      rest: { issues: { listForRepo: vi.fn(), create: vi.fn() } },
      paginate: vi.fn().mockResolvedValue([
        {
          title: 'melange updater failure for demo',
          html_url: 'https://github.test/issue/1',
        },
      ]),
    } as any;

    const issue = await createIssueForPackage({
      octo,
      targetRepo: 'owner/repo',
      token: 'token',
      pkgName: 'demo',
      message: 'failure',
      phase: 'bump',
    });
    expect(issue).toMatchObject({ html_url: 'https://github.test/issue/1' });
    expect(octo.rest.issues.create).not.toHaveBeenCalled();
  });

  it('creates a PR and reconciles labels and reviewer', async () => {
    const created = pull({ labels: [] });
    const octo = {
      rest: {
        pulls: {
          create: vi.fn().mockResolvedValue({ data: created }),
          get: vi.fn(),
          update: vi.fn(),
          requestReviewers: vi.fn(),
        },
        issues: { addLabels: vi.fn() },
      },
    } as any;

    await createPullRequestWithLabels({
      octo,
      owner: 'owner',
      repo: 'repo',
      title: 'title',
      head: 'branch',
      base: 'main',
      body: 'body',
      labels: ['automated'],
      reviewer: 'reviewer',
    });

    expect(octo.rest.issues.addLabels).toHaveBeenCalledWith(expect.objectContaining({ labels: ['automated'] }));
    expect(octo.rest.pulls.requestReviewers).toHaveBeenCalledWith(expect.objectContaining({ reviewers: ['reviewer'] }));
  });

  it('updates stale PR title/body and adds only missing labels', async () => {
    const current = pull({
      labels: [{ name: 'existing' }],
      requested_reviewers: [{ login: 'reviewer' }],
    });
    const octo = {
      rest: {
        pulls: {
          get: vi.fn().mockResolvedValue({ data: current }),
          update: vi.fn(),
          requestReviewers: vi.fn(),
        },
        issues: { addLabels: vi.fn() },
      },
    } as any;

    const changed = await updateExistingPullRequest(octo, 'owner', 'repo', current as any, {
      title: 'new title',
      body: 'new body',
      labels: ['existing', 'new'],
      reviewer: 'reviewer',
    });

    expect(changed).toBe(true);
    expect(octo.rest.pulls.update).toHaveBeenCalledWith(
      expect.objectContaining({ title: 'new title', body: 'new body' }),
    );
    expect(octo.rest.issues.addLabels).toHaveBeenCalledWith(expect.objectContaining({ labels: ['new'] }));
    expect(octo.rest.pulls.requestReviewers).not.toHaveBeenCalled();
  });
});
