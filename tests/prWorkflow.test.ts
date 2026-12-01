import { describe, expect, it } from 'vitest';
import { decideBranchAction } from '../src/workflows/prWorkflow';
import { PullRequestRecord } from '../src/integrations/githubActions';

function pull(overrides: Partial<PullRequestRecord> = {}): PullRequestRecord {
  return {
    number: 1,
    html_url: 'https://github.test/pr/1',
    title: 'update',
    state: 'open',
    ...overrides,
  };
}

describe('PR branch state machine', () => {
  it('bumps when the branch is absent or stale', () => {
    expect(
      decideBranchAction({
        branchExists: false,
        currentVersion: '',
        targetVersion: '2.0.0',
        pullRequests: [],
      }),
    ).toBe('bump');
    expect(
      decideBranchAction({
        branchExists: true,
        currentVersion: '1.0.0',
        targetVersion: '2.0.0',
        pullRequests: [pull()],
      }),
    ).toBe('bump');
  });

  it('reuses an open PR that is already at the target version', () => {
    expect(
      decideBranchAction({
        branchExists: true,
        currentVersion: '2.0.0',
        targetVersion: '2.0.0',
        pullRequests: [pull()],
      }),
    ).toBe('reuse-open');
  });

  it('creates the missing PR after a push succeeded but PR creation failed', () => {
    expect(
      decideBranchAction({
        branchExists: true,
        currentVersion: '2.0.0',
        targetVersion: '2.0.0',
        pullRequests: [],
      }),
    ).toBe('create-missing-pr');
  });

  it('does not reopen a human-closed target version', () => {
    expect(
      decideBranchAction({
        branchExists: true,
        currentVersion: '2.0.0',
        targetVersion: '2.0.0',
        pullRequests: [pull({ state: 'closed', merged_at: null })],
      }),
    ).toBe('suppressed-closed');
  });

  it('does not recreate an already merged target version', () => {
    expect(
      decideBranchAction({
        branchExists: true,
        currentVersion: '2.0.0',
        targetVersion: '2.0.0',
        pullRequests: [pull({ state: 'closed', merged_at: '2026-01-01T00:00:00Z' })],
      }),
    ).toBe('unchanged-merged');
  });
});
