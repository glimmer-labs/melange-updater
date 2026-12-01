# Contributing

## Requirements

- Node.js 24 and npm
- Git
- Linux for the network-backed Melange binary integration test

## Development

```bash
npm ci
npm run typecheck
npm run test:unit
npm run build
```

Pull requests that add or modify behavior should include regression tests. The unit suite must not depend on Docker, the network, or a GitHub token.

The optional binary integration test downloads a pinned Melange release and verifies checksum checking, extraction, and `melange bump`:

```bash
npm run test:integration
```

## Generated bundle

This repository ships `dist/index.js` as the JavaScript action entrypoint. After changing `src`, dependencies, or action metadata, run:

```bash
npm run build
```

Commit the resulting `dist/index.js` with the source change. CI rebuilds the bundle and fails if the committed artifact differs.

## Code guidelines

- Never interpolate external values into shell command strings. Use the argument-based helpers in `src/core/process.ts`.
- Never place credentials in Git URLs, arguments, logs, summaries, or issues.
- Keep package YAML parsing and provider responses typed and validated.
- Add tests for failure recovery, not only successful paths.
- Do not commit local planning or scratch notes.
