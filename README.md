Melange Updater
=========================

A Node 24 GitHub Action that updates [melange](https://github.com/chainguard-dev/melange) package YAML files. It discovers versions from Release Monitor, GitHub releases/tags, and Git tags, applies package-specific transforms, resolves the expected source commit, and opens one pull request per package.

The action downloads a verified precompiled Melange binary from the official `chainguard-dev/melange` GitHub releases. Docker is not required.

Behavior
--------

- Finds melange YAML files containing both `package` and `update` blocks.
- Discovers candidates from Release Monitor, GitHub releases/tags, then Git tags.
- Applies strip/transform/ignore rules before choosing the highest eligible version.
- Prevents non-semver downgrades and reports malformed package configuration.
- Resolves annotated and lightweight tags to the underlying source commit.
- Uses isolated Git worktrees, so failures cannot leave the checkout half-modified.
- Creates or updates one branch/PR per automatic package.
- Recreates a missing PR after an interrupted push/PR creation.
- Does not repeatedly reopen a PR that a human closed for the same target version.
- Reports manual packages without changing them.
- Opens or reuses a GitHub issue when package processing fails.
- Publishes JSON action outputs and a job summary.

Requirements
------------

- A runner with Node 24 action support.
- Linux x64 or arm64 for the downloaded Melange binary.
- A token with `contents: write`, `pull-requests: write`, and `issues: write`.
- The checked-out repository's `origin` must match the `repository` input.
- For organization repositories, enable “Allow GitHub Actions to create and approve pull requests.”

Workflow example
----------------

Pin the action to a reviewed release tag or, preferably, a full commit SHA. Do not use `@main`.

```yaml
name: Update melange packages

on:
  schedule:
    - cron: '17 6 * * *'
  workflow_dispatch:

permissions:
  contents: write
  pull-requests: write
  issues: write

concurrency:
  group: melange-updater-${{ github.repository }}
  cancel-in-progress: false

jobs:
  update:
    runs-on: ubuntu-latest
    timeout-minutes: 30
    steps:
      - uses: actions/checkout@<reviewed-full-sha> # pin the action by SHA
        with:
          fetch-depth: 0

      - uses: glimmer-labs/melange-updater@v0 # prefer a full commit SHA
        with:
          repository: ${{ github.repository }}
          token: ${{ secrets.GITHUB_TOKEN }}
          git_author_name: CI Bot
          git_author_email: ci@example.com
          github_labels: request-version-update,automated pr
          github_reviewer: octo-reviewer
          melange_version: latest
          melange_cache: 'true'
```

PRs created with the repository `GITHUB_TOKEN` generally do not trigger subsequent workflows. Use a GitHub App or appropriately scoped PAT if downstream PR checks must run.

Inputs
------

| Input                   | Required       | Default               | Description                                              |
| ----------------------- | -------------- | --------------------- | -------------------------------------------------------- |
| `repository`            | yes            | —                     | Target repository as `owner/repo`.                       |
| `token`                 | for write mode | —                     | GitHub token. Optional for dry-run/preview.              |
| `release_monitor_token` | no             | —                     | Release Monitor API token.                               |
| `git_author_name`       | no             | `melange-updater`     | Commit author name.                                      |
| `git_author_email`      | no             | `noreply@example.com` | Commit author email.                                     |
| `github_labels`         | no             | —                     | Comma-separated labels for created/updated PRs.          |
| `github_reviewer`       | no             | —                     | Login to request as reviewer.                            |
| `repo_path`             | no             | `GITHUB_WORKSPACE`    | Checked-out target repository root.                      |
| `preview`               | no             | `false`               | Apply updates locally without branch/commit/push/PR.     |
| `dry_run`               | no             | `false`               | Report candidates without writes or Melange download.    |
| `melange_version`       | no             | `latest`              | `latest` or an exact tag such as `v0.66.0`.              |
| `melange_cache`         | no             | `true`                | Cache the verified binary between runs.                  |
| `provider_cache`        | no             | `true`                | Cache public GitHub responses and revalidate with ETags. |

`dry_run` and `preview` cannot be enabled together.

Melange installation and cache
------------------------------

- `latest` resolves the current GitHub release once per invocation that actually needs a bump.
- The binary cache key includes the concrete Melange release, OS, and architecture.
- With an unchanged version, release assets are not downloaded again.
- A new Melange release creates a new cache entry and is downloaded once.
- An exact `melange_version` cache hit avoids the release API lookup entirely.
- `melange_cache: false` installs into a temporary directory and saves no persistent cache.
- Archives are checked against the release's `checksums.txt`; a mismatch is fatal.
- A corrupt cache entry is discarded and reinstalled for the same version.
- Dry-run, no-update, and manual-only runs do not resolve or download Melange.

The action supports Linux x64 (`amd64`) and arm64. Other platforms fail before downloading.

Provider response cache
-----------------------

GitHub releases and tags are fetched once per run even when several packages query the same upstream repository. Raw candidates are shared across package-specific filters and transforms.

When `provider_cache` is enabled:

- Public upstream release/tag responses and their ETags are stored in the Actions cache.
- Every required page is revalidated with `If-None-Match`; unchanged pages return 304 and reuse cached data.
- A changed page, new page, or removed trailing page produces a new immutable cache snapshot.
- Private or internal upstream repositories bypass persistent caching and use live, per-run responses only.
- Revalidation failures fail the package rather than silently using stale data.
- Credentials and authorization headers are never stored in provider snapshots.

The first run performs the normal paginated requests plus one repository visibility check. Later unchanged runs perform conditional requests that do not consume GitHub's primary rate limit when they return 304.

Outputs
-------

| Output                   | Description                                         |
| ------------------------ | --------------------------------------------------- |
| `status`                 | `success`, `partial-failure`, or `failed`.          |
| `updates`                | JSON object of discovered package updates.          |
| `pull_requests`          | JSON array of `{ name, url, status }`.              |
| `manual_updates`         | JSON array of manual updates that were not applied. |
| `failed_packages`        | JSON array of failed package names.                 |
| `provider_cache_metrics` | JSON provider cache and memoization counters.       |

Dry-run
-------

```yaml
permissions:
  contents: read

jobs:
  report:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@<reviewed-full-sha> # pin by SHA
        with:
          fetch-depth: 0
      - uses: glimmer-labs/melange-updater@v0 # prefer a full commit SHA
        with:
          repository: ${{ github.repository }}
          dry_run: 'true'
```

Preview applies changes to the checked-out repository but does not create branches, commits, pushes, or PRs. It requires a clean worktree and downloads Melange only when an automatic update is available.

Local development
-----------------

```bash
npm ci
npm run typecheck
npm run test:unit
npm run build
```

Run the locally built action with a token supplied through the environment rather than command-line arguments:

```bash
GITHUB_TOKEN=... node dist/index.js \
  --target-repo your-org/your-repo \
  --repo-path /path/to/checkout \
  --git-author-name "CI Bot" \
  --git-author-email "ci@example.com" \
  --dry-run
```

The network-backed binary integration test is opt-in:

```bash
npm run test:integration
```

Commit the regenerated `dist/` files whenever source or dependencies change. CI verifies that the committed bundle is current. Pushing a `v*` tag runs the release workflow, which reruns validation and creates a GitHub release for consumers.

Security
--------

- Git commands and Melange are executed without a shell, with argument arrays.
- GitHub credentials are provided through a private Git askpass helper, never a remote URL or process argument.
- Tokens are masked in command logs, errors, summaries, and issues.
- Do not run write-enabled updates on untrusted PR checkouts under `pull_request_target`.
- Persistent provider snapshots contain public upstream metadata only. Private repository responses bypass the persistent cache.
- See [SECURITY.md](SECURITY.md) for vulnerability reporting.
