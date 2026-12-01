import fs from 'fs';
import os from 'os';
import path from 'path';
import { execFileSync } from 'child_process';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { runPrWorkflow } from '../src/workflows/prWorkflow';
import { createLogger } from '../src/core/logger';
import { RuntimeInputs } from '../src/core/inputs';
import { WorkflowContext } from '../src/workflows/types';
import { UpdateEntry } from '../src/types';

const roots: string[] = [];
const logger = createLogger('test');

function git(cwd: string, args: string[]): string {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

function setupRepository(): {
  root: string;
  repo: string;
  bare: string;
  packageFile: string;
} {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'melange-pr-git-'));
  roots.push(root);
  const bare = path.join(root, 'remote.git');
  const repo = path.join(root, 'repo');
  git(root, ['init', '--bare', '--initial-branch=main', bare]);
  git(root, ['init', '-b', 'main', repo]);
  git(repo, ['config', 'user.name', 'Test']);
  git(repo, ['config', 'user.email', 'test@example.com']);
  git(repo, ['remote', 'add', 'origin', 'https://github.com/owner/repo.git']);
  git(repo, ['config', `url.file://${bare}.insteadOf`, 'https://github.com/owner/repo.git']);

  const packageFile = path.join(repo, 'demo.yaml');
  fs.writeFileSync(
    packageFile,
    'package:\n  name: demo\n  version: 1.0.0\n  epoch: 0\nupdate:\n  enabled: true\n',
    'utf8',
  );
  git(repo, ['add', 'demo.yaml']);
  git(repo, ['commit', '-m', 'initial']);
  git(repo, ['push', bare, 'main']);
  return { root, repo, bare, packageFile };
}

function fakeMelange(root: string): string {
  const binary = path.join(root, 'melange');
  fs.writeFileSync(
    binary,
    [
      '#!/usr/bin/env node',
      "const fs = require('fs');",
      "const path = require('path');",
      'const args = process.argv.slice(2);',
      "const separator = args.indexOf('--');",
      'const file = args[separator + 1];',
      'const version = args[separator + 2];',
      "let text = fs.readFileSync(path.resolve(file), 'utf8');",
      "text = text.replace(/version: [^\\n]+/, 'version: ' + version);",
      'fs.writeFileSync(path.resolve(file), text);',
    ].join('\n'),
    { mode: 0o755 },
  );
  return binary;
}

function inputs(): RuntimeInputs {
  return {
    targetRepo: 'owner/repo',
    token: '',
    dryRun: false,
    preview: false,
    releaseMonitorToken: '',
    gitAuthorName: 'Test',
    gitAuthorEmail: 'test@example.com',
    repoPath: '',
    githubLabels: ['automated'],
    githubReviewer: '',
    melangeVersion: 'latest',
    melangeCache: true,
    providerCache: true,
  };
}

function context(repo: string, binary: string, pulls: any[]): WorkflowContext {
  const getBinary = vi.fn().mockResolvedValue(binary);
  const octo = {
    rest: {
      repos: {
        get: vi.fn().mockResolvedValue({ data: { default_branch: 'main' } }),
      },
      pulls: {
        list: vi.fn(),
        create: vi.fn().mockImplementation(async ({ title, body }: any) => {
          const pull = {
            number: pulls.length + 1,
            html_url: `https://github.test/owner/repo/pull/${pulls.length + 1}`,
            title,
            body,
            state: 'open',
            labels: [],
            requested_reviewers: [],
          };
          pulls.push(pull);
          return { data: pull };
        }),
        get: vi.fn().mockImplementation(async ({ pull_number }: any) => ({
          data: pulls.find((pull) => pull.number === pull_number),
        })),
        update: vi.fn().mockImplementation(async ({ pull_number, title, body }: any) => {
          const pull = pulls.find((candidate) => candidate.number === pull_number);
          if (pull) {
            pull.title = title;
            pull.body = body;
          }
          return { data: pull };
        }),
      },
      issues: {
        addLabels: vi.fn().mockImplementation(async ({ issue_number, labels }: any) => {
          const pull = pulls.find((candidate) => candidate.number === issue_number);
          if (pull) pull.labels.push(...labels.map((name: string) => ({ name })));
        }),
      },
    },
    paginate: vi.fn().mockImplementation(async () => pulls),
  } as any;

  return {
    absRepoPath: repo,
    octo,
    issueTracker: new Set(),
    logger,
    melangeInstaller: { getBinary } as any,
    providerServices: {} as any,
  };
}

function update(): UpdateEntry {
  return {
    from: '1.0.0',
    to: '2.0.0',
    file: 'demo.yaml',
    manual: false,
    commit: '',
  };
}

afterEach(() => {
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});

describe('PR workflow with a real local Git remote', () => {
  it('pushes an isolated worktree branch and creates a PR', async () => {
    const { root, repo, bare } = setupRepository();
    const binary = fakeMelange(root);
    const pulls: any[] = [];
    const ctx = context(repo, binary, pulls);

    const result = await runPrWorkflow(
      ctx,
      inputs(),
      { demo: { file: path.join(repo, 'demo.yaml'), doc: {} } } as any,
      [['demo', update()]],
    );

    expect(result.failedPackages).toEqual([]);
    expect(result.pullRequests).toEqual([expect.objectContaining({ name: 'demo', status: 'created' })]);
    const branch = git(bare, ['rev-parse', 'refs/heads/melange-update-demo']).trim();
    expect(branch).toMatch(/^[0-9a-f]{40}$/);
    const pushed = git(bare, ['show', 'melange-update-demo:demo.yaml']);
    expect(pushed).toContain('version: 2.0.0');
    expect(ctx.melangeInstaller.getBinary).toHaveBeenCalledOnce();
    expect(git(repo, ['status', '--porcelain']).trim()).toBe('');
  });

  it('recreates a missing PR without bumping or reinstalling Melange', async () => {
    const { root, repo } = setupRepository();
    const binary = fakeMelange(root);
    const pulls: any[] = [];
    const firstContext = context(repo, binary, pulls);
    await runPrWorkflow(firstContext, inputs(), { demo: { file: path.join(repo, 'demo.yaml'), doc: {} } } as any, [
      ['demo', update()],
    ]);

    pulls.splice(0);
    const secondContext = context(repo, binary, pulls);
    const targetUpdate = { ...update(), from: '2.0.0' };
    const result = await runPrWorkflow(
      secondContext,
      inputs(),
      { demo: { file: path.join(repo, 'demo.yaml'), doc: {} } } as any,
      [['demo', targetUpdate]],
    );

    expect(result.failedPackages).toEqual([]);
    expect(result.pullRequests[0].status).toBe('created');
    expect(secondContext.melangeInstaller.getBinary).not.toHaveBeenCalled();
  });

  it('reuses an open current PR without bumping', async () => {
    const { root, repo } = setupRepository();
    const binary = fakeMelange(root);
    const pulls: any[] = [];
    const firstContext = context(repo, binary, pulls);
    await runPrWorkflow(firstContext, inputs(), { demo: { file: path.join(repo, 'demo.yaml'), doc: {} } } as any, [
      ['demo', update()],
    ]);

    const secondContext = context(repo, binary, pulls);
    const result = await runPrWorkflow(
      secondContext,
      inputs(),
      { demo: { file: path.join(repo, 'demo.yaml'), doc: {} } } as any,
      [['demo', update()]],
    );

    expect(result.pullRequests[0].status).toBe('reused');
    expect(secondContext.melangeInstaller.getBinary).not.toHaveBeenCalled();
  });
});
