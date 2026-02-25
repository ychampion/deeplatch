# Architecture

DeepLatch has three runtime surfaces:

- `src/daemon`: PTY session source of truth
- `src/api`: newline-delimited JSON-RPC IPC client
- `src/cli` and `src/mcp`: user/agent adapters over the same daemon API

MCP transports:

- stdio (MCP SDK)
- WebSocket adapter (`ws://127.0.0.1:8765/mcp`)

## Runtime contract

- Build/test/install with Bun.
- Execute daemon/CLI/MCP with Node from `dist/*`.
- IPC transport auto-detects:
  - Unix socket on Linux/macOS
  - named pipe on Windows

## Session lifecycle

Each session tracks:

- `id`, `command`, tags, metadata
- `status`, `pid`, `startedAt`, `endedAt`
- `exitCode`, `signal`, `failureReason`
- `noOutputTimeoutMs`

Status values:

- `running`
- `exited`
- `lost`

## Durability model

Per session storage:

- `events.jsonl`: append-only event stream
- `session.json`: latest durable session metadata

Paths:

- `~/.deeplatch/sessions/<id>/events.jsonl`
- `~/.deeplatch/sessions/<id>/session.json`

On daemon bootstrap:

1. Scan all persisted `session.json` entries.
2. Load session index into memory.
3. Any session persisted as `running` is converted to `lost`.
4. Set `failureReason=daemon_restart_lost`, set `endedAt`, append a `status` event.

## Event model

Event types:

- `stdout`
- `stderr`
- `status`
- `exit`
- `error`

Properties:

- `type`, `sessionId`, `timestamp`, `data`, `sequence`, optional `reason`

The daemon also keeps an in-memory ring buffer (default: 10,000 lines/session).

## Guardrails

- `no_output_timeout`:
  - opt-in per session (`noOutputTimeoutMs`)
  - emits `status` reason `no_output_timeout`
  - terminates process
  - final `failureReason=no_output_timeout`
- `send_input` abuse limits:
  - 64KB max per call
  - 100 calls/sec/session
  - violations return `ERR_POLICY_DENIED`

## Wait primitive

`session.waitFor` (and MCP `wait_for`) uses regex matching with timeout.

Matching order:

1. in-memory buffer
2. persisted event log output lines
3. live stream until timeout
