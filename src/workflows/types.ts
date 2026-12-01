import { Octokit } from '@octokit/rest';
import { Logger } from '../core/logger';
import { PackageInfo } from '../types';
import { UpdateMap } from '../types';
import { MelangeInstaller } from '../integrations/melangeInstaller';

export interface WorkflowContext {
  absRepoPath: string;
  octo: Octokit;
  issueTracker: Set<string>;
  logger: Logger;
  melangeInstaller: MelangeInstaller;
}

export type PackageMap = Record<string, PackageInfo>;

export interface PackageError {
  name: string;
  phase: string;
  message: string;
}

export interface DiscoveryResult {
  packages: PackageMap;
  updates: UpdateMap;
  packageErrors: PackageError[];
}

export type PullRequestStatus = 'created' | 'updated' | 'reused' | 'suppressed';

export interface PullRequestResult {
  name: string;
  url: string;
  status: PullRequestStatus;
}

export interface PrWorkflowResult {
  pullRequests: PullRequestResult[];
  failedPackages: string[];
  packageErrors: PackageError[];
}
