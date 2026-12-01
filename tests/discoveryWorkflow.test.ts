import { beforeEach, describe, expect, it, vi } from 'vitest';

const { findMelangePackages, discoverPackageUpdate, reportPackageFailure } = vi.hoisted(() => ({
  findMelangePackages: vi.fn(),
  discoverPackageUpdate: vi.fn(),
  reportPackageFailure: vi.fn(),
}));
vi.mock('../src/integrations/melange', () => ({ findMelangePackages }));
vi.mock('../src/discovery/versionDiscovery', () => ({ discoverPackageUpdate }));
vi.mock('../src/workflows/failureWorkflow', () => ({ reportPackageFailure }));

import { discoverUpdates } from '../src/workflows/discoveryWorkflow';
import { createLogger } from '../src/core/logger';
import { RuntimeInputs } from '../src/core/inputs';
import { WorkflowContext } from '../src/workflows/types';

const logger = createLogger('test');
const packages = {
  demo: {
    file: '/repo/demo.yaml',
    doc: { package: { name: 'demo', version: '1.0.0' } },
  },
};

function inputs(overrides: Partial<RuntimeInputs> = {}): RuntimeInputs {
  return {
    targetRepo: 'owner/repo',
    token: 'token',
    dryRun: false,
    preview: false,
    releaseMonitorToken: '',
    gitAuthorName: 'a',
    gitAuthorEmail: 'b',
    repoPath: '/repo',
    githubLabels: [],
    githubReviewer: '',
    melangeVersion: 'latest',
    melangeCache: true,
    providerCache: true,
    ...overrides,
  };
}

function context(): WorkflowContext {
  return {
    absRepoPath: '/repo',
    octo: {} as any,
    issueTracker: new Set(),
    logger,
    melangeInstaller: {} as any,
    providerServices: {} as any,
  };
}

describe('discovery workflow', () => {
  beforeEach(() => {
    findMelangePackages.mockReset();
    discoverPackageUpdate.mockReset();
    reportPackageFailure.mockReset();
  });

  it('collects updates and reports discovery issues in write mode', async () => {
    findMelangePackages.mockReturnValue({
      packages,
      issues: [{ file: '/repo/broken.yaml', kind: 'parse', message: 'bad yaml' }],
    });
    discoverPackageUpdate.mockResolvedValue({
      from: '1.0.0',
      to: '2.0.0',
      file: '/repo/demo.yaml',
      manual: false,
      commit: 'a'.repeat(40),
    });

    const result = await discoverUpdates(context(), inputs());
    expect(result.updates.demo.to).toBe('2.0.0');
    expect(result.packageErrors[0]).toMatchObject({
      name: 'broken.yaml',
      phase: 'package discovery',
    });
    expect(reportPackageFailure).toHaveBeenCalledOnce();
  });

  it('does not create issues in dry-run, but still returns errors', async () => {
    findMelangePackages.mockReturnValue({
      packages,
      issues: [{ file: '/repo/broken.yaml', kind: 'parse', message: 'bad yaml' }],
    });
    discoverPackageUpdate.mockRejectedValue(new Error('provider failed'));

    const result = await discoverUpdates(context(), inputs({ dryRun: true }));
    expect(result.packageErrors).toHaveLength(2);
    expect(reportPackageFailure).not.toHaveBeenCalled();
  });
});
