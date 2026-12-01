import fs from 'fs';
import path from 'path';
import { execFileSync } from 'child_process';
import { describe, expect, it } from 'vitest';
import { createGitAuth, githubRemoteUrl, normalizeGitRemote } from '../src/integrations/git';
import { createLogger } from '../src/core/logger';

const logger = createLogger('test');

describe('git helpers', () => {
  it('normalizes GitHub shorthand and builds credential-free remotes', () => {
    expect(normalizeGitRemote('owner/repo')).toBe('https://github.com/owner/repo.git');
    expect(normalizeGitRemote('git@github.com:owner/repo.git')).toBe('git@github.com:owner/repo.git');
    expect(githubRemoteUrl('owner/repo')).toBe('https://github.com/owner/repo.git');
  });

  it('provides the token through a private askpass helper, never the script', () => {
    const auth = createGitAuth('super-secret-token', logger);
    try {
      const script = auth.env.GIT_ASKPASS as string;
      expect(script).toBeTruthy();
      expect(fs.statSync(script).mode & 0o777).toBe(0o700);
      expect(fs.readFileSync(script, 'utf8')).not.toContain('super-secret-token');
      expect(
        execFileSync(script, ['Username for https://github.com:'], {
          env: auth.env,
          encoding: 'utf8',
        }).trim(),
      ).toBe('x-access-token');
      expect(
        execFileSync(script, ['Password for https://github.com:'], {
          env: auth.env,
          encoding: 'utf8',
        }).trim(),
      ).toBe('super-secret-token');
    } finally {
      const directory = auth.env.GIT_ASKPASS ? path.dirname(auth.env.GIT_ASKPASS as string) : '';
      auth.cleanup();
      if (directory) expect(fs.existsSync(directory)).toBe(false);
    }
  });

  it('uses no askpass helper for tokenless local modes', () => {
    const auth = createGitAuth('', logger);
    expect(auth.env.GIT_ASKPASS).toBeUndefined();
    auth.cleanup();
  });
});
