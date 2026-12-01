import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, describe, expect, it } from 'vitest';
import { findMelangePackages } from '../src/integrations/melange';

const roots: string[] = [];

function repo(): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'melange-discovery-'));
  roots.push(root);
  return root;
}

function write(root: string, name: string, content: string): void {
  const file = path.join(root, name);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content, 'utf8');
}

afterEach(() => {
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});

describe('package discovery', () => {
  it('finds candidate packages and ignores unrelated YAML', () => {
    const root = repo();
    write(root, 'pkg.yaml', 'package:\n  name: demo\n  version: 1.0.0\nupdate:\n  enabled: true\n');
    write(root, 'other.yaml', 'name: not-a-package\n');
    write(root, '.github/workflows/ignored.yaml', 'package:\n  name: ignored\n');

    const result = findMelangePackages(root);
    expect(Object.keys(result.packages)).toEqual(['demo']);
    expect(result.issues).toEqual([]);
  });

  it('reports duplicate package names instead of silently overwriting', () => {
    const root = repo();
    const content = 'package:\n  name: duplicate\n  version: 1.0.0\nupdate:\n  enabled: true\n';
    write(root, 'a.yaml', content);
    write(root, 'b.yaml', content);

    const result = findMelangePackages(root);
    expect(result.issues).toHaveLength(1);
    expect(result.issues[0].kind).toBe('duplicate');
    expect(result.issues[0].message).toContain('also defined');
  });

  it('reports malformed melange-like YAML', () => {
    const root = repo();
    write(root, 'broken.yaml', 'package:\n  name: broken\n  version: [unterminated\n');

    const result = findMelangePackages(root);
    expect(result.issues).toHaveLength(1);
    expect(result.issues[0].kind).toBe('parse');
  });

  it('ignores malformed unrelated YAML', () => {
    const root = repo();
    write(root, 'broken.yaml', 'not-melange: [unterminated\n');

    const result = findMelangePackages(root);
    expect(result.issues).toEqual([]);
  });
});
