import { describe, expect, it } from 'vitest';
import { compareVersionStrings, isNewerVersion, pickHighestVersion } from '../src/discovery/version';

describe('version comparison', () => {
  it('uses semver precedence when both values are valid', () => {
    expect(compareVersionStrings('1.10.0', '1.9.0')).toBeGreaterThan(0);
    expect(compareVersionStrings('2.0.0-rc.1', '2.0.0')).toBeLessThan(0);
  });

  it('compares date and four-part versions naturally', () => {
    expect(isNewerVersion('2023.12', '2024.01')).toBe(true);
    expect(isNewerVersion('1.2.3.4', '1.2.3.10')).toBe(true);
    expect(isNewerVersion('1.2.3.10', '1.2.3.4')).toBe(false);
  });

  it('treats equivalent trailing zero segments as equal', () => {
    expect(compareVersionStrings('1.2.0.0', '1.2')).toBe(0);
  });

  it('selects the highest candidate without relying on provider order', () => {
    expect(pickHighestVersion(['1.2.0', '1.10.0', '1.9.0'])).toBe('1.10.0');
  });
});
