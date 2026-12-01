import fs from 'fs';
import os from 'os';
import path from 'path';
import { Logger } from '../core/logger';

const ASKPASS_TOKEN_ENV = 'MELANGE_UPDATER_GITHUB_TOKEN';

export interface GitAuth {
  env: NodeJS.ProcessEnv;
  cleanup(): void;
}

/**
 * Provide the GitHub token to Git through a private askpass helper. The token is
 * never embedded in a remote URL or passed in process arguments.
 */
export function createGitAuth(token: string, logger: Logger): GitAuth {
  if (!token)
    return {
      env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
      cleanup: () => undefined,
    };
  if (process.platform === 'win32') {
    throw new Error('Git askpass authentication is currently supported on Linux and macOS only.');
  }

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'melange-updater-auth-'));
  const script = path.join(dir, 'askpass.sh');
  fs.writeFileSync(
    script,
    [
      '#!/bin/sh',
      'case "$1" in',
      '  *sername*) printf "%s\\n" "x-access-token" ;;',
      `  *assword*) printf "%s\\n" "$${ASKPASS_TOKEN_ENV}" ;;`,
      '  *) exit 1 ;;',
      'esac',
      '',
    ].join('\n'),
    { encoding: 'utf8', mode: 0o700 },
  );
  fs.chmodSync(script, 0o700);

  logger.info('Configured Git authentication through an isolated askpass helper.');
  return {
    env: {
      ...process.env,
      [ASKPASS_TOKEN_ENV]: token,
      GIT_ASKPASS: script,
      GIT_TERMINAL_PROMPT: '0',
    },
    cleanup: () => fs.rmSync(dir, { recursive: true, force: true }),
  };
}

export function githubRemoteUrl(targetRepo: string): string {
  return `https://github.com/${targetRepo}.git`;
}

/** Melange git-checkout accepts both URLs and GitHub owner/repo shorthand. */
export function normalizeGitRemote(value: string): string {
  const trimmed = (value || '').trim();
  if (/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(trimmed) && !trimmed.includes('://')) {
    return `https://github.com/${trimmed}.git`;
  }
  return trimmed;
}
