import path from 'path';
import { Octokit } from '@octokit/rest';
import { RuntimeInputs } from '../core/inputs';
import { registerSecret } from '../core/redaction';
import { createLogger } from '../core/logger';
import { MelangeInstaller } from '../integrations/melangeInstaller';
import { createProviderServices } from '../providers/githubConditionalClient';
import { WorkflowContext } from './types';

export function createWorkflowContext(inputs: RuntimeInputs): WorkflowContext {
  const logger = createLogger('workflow');
  const absRepoPath = path.resolve(process.cwd(), inputs.repoPath);
  logger.info('Repository path:', absRepoPath);

  registerSecret(inputs.token);
  registerSecret(inputs.releaseMonitorToken);

  const baseUrl = process.env.GITHUB_API_URL || 'https://api.github.com';
  const octo = new Octokit({
    auth: inputs.token,
    baseUrl,
    request: { timeout: 20_000 },
  });
  return {
    absRepoPath,
    octo,
    issueTracker: new Set<string>(),
    logger,
    melangeInstaller: new MelangeInstaller({
      client: octo,
      logger: createLogger('melange'),
      requestedVersion: inputs.melangeVersion,
      cacheEnabled: inputs.melangeCache,
      env: process.env,
    }),
    providerServices: createProviderServices({
      client: octo,
      logger: createLogger('providers'),
      cacheEnabled: inputs.providerCache,
      baseUrl,
      env: process.env,
    }),
  };
}
