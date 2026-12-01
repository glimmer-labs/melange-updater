#!/usr/bin/env node

import minimist from 'minimist';
import * as core from '@actions/core';
import { markFailed, failAndExit, writeSummary } from './core/actionUtils';
import { collectRuntimeInputs, validateRuntimeInputs } from './core/inputs';
import { createWorkflowContext } from './workflows/contextWorkflow';
import { discoverUpdates } from './workflows/discoveryWorkflow';
import { handleNonPrModes } from './workflows/modeWorkflow';
import { preflightLocalRepository, runPrWorkflow } from './workflows/prWorkflow';
import { UpdateEntry, UpdateMap } from './types';
import { createLogger } from './core/logger';
import type { ProviderCacheMetrics } from './providers/providerTypes';

const logger = createLogger('index');

function setOutput(name: string, value: unknown): void {
  try {
    core.setOutput(name, typeof value === 'string' ? value : JSON.stringify(value));
  } catch (_) {
    // Ignore when running as a direct CLI.
  }
}

function writeOutputs(options: {
  status: string;
  updates: UpdateMap;
  pullRequests: Array<{ name: string; url: string; status: string }>;
  manualUpdates: Array<[string, UpdateEntry]>;
  failedPackages: string[];
  providerMetrics: ProviderCacheMetrics;
}): void {
  setOutput('status', options.status);
  setOutput('updates', options.updates);
  setOutput('pull_requests', options.pullRequests);
  setOutput('manual_updates', options.manualUpdates);
  setOutput('failed_packages', options.failedPackages);
  setOutput('provider_cache_metrics', options.providerMetrics);
}

async function main(): Promise<void> {
  const argv = minimist(process.argv.slice(2));
  const inputs = collectRuntimeInputs(argv);

  const validationError = validateRuntimeInputs(inputs);
  if (validationError) failAndExit(validationError);

  const workflowContext = createWorkflowContext(inputs);

  // Fail before discovery side effects such as issue creation.
  if (!inputs.dryRun) {
    preflightLocalRepository(workflowContext, inputs.preview ? undefined : inputs.targetRepo);
  }

  const discovery = await discoverUpdates(workflowContext, inputs);
  const modeResult = await handleNonPrModes(
    workflowContext,
    inputs,
    discovery.packages,
    discovery.updates,
    discovery.packageErrors,
  );

  const updateEntries = Object.entries(discovery.updates);
  const manualUpdates = updateEntries.filter(([, update]) => update.manual) as Array<[string, UpdateEntry]>;

  if (modeResult.handled) {
    const status = modeResult.packageErrors.length > 0 ? 'failed' : 'success';
    const providerMetrics = workflowContext.providerServices.getMetrics();
    logger.info('Provider cache metrics:', providerMetrics);
    await writeSummary({
      mode: modeResult.mode,
      status,
      updates: discovery.updates,
      manualUpdates,
      packageErrors: modeResult.packageErrors,
      providerMetrics,
    });
    writeOutputs({
      status,
      updates: discovery.updates,
      pullRequests: [],
      manualUpdates,
      failedPackages: [],
      providerMetrics,
    });
    if (status === 'failed') {
      markFailed(`${modeResult.packageErrors.length} package error(s) occurred.`);
    }
    return;
  }

  const nonManualUpdates = updateEntries.filter(([, update]) => !update.manual) as Array<[string, UpdateEntry]>;

  if (nonManualUpdates.length === 0) {
    logger.info('Only manual updates detected; nothing to auto-apply.');
    const status = discovery.packageErrors.length > 0 ? 'failed' : 'success';
    const providerMetrics = workflowContext.providerServices.getMetrics();
    logger.info('Provider cache metrics:', providerMetrics);
    await writeSummary({
      mode: 'manual-only',
      status,
      updates: discovery.updates,
      manualUpdates,
      packageErrors: discovery.packageErrors,
      providerMetrics,
    });
    writeOutputs({
      status,
      updates: discovery.updates,
      pullRequests: [],
      manualUpdates,
      failedPackages: [],
      providerMetrics,
    });
    if (status === 'failed') {
      markFailed(`${discovery.packageErrors.length} package error(s) occurred.`);
    }
    return;
  }

  const prResult = await runPrWorkflow(workflowContext, inputs, discovery.packages, nonManualUpdates);
  const allErrors = [...discovery.packageErrors, ...prResult.packageErrors];

  if (manualUpdates.length > 0) {
    logger.info(
      'Manual updates were detected and not auto-applied:',
      manualUpdates.map(([name, update]) => `${name} (${update.from} -> ${update.to})`).join(', '),
    );
  }

  logger.info(`Pull requests reconciled: ${prResult.pullRequests.length}`);
  prResult.pullRequests.forEach((pull) => logger.info(`- ${pull.name} (${pull.status}): ${pull.url}`));

  if (prResult.failedPackages.length) {
    logger.warn(`Packages that failed: ${prResult.failedPackages.join(', ')}`);
  }

  const status = allErrors.length === 0 ? 'success' : prResult.pullRequests.length > 0 ? 'partial-failure' : 'failed';
  const providerMetrics = workflowContext.providerServices.getMetrics();
  logger.info('Provider cache metrics:', providerMetrics);

  await writeSummary({
    mode: 'pr',
    status,
    updates: discovery.updates,
    pullRequests: prResult.pullRequests,
    manualUpdates,
    failedPackages: prResult.failedPackages,
    packageErrors: allErrors,
    providerMetrics,
  });
  writeOutputs({
    status,
    updates: discovery.updates,
    pullRequests: prResult.pullRequests,
    manualUpdates,
    failedPackages: prResult.failedPackages,
    providerMetrics,
  });

  logger.info('Done.');
  if (status !== 'success') {
    markFailed(
      `Melange updater completed with ${allErrors.length} error(s) and ${prResult.failedPackages.length} failed package(s).`,
    );
  }
}

main().catch((error) => {
  logger.error(error);
  markFailed((error as Error).message || String(error));
  process.exitCode = 1;
});
