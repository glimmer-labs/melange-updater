import { describe, expect, it } from 'vitest';
import { collectRuntimeInputs, parseBooleanFlag, validateRuntimeInputs } from '../src/core/inputs';

function baseInputs(overrides: Record<string, unknown> = {}) {
  return {
    targetRepo: 'owner/repo',
    token: 'x',
    dryRun: false,
    preview: false,
    releaseMonitorToken: '',
    gitAuthorName: 'a',
    gitAuthorEmail: 'b',
    repoPath: '.',
    githubLabels: [],
    githubReviewer: '',
    melangeVersion: 'latest',
    melangeCache: true,
    providerCache: true,
    ...overrides,
  };
}

describe('inputs', () => {
  it('parses boolean flags strictly', () => {
    expect(parseBooleanFlag(true)).toBe(true);
    expect(parseBooleanFlag('true')).toBe(true);
    expect(parseBooleanFlag('FALSE')).toBe(false);
    expect(parseBooleanFlag(false)).toBe(false);
    expect(parseBooleanFlag(undefined)).toBe(false);
    expect(() => parseBooleanFlag('yes')).toThrow('Invalid boolean');
  });

  it('collects runtime inputs from argv and env with expected precedence', () => {
    const inputs = collectRuntimeInputs(
      {
        repository: 'owner/repo',
        token: 'token123',
        preview: true,
        'git-author-name': 'Bot',
        'github-reviewer': 'reviewer-user',
        'melange-version': 'v0.66.0',
        'melange-cache': false,
        'provider-cache': false,
      },
      {
        GITHUB_WORKSPACE: '/workspace',
        RELEASE_MONITOR_TOKEN: 'env-release-token',
      } as NodeJS.ProcessEnv,
    );

    expect(inputs.targetRepo).toBe('owner/repo');
    expect(inputs.token).toBe('token123');
    expect(inputs.preview).toBe(true);
    expect(inputs.dryRun).toBe(false);
    expect(inputs.gitAuthorName).toBe('Bot');
    expect(inputs.repoPath).toBe('/workspace');
    expect(inputs.githubReviewer).toBe('reviewer-user');
    expect(inputs.melangeVersion).toBe('v0.66.0');
    expect(inputs.melangeCache).toBe(false);
    expect(inputs.providerCache).toBe(false);
    expect(inputs.releaseMonitorToken).toBe('env-release-token');
  });

  it('enables binary and provider caching by default', () => {
    const inputs = collectRuntimeInputs({ repository: 'owner/repo', token: 'x' }, {} as NodeJS.ProcessEnv);
    expect(inputs.melangeCache).toBe(true);
    expect(inputs.providerCache).toBe(true);
  });

  it('validates required repo/token combinations and mode conflicts', () => {
    expect(validateRuntimeInputs(baseInputs({ targetRepo: '' }))).toContain('No target repo specified');
    expect(validateRuntimeInputs(baseInputs({ token: '' }))).toContain('No token provided');
    expect(validateRuntimeInputs(baseInputs({ token: '', preview: true }))).toBeNull();
    expect(validateRuntimeInputs(baseInputs({ dryRun: true, preview: true }))).toContain(
      'cannot be enabled at the same time',
    );
    expect(validateRuntimeInputs(baseInputs({ targetRepo: 'bad/repo/name' }))).toContain('Invalid target repo');
    expect(validateRuntimeInputs(baseInputs({ melangeVersion: '../bad' }))).toContain('Invalid melange_version');
  });
});
