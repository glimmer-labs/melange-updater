# Security policy

## Reporting a vulnerability

Please report security issues privately through GitHub's **Security → Report a vulnerability** flow for this repository. Do not open a public issue containing credentials, exploit details, or reproduction data that could expose other users.

Include the affected version/commit, impact, and a minimal reproduction where possible.

## Supported versions

Security fixes are made on the latest `main` and included in the next tagged release. Consumers should pin a full commit SHA or a reviewed release tag rather than following `main`.

## Credential handling

- The action never adds tokens to Git remote URLs or command arguments.
- Git authentication uses an isolated askpass helper supplied through the child environment.
- Command output, errors, summaries, and issues redact registered secrets and common GitHub token formats.
- Downloaded Melange archives are verified against the official release checksums before execution.

If a token is exposed in CI logs, revoke and rotate it immediately. GitHub's secret masking is defense in depth, not a substitute for rotation.

## Untrusted repositories

Do not run write-enabled updates against untrusted pull-request checkouts, especially under `pull_request_target`. Package YAML controls upstream repository URLs and update configuration and should be treated as trusted repository input.
