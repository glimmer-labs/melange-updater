import { beforeEach, describe, expect, it, vi } from 'vitest';

const { getCommandOutput } = vi.hoisted(() => ({ getCommandOutput: vi.fn() }));
vi.mock('../src/core/process', () => ({ getCommandOutput }));

import { ensureCleanWorkingTree, sanitizeName } from '../src/core/actionUtils';
import { clearRegisteredSecrets, redactSecrets, registerSecret } from '../src/core/redaction';

describe('action utils', () => {
  beforeEach(() => {
    getCommandOutput.mockReset();
    clearRegisteredSecrets();
  });

  it('sanitizes branch names', () => {
    expect(sanitizeName('hello world/+')).toBe('hello-world--');
  });

  it('detects dirty working tree', () => {
    getCommandOutput.mockReturnValue(' M file.txt\n');
    expect(ensureCleanWorkingTree('/tmp')).toContain('Working tree is dirty');
  });

  it('returns empty string for clean working tree', () => {
    getCommandOutput.mockReturnValue('   \n');
    expect(ensureCleanWorkingTree('/tmp')).toBe('');
  });

  it('does not convert git status failures into a clean tree', () => {
    getCommandOutput.mockImplementation(() => {
      throw new Error('not a git repository');
    });
    expect(() => ensureCleanWorkingTree('/tmp')).toThrow('not a git repository');
  });
});

describe('secret redaction', () => {
  it('redacts common token shapes', () => {
    const input = [
      'https://x-access-token:ghs_ABC1234567890@github.com/repo.git',
      'token ghp_abcdefghijklmnopqrstuvwxyz0123456789',
      'pat github_pat_11AABBCC1234567890XYZ',
      'jwt eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c',
      'Authorization: Bearer secret-token-value',
    ].join(' | ');
    const out = redactSecrets(input);
    expect(out).not.toMatch(/gh[sop]_[A-Za-z0-9]/);
    expect(out).not.toContain('github_pat_');
    expect(out).not.toContain('eyJhbGci');
    expect(out).not.toContain('secret-token-value');
    expect(out).toContain('x-access-token:[REDACTED]@');
  });

  it('redacts explicitly registered secrets', () => {
    registerSecret('my-custom-secret');
    expect(redactSecrets('prefix my-custom-secret suffix')).toBe('prefix [REDACTED] suffix');
  });
});
