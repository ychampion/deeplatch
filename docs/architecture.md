# Architecture

DeepLatch is split into three runtime surfaces:

- Daemon (`src/daemon`): source of truth for session state and PTY lifecycle
- API client (`src/api`): JSON-RPC client for daemon IPC
- Adapters (`src/cli`, `src/mcp`): human and agent interfaces

## Session model

A session contains:

- identity: `id`, `command`, tags, metadata
- runtime: status, pid, start/end timestamps
- outcome: exit code/signal/failure reason

Statuses:

- `running`
- `exited`
- `lost`

## Event model

Each session emits ordered events:

- `stdout`
- `stderr`
- `status`
- `exit`
- `error`

Events are persisted as JSONL and also retained in an in-memory ring buffer.

## Guardrails

- Optional inactivity timeout (`noOutputTimeoutMs`)
  - If no stdout/stderr for the configured period, daemon emits status event, stops process, sets `failureReason=no_output_timeout`
- `send_input` limits:
  - max 64KB payload/call
  - max 100 calls/second/session
  - violations return `ERR_POLICY_DENIED`

## Wait primitive

`session.waitFor` / MCP `wait_for` uses regex matching with timeout.
Matching order:

1. current ring buffer
2. persisted event log
3. live event stream until timeout

## IPC

Daemon IPC uses newline-delimited JSON-RPC 2.0 over:

- Unix socket (Linux/macOS)
- named pipe (Windows)

Primary methods include session CRUD, output access, input, wait, stop, snapshot, and capabilities.
