# Security

DeepLatch can execute arbitrary shell commands via PTY sessions.

## Current controls

- Session concurrency limit
- `send_input` size/rate limits
- optional inactivity timeout kill switch
- structured daemon errors for policy denials

## Recommended deployment posture

- Run daemon under a non-admin service account
- Restrict filesystem scope with OS sandboxing and working-dir policy
- Restrict network egress if running untrusted commands
- Forward logs/audit events to SIEM

## Future hardening

- command allow/deny config file with explicit policy engine
- per-session CPU/memory/time quotas
- multi-tenant authz boundaries
- signed remote control-plane identities
