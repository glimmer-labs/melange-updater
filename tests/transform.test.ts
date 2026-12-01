import { describe, it, expect } from 'vitest';
import { applyTransforms, shouldIgnoreVersion } from '../src/discovery/transform';
import { UpdateConfig } from '../src/types';

describe('transform', () => {
  it('applies prefix/suffix stripping and version separators', () => {
    const cfg: UpdateConfig = {
      version_separator: '-',
      github: { strip_prefix: 'v', strip_suffix: '.final' },
    };
    const out = applyTransforms(cfg, 'v1-2-3.final');
    expect(out).toBe('1.2.3');
  });

  it('applies regex transforms and semver coercion', () => {
    const cfg: UpdateConfig = {
      version_transform: [{ match: '^release-(.*)$', replace: '$1' }],
    };
    const out = applyTransforms(cfg, 'release-2024.01');
    expect(out).toBe('2024.01');
  });

  it('honors ignore patterns', () => {
    const cfg: UpdateConfig = { ignore_regex_patterns: ['^0\\.0\\.'] };
    const ignored = shouldIgnoreVersion(cfg, '0.0.9');
    const accepted = shouldIgnoreVersion(cfg, '1.0.0');
    expect(ignored).toBe(true);
    expect(accepted).toBe(false);
  });

  it('applies default ignore patterns when none are provided', () => {
    expect(shouldIgnoreVersion(undefined, '2.0.1-alpha')).toBe(true);
    expect(shouldIgnoreVersion({}, '3.0.0')).toBe(false);
    expect(shouldIgnoreVersion({}, '4.1.0-rc1')).toBe(true);
    expect(shouldIgnoreVersion({}, '5.0.0-beta2')).toBe(true);
    expect(shouldIgnoreVersion({}, '6.0.0-nightly')).toBe(true);
  });

  it('ignores using raw version when transformed loses prerelease markers', () => {
    expect(shouldIgnoreVersion({}, '8.5.2', 'php-8.5.2RC1')).toBe(true);
    expect(shouldIgnoreVersion({}, '8.5.2')).toBe(false);
  });

  it('honors glob-like ignore patterns when regex is malformed', () => {
    const cfg: UpdateConfig = { ignore_regex_patterns: ['*-alpha'] };
    expect(shouldIgnoreVersion(cfg, '2.0.1-alpha')).toBe(true);
    expect(shouldIgnoreVersion(cfg, '2.0.1')).toBe(false);
  });

  it('does not match pre-release markers inside ordinary words', () => {
    expect(shouldIgnoreVersion({}, 'source-1.2.3')).toBe(false);
    expect(shouldIgnoreVersion({}, 'precompiled-1.2.3')).toBe(false);
    expect(shouldIgnoreVersion({}, '1.2.3-rc.1')).toBe(true);
    expect(shouldIgnoreVersion({}, '1.2.3RC1')).toBe(true);
  });

  it('does not collapse four-part versions through semver coercion', () => {
    expect(applyTransforms({}, '1.2.3.4')).toBe('1.2.3.4');
  });

  it('rejects malformed version_transform regexes', () => {
    expect(() => applyTransforms({ version_transform: [{ match: '[', replace: '' }] }, '1.2.3')).toThrow(
      'Invalid version_transform regex',
    );
  });
});
