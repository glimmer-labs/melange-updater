import { describe, expect, it, vi } from 'vitest';
import type { UpdateMap } from '../src/types';

const { summary } = vi.hoisted(() => ({
  summary: {
    addRaw: vi.fn(),
    addHeading: vi.fn(),
    addTable: vi.fn(),
    addList: vi.fn(),
    write: vi.fn().mockResolvedValue(undefined),
  },
}));

vi.mock('@actions/core', () => ({ summary, setFailed: vi.fn() }));

import { writeSummary } from '../src/core/actionUtils';

describe('job summary', () => {
  it('includes pull requests in the update table with compact link labels', async () => {
    process.env.GITHUB_STEP_SUMMARY = '/tmp/melange-summary.md';
    const updates: UpdateMap = {
      'frankenphp-8.2': {
        from: '8.2.29',
        to: '8.2.30',
        file: 'frankenphp-8.2.yaml',
        manual: false,
        commit: 'abcdef',
      },
      'manual-package': {
        from: '1.0.0',
        to: '1.1.0',
        file: 'manual-package.yaml',
        manual: true,
        commit: '',
      },
    };

    await writeSummary({
      mode: 'pr',
      status: 'success',
      updates,
      pullRequests: [
        {
          name: 'frankenphp-8.2',
          url: 'https://github.com/glimmer-labs/wolfi/pull/1130',
          status: 'created',
        },
        {
          name: 'external-package',
          url: 'https://github.example.com/glimmer-labs/wolfi/pull/7',
          status: 'reused',
        },
      ],
    });

    const rows = summary.addTable.mock.calls[0][0] as Array<Array<string | { data: string }>>;
    expect(rows[0]).toEqual([
      { data: 'Package', header: true },
      { data: 'From', header: true },
      { data: 'To', header: true },
      { data: 'Manual', header: true },
      { data: 'Commit', header: true },
      { data: 'Pull request', header: true },
    ]);
    expect(rows[1]).toEqual([
      'frankenphp-8.2',
      '8.2.29',
      '8.2.30',
      'no',
      'abcdef',
      '<a href="https://github.com/glimmer-labs/wolfi/pull/1130">glimmer-labs/wolfi/pull/1130</a> (created)',
    ]);
    expect(rows[2][5]).toBe('');
    expect(rows[3]).toEqual([
      'external-package',
      '',
      '',
      '',
      '',
      '<a href="https://github.example.com/glimmer-labs/wolfi/pull/7">glimmer-labs/wolfi/pull/7</a> (reused)',
    ]);
    expect(summary.addHeading).not.toHaveBeenCalledWith('Pull requests');
    expect(summary.addList).not.toHaveBeenCalled();
    expect(summary.write).toHaveBeenCalledWith({ overwrite: true });
  });
});
