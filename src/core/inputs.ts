import * as core from '@actions/core';

export interface RuntimeInputs {
  targetRepo: string;
  token: string;
  dryRun: boolean;
  preview: boolean;
  releaseMonitorToken: string;
  gitAuthorName: string;
  gitAuthorEmail: string;
  repoPath: string;
  githubLabels: string[];
  githubReviewer: string;
  melangeVersion: string;
  melangeCache: boolean;
  providerCache: boolean;
}

export function parseBooleanFlag(value: unknown): boolean {
  if (value === true || value === undefined || value === null || value === '') return value === true;
  if (value === false) return false;
  if (typeof value !== 'string') {
    throw new Error(`Invalid boolean value: ${String(value)}`);
  }
  const normalized = value.trim().toLowerCase();
  if (normalized === 'true') return true;
  if (normalized === 'false') return false;
  throw new Error(`Invalid boolean value "${value}". Expected true or false.`);
}

function readString(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function getInputValue(name: string, env: NodeJS.ProcessEnv, fallback = ''): string {
  try {
    const val = core.getInput(name, { trimWhitespace: true });
    if (val) return val;
  } catch (_) {
    // Ignore when running outside GitHub Actions.
  }

  const envKey = `INPUT_${name.replace(/-/g, '_').toUpperCase()}`;
  return env[envKey] || fallback;
}

function firstArg(argv: Record<string, unknown>, names: string[]): string {
  for (const name of names) {
    const value = readString(argv[name]);
    if (value) return value;
  }
  return '';
}

function firstValue(argv: Record<string, unknown>, names: string[]): unknown {
  for (const name of names) {
    const value = argv[name];
    if (value !== undefined && value !== '') return value;
  }
  return undefined;
}

function optionalBoolean(value: unknown, defaultValue: boolean): boolean {
  if (value === undefined || value === null || value === '') return defaultValue;
  return parseBooleanFlag(value);
}

export function collectRuntimeInputs(
  argv: Record<string, unknown>,
  env: NodeJS.ProcessEnv = process.env,
): RuntimeInputs {
  const targetRepo = firstArg(argv, ['target-repo', 'repository']) || getInputValue('repository', env);
  const token = firstArg(argv, ['token']) || getInputValue('token', env) || env.GITHUB_TOKEN || '';

  const dryRun = optionalBoolean(
    firstValue(argv, ['dry-run']) ?? getInputValue('dry_run', env) ?? getInputValue('dry-run', env),
    false,
  );
  const preview = optionalBoolean(
    firstValue(argv, ['preview', 'no-commit']) ??
      getInputValue('preview', env) ??
      getInputValue('no_commit', env) ??
      getInputValue('no-commit', env),
    false,
  );

  const releaseMonitorToken =
    firstArg(argv, ['release-monitor-token']) ||
    getInputValue('release_monitor_token', env) ||
    env.RELEASE_MONITOR_TOKEN ||
    '';

  const gitAuthorName =
    firstArg(argv, ['git-author-name']) || getInputValue('git_author_name', env) || 'melange-updater';
  const gitAuthorEmail =
    firstArg(argv, ['git-author-email']) || getInputValue('git_author_email', env) || 'noreply@example.com';
  const repoPath = firstArg(argv, ['repo-path']) || getInputValue('repo_path', env) || env.GITHUB_WORKSPACE || '.';

  const githubLabels = (
    firstArg(argv, ['github-labels', 'github_labels']) ||
    getInputValue('github_labels', env) ||
    getInputValue('github-labels', env)
  )
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);

  const githubReviewer =
    firstArg(argv, ['github-reviewer', 'github_reviewer']) ||
    getInputValue('github_reviewer', env) ||
    getInputValue('github-reviewer', env);

  const melangeVersion =
    firstArg(argv, ['melange-version', 'melange_version']) || getInputValue('melange_version', env) || 'latest';

  const melangeCache = optionalBoolean(
    firstValue(argv, ['melange-cache', 'melange_cache']) ??
      getInputValue('melange_cache', env) ??
      getInputValue('melange-cache', env),
    true,
  );

  const providerCache = optionalBoolean(
    firstValue(argv, ['provider-cache', 'provider_cache']) ??
      getInputValue('provider_cache', env) ??
      getInputValue('provider-cache', env),
    true,
  );

  return {
    targetRepo,
    token,
    dryRun,
    preview,
    releaseMonitorToken,
    gitAuthorName,
    gitAuthorEmail,
    repoPath,
    githubLabels,
    githubReviewer,
    melangeVersion,
    melangeCache,
    providerCache,
  };
}

export function validateRuntimeInputs(inputs: RuntimeInputs): string | null {
  if (!inputs.targetRepo) {
    return 'No target repo specified. Use --target-repo owner/repo';
  }

  if (!/^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})\/[A-Za-z0-9._-]{1,100}$/.test(inputs.targetRepo)) {
    return 'Invalid target repo format. Expected GitHub owner/repo';
  }

  if (inputs.dryRun && inputs.preview) {
    return 'dry_run and preview cannot be enabled at the same time.';
  }

  if (!inputs.token && !inputs.dryRun && !inputs.preview) {
    return 'No token provided. Use --token or set GITHUB_TOKEN (or run with --dry-run/--preview)';
  }

  if (!/^(?:latest|v?\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)$/.test(inputs.melangeVersion)) {
    return 'Invalid melange_version. Expected latest or a release tag such as v0.66.0.';
  }

  return null;
}
