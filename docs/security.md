# Security

DeepLatch executes shell commands inside PTY sessions. Treat it as privileged automation infrastructure.

## Enforced runtime constraints (v1.0)

- Max concurrent sessions: default `50`
- Output buffer size: default `10,000` lines/session
- `send_input` max payload: `64KB` per call
- `send_input` max rate: `100` calls/sec/session
- Optional inactivity timeout (`noOutputTimeoutMs`) with minimum `1000ms` when enabled
- WebSocket MCP outbound stream cap: `1000` events/client (drops additional events and warns)

Violations return structured daemon errors such as `ERR_POLICY_DENIED`.

## Durability and restart behavior

- Session metadata is persisted (`session.json`) and recovered on startup.
- Sessions persisted as `running` are downgraded to `lost` after daemon restart (`failureReason=daemon_restart_lost`).
- Event logs remain append-only (`events.jsonl`).

## Operational guidance

- Run daemon under a non-admin user.
- Restrict working directory scope for automation tasks.
- Use allowlist/denylist command policy before exposing to untrusted agents.
- Forward daemon stderr JSON logs to a centralized logging system.

## Known limits (v1.0)

- Local daemon only (no remote authz/authn).
- No multi-tenant isolation model.
- No resource quotas for CPU/memory beyond session count and input guardrails.
