import fs from 'fs';
import path from 'path';
import { globSync } from 'glob';
import yaml from 'js-yaml';
import { runCommand } from '../core/process';
import { PackageDoc, PackageInfo } from '../types';

export interface PackageDiscoveryIssue {
  file: string;
  kind: 'parse' | 'duplicate';
  message: string;
  packageName?: string;
}

export interface PackageDiscoveryResult {
  packages: Record<string, PackageInfo>;
  issues: PackageDiscoveryIssue[];
}

export function loadPackageDoc(file: string): PackageDoc | undefined {
  const raw = fs.readFileSync(file, 'utf8');
  return yaml.load(raw) as PackageDoc | undefined;
}

export function findMelangePackages(repoPath: string): PackageDiscoveryResult {
  const pattern = path.join(repoPath, '**/*.yaml');
  const files = globSync(pattern, {
    nodir: true,
    ignore: ['**/node_modules/**', '**/.git/**'],
    follow: false,
  }).sort();

  const packages: Record<string, PackageInfo> = Object.create(null) as Record<string, PackageInfo>;
  const issues: PackageDiscoveryIssue[] = [];

  for (const file of files) {
    let raw = '';
    try {
      raw = fs.readFileSync(file, 'utf8');
      const doc = yaml.load(raw) as PackageDoc | undefined;
      if (!doc || !(doc.package || doc.Package) || !doc.update) continue;

      const name = doc.package?.name || doc.Package?.name || path.basename(file);
      if (packages[name]) {
        issues.push({
          file,
          packageName: name,
          kind: 'duplicate',
          message: `Duplicate package name "${name}" also defined in ${packages[name].file}.`,
        });
        continue;
      }
      packages[name] = { file, doc };
    } catch (error) {
      // Avoid reporting unrelated malformed YAML, but surface broken melange-like
      // files that clearly intended to declare a package.
      if (/(^|\n)\s*package\s*:/i.test(raw)) {
        issues.push({
          file,
          kind: 'parse',
          message: error instanceof Error ? error.message : String(error),
        });
      }
    }
  }

  return { packages, issues };
}

export function safePackageRelativePath(repoPath: string, packageFile: string): string {
  const root = path.resolve(repoPath);
  const absolute = path.resolve(packageFile);
  const relative = path.relative(root, absolute);
  if (!relative || relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
    throw new Error(`Package file is outside the repository: ${packageFile}`);
  }
  return relative;
}

export interface MelangeBumpOptions {
  repoPath: string;
  packageFile: string;
  version: string;
  expectedCommit?: string;
  getBinary: () => Promise<string>;
}

export async function bumpWithMelangeTool({
  repoPath,
  packageFile,
  version,
  expectedCommit,
  getBinary,
}: MelangeBumpOptions): Promise<void> {
  if (!version || /[\r\n\0]/.test(version)) {
    throw new Error(`Invalid version for melange bump: ${JSON.stringify(version)}`);
  }
  if (expectedCommit && !/^[0-9a-fA-F]{40,64}$/.test(expectedCommit)) {
    throw new Error(`Invalid expected commit: ${expectedCommit}`);
  }

  const relativePackagePath = safePackageRelativePath(repoPath, packageFile);
  const binary = await getBinary();
  const args = [
    'bump',
    ...(expectedCommit ? ['--expected-commit', expectedCommit] : []),
    '--',
    relativePackagePath,
    version,
  ];

  runCommand(binary, args, {
    cwd: repoPath,
    stdio: 'inherit',
    timeoutMs: 180_000,
  });
}
