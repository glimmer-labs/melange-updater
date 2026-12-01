import semver from 'semver';

interface VersionToken {
  numeric: boolean;
  value: string;
}

function tokenize(version: string): VersionToken[] {
  const value = version.trim().replace(/^v/i, '').toLowerCase();
  const tokens: VersionToken[] = [];
  const matcher = /\d+|[a-z]+/g;
  let match: RegExpExecArray | null;
  while ((match = matcher.exec(value)) !== null) {
    tokens.push({ numeric: /^\d+$/.test(match[0]), value: match[0] });
  }
  return tokens;
}

function compareNumeric(a: string, b: string): number {
  const left = a.replace(/^0+(?=\d)/, '');
  const right = b.replace(/^0+(?=\d)/, '');
  if (left.length !== right.length) return left.length < right.length ? -1 : 1;
  if (left === right) return 0;
  return left < right ? -1 : 1;
}

/**
 * Compare semantic versions when both are valid, otherwise use a deterministic
 * natural ordering for schemes such as dates and four-part versions. This avoids
 * the lossy coercion previously used by the updater.
 */
export function compareVersionStrings(leftRaw: string, rightRaw: string): number {
  const leftSemver = semver.valid(leftRaw);
  const rightSemver = semver.valid(rightRaw);
  if (leftSemver && rightSemver) return semver.compare(leftSemver, rightSemver);

  const left = tokenize(leftRaw);
  const right = tokenize(rightRaw);
  const length = Math.max(left.length, right.length);

  for (let i = 0; i < length; i++) {
    const a = left[i];
    const b = right[i];
    if (!a || !b) {
      const remaining = a || b;
      if (!remaining) continue;
      if (remaining.numeric && /^0+$/.test(remaining.value)) continue;
      return a ? 1 : -1;
    }

    if (a.numeric && b.numeric) {
      const compared = compareNumeric(a.value, b.value);
      if (compared !== 0) return compared;
      continue;
    }
    if (a.numeric !== b.numeric) return a.numeric ? 1 : -1;
    if (a.value !== b.value) return a.value < b.value ? -1 : 1;
  }

  return 0;
}

export function isNewerVersion(current: string, candidate: string): boolean {
  return compareVersionStrings(candidate, current) > 0;
}

export function pickHighestVersion<T extends string>(versions: T[]): T | null {
  let selected: T | null = null;
  for (const version of versions) {
    if (!selected || compareVersionStrings(version, selected) > 0) selected = version;
  }
  return selected;
}
