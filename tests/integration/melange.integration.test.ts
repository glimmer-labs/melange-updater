import fs from 'fs';
import os from 'os';
import path from 'path';
import yaml from 'js-yaml';
import { Octokit } from '@octokit/rest';
import { afterAll, describe, expect, it } from 'vitest';
import { bumpWithMelangeTool } from '../../src/integrations/melange';
import { MelangeInstaller } from '../../src/integrations/melangeInstaller';
import { createLogger } from '../../src/core/logger';

const logger = createLogger('integration');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'melange-binary-'));

afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

describe('Melange binary integration', () => {
  it('downloads, verifies, and runs a pinned Melange release', async () => {
    const installer = new MelangeInstaller({
      client: new Octokit({ auth: process.env.GITHUB_TOKEN }),
      logger,
      requestedVersion: 'v0.66.0',
      cacheEnabled: false,
      env: process.env,
    });
    const file = path.join(dir, 'pkg.yaml');
    fs.writeFileSync(
      file,
      `package:\n  name: demo\n  version: 0.1.0\n  epoch: 2\nupdate:\n  enabled: true\npipeline:\n  - uses: git-checkout\n    with:\n      repository: https://github.com/example/repo\n      branch: main\n      expected-commit: ${'a'.repeat(40)}\n`,
      'utf8',
    );

    await bumpWithMelangeTool({
      repoPath: dir,
      packageFile: file,
      version: '1.2.3',
      expectedCommit: 'b'.repeat(40),
      getBinary: () => installer.getBinary(),
    });

    const doc = yaml.load(fs.readFileSync(file, 'utf8')) as any;
    expect(doc.package.version).toBe('1.2.3');
    expect(doc.package.epoch).toBe(0);
    const checkout = doc.pipeline.find((step: any) => step?.uses === 'git-checkout');
    expect(checkout?.with?.['expected-commit']).toBe('b'.repeat(40));
  }, 240_000);
});
