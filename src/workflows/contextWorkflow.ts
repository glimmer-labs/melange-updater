import path from 'path';
import { Octokit } from '@octokit/rest';
import { RuntimeInputs } from '../core/inputs';
import { registerSecret } from '../core/redaction';
import { createLogger } from '../core/logger';
import { MelangeInstaller } from '../integrations/melangeInstaller';
import { WorkflowContext } from './types';

export function createWorkflowContext(inputs: RuntimeInputs): WorkflowContext {
  const logger = createLogger('workflow');
  const absRepoPath = path.resolve(process.cwd(), inputs.repoPath);
  logger.info('Repository path:', absRepoPath);

  registerSecret(inputs.token);
  registerSecret(inputs.releaseMonitorToken);

  const octo = new Octokit({
    auth: inputs.token,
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
  };
}
