# Contributing

Thanks for contributing to DeepLatch.

## Local setup

```bash
bun install
bun run build
bun run test
bun run test:e2e
```

## Standards

- Keep daemon as source of truth.
- Add/extend tests for behavioral changes.
- Prefer explicit error codes and typed contracts.
- Keep cross-platform behavior (Windows + Unix) in mind.

## Pull requests

- Describe problem, change, and verification steps.
- Include relevant logs/screenshots for runtime issues.
- Keep PRs scoped and reviewable.
