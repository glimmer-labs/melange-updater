import * as core from '@actions/core';
import { getCommandOutput } from './process';
import { redactSecrets } from './redaction';
import { UpdateEntry, UpdateMap } from '../types';
import type { ProviderCacheMetrics } from '../providers/providerTypes';

export { redactSecrets };

export type ExecOutputFn = (command: string, args: string[], cwd?: string) => string;

export function sanitizeName(name: string): string {
  return name.replace(/[^a-zA-Z0-9._-]/g, '-');
}

export function failAndExit(message: string): never {
  console.error(redactSecrets(message));
  try {
    core.setFailed(redactSecrets(message));
  } catch (_) {
    // core may be unavailable in CLI mode
  }
  process.exit(1);
}

/** Mark the action failed without immediately killing summary/cleanup code. */
export function markFailed(message: string): void {
  const safe = redactSecrets(message);
  console.error(safe);
  try {
    core.setFailed(safe);
  } catch (_) {
    // core may be unavailable in CLI mode.
  }
}

interface SummaryPullRequest {
  name: string;
  url: string;
  status: string;
}

interface WriteSummaryInput {
  mode?: string;
  status?: string;
  updates?: UpdateMap;
  pullRequests?: SummaryPullRequest[];
  manualUpdates?: Array<[string, UpdateEntry]>;
  failedPackages?: string[];
  packageErrors?: { name: string; phase: string; message: string }[];
  providerMetrics?: ProviderCacheMetrics;
}

const SUMMARY_MARKER = '<!-- melange-updater-summary -->';
let summaryWritten = false;

export async function writeSummary({
  mode,
  status,
  updates = {},
  pullRequests = [],
  manualUpdates = [],
  failedPackages = [],
  packageErrors = [],
  providerMetrics,
}: WriteSummaryInput): Promise<void> {
  if (!core || !core.summary || !process.env.GITHUB_STEP_SUMMARY) return;
  if (summaryWritten) return;
  const s = core.summary;
  const updateEntries = Object.entries(updates || {});

  s.addRaw(`${SUMMARY_MARKER}\n`);
  s.addHeading('Melange updater');
  if (status) s.addRaw(`Status: ${status}\n\n`);
  if (mode) s.addRaw(`Mode: ${mode}\n\n`);

  if (updateEntries.length > 0) {
    s.addTable([
      [
        { data: 'Package', header: true },
        { data: 'From', header: true },
        { data: 'To', header: true },
        { data: 'Manual', header: true },
        { data: 'Commit', header: true },
      ],
      ...updateEntries.map(([name, u]) => [name, u.from || '', u.to || '', u.manual ? 'yes' : 'no', u.commit || '']),
    ]);
  } else {
    s.addRaw('No updates detected.\n\n');
  }

  if (pullRequests.length > 0) {
    s.addHeading('Pull requests');
    s.addList(pullRequests.map((p) => `${p.name} (${p.status}): ${p.url}`));
  }

  if (manualUpdates.length > 0) {
    s.addHeading('Manual updates');
    s.addList(manualUpdates.map(([name, u]) => `${name}: ${u.from || ''} -> ${u.to || ''}`));
  }

  if (failedPackages.length > 0) {
    s.addHeading('Failures');
    s.addList(failedPackages);
  }

  if (packageErrors.length > 0) {
    s.addHeading('Errors');
    s.addList(packageErrors.map((e) => `${e.name} (${e.phase}): ${e.message}`));
  }

  if (providerMetrics && Object.keys(providerMetrics).length > 0) {
    s.addHeading('Provider cache');
    s.addList(Object.entries(providerMetrics).map(([name, value]) => `${name}: ${value}`));
  }

  await s.write({ overwrite: true });
  summaryWritten = true;
}

export function ensureCleanWorkingTree(cwd: string): string {
  const status = getCommandOutput('git', ['status', '--porcelain'], { cwd });
  if (status.trim()) {
    return 'Working tree is dirty. Please ensure a clean state before running the action.';
  }
  return '';
}
