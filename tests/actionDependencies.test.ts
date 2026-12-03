import fs from 'fs';
import os from 'os';
import path from 'path';
import { create } from '@actions/glob';
import { afterEach, describe, expect, it } from 'vitest';

const roots: string[] = [];

function temporaryDirectory(): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'actions-glob-'));
  roots.push(root);
  return root;
}

afterEach(() => {
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});

describe('Actions cache dependencies', () => {
  // @actions/glob 0.7 still calls minimatch.matchOne, which minimatch 11 removed.
  it('resolves the literal directory path used to save cache archives', async () => {
    const directory = temporaryDirectory();
    const file = path.join(directory, 'snapshot.json');
    fs.writeFileSync(file, '{}\n', 'utf8');

    const globber = await create(directory, { implicitDescendants: false });
    const matches = await globber.glob();

    expect(matches).toContain(directory);
  });
});
