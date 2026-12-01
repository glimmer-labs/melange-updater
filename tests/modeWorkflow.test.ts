import { beforeEach, describe, expect, it, vi } from 'vitest';

const { bumpWithMelangeTool } = vi.hoisted(() => ({
  bumpWithMelangeTool: vi.fn(),
}));
vi.mock('../src/integrations/melange', () => ({ bumpWithMelangeTool }));

import { handleNonPrModes } from '../src/workflows/modeWorkflow';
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
const updates = {
  demo: {
    from: '1.0.0',
    to: '2.0.0',
    file: '/repo/demo.yaml',
    manual: false,
    commit: '',
  },
};

function inputs(overrides: Partial<RuntimeInputs>): RuntimeInputs {
  return {
    targetRepo: 'owner/repo',
    token: '',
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
    melangeInstaller: { getBinary: vi.fn() } as any,
    providerServices: {} as any,
  };
}

describe('non-PR modes', () => {
  beforeEach(() => bumpWithMelangeTool.mockReset());

  it('does not install or bump in dry-run mode', async () => {
    const ctx = context();
    const result = await handleNonPrModes(ctx, inputs({ dryRun: true }), packages as any, updates, []);
    expect(result).toMatchObject({ handled: true, mode: 'dry-run' });
    expect(ctx.melangeInstaller.getBinary).not.toHaveBeenCalled();
    expect(bumpWithMelangeTool).not.toHaveBeenCalled();
  });

  it('applies automatic preview updates and skips manual ones', async () => {
    bumpWithMelangeTool.mockResolvedValue(undefined);
    const ctx = context();
    const result = await handleNonPrModes(
      ctx,
      inputs({ preview: true }),
      packages as any,
      {
        ...updates,
        manual: {
          from: '1.0.0',
          to: '3.0.0',
          file: '/repo/manual.yaml',
          manual: true,
          commit: '',
        },
      },
      [],
    );

    expect(result).toMatchObject({ handled: true, mode: 'preview' });
    expect(bumpWithMelangeTool).toHaveBeenCalledOnce();
    expect(bumpWithMelangeTool).toHaveBeenCalledWith(
      expect.objectContaining({
        packageFile: '/repo/demo.yaml',
        version: '2.0.0',
      }),
    );
  });

  it('leaves normal PR mode to the PR workflow', async () => {
    const result = await handleNonPrModes(context(), inputs({}), packages as any, updates, []);
    expect(result).toMatchObject({ handled: false, mode: 'pr' });
    expect(bumpWithMelangeTool).not.toHaveBeenCalled();
  });
});
