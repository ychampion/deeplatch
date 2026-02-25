# DeepLatch

DeepLatch is a daemon-first process runtime for AI agents.
Agents can start long-running commands, detach, and return later to inspect status/output.

## Why it exists

Agent loops are stateless while machines are stateful. Long-running commands outlive any single model response.
DeepLatch provides a durable process/session layer with structured events and queryable state.

## Features

- Persistent session lifecycle: start, inspect, stop, delete
- Live output streaming + ring buffer history
- Durable per-session event logs (`events.jsonl`)
- Failure classification (`exit_code_nonzero`, `no_output_timeout`, etc.)
- Input guardrails:
  - 64KB max per `send_input` call
  - 100 `send_input` calls/second/session
- Optional inactivity timeout per session (`noOutputTimeoutMs`)
- Regex wait primitive (`wait_for` / `session.waitFor`)
- CLI + daemon IPC API + MCP tool surface

## Installation

```bash
bun install
```

## Build and test

```bash
bun run build
bun run test
bun run test:e2e
```

## Run daemon

```bash
bun run daemon:start
```

## CLI quickstart

```bash
# start a session
bun run src/cli/index.ts start echo hello --id demo

# list sessions
bun run src/cli/index.ts list --json

# fetch logs
bun run src/cli/index.ts logs demo -n 50

# wait for pattern
bun run src/cli/index.ts wait-for demo --pattern hello --timeout-ms 10000

# stop/delete
bun run src/cli/index.ts stop demo
bun run src/cli/index.ts delete demo
```

## MCP tools

- `start_session`
- `get_session`
- `list_sessions`
- `update_session`
- `delete_session`
- `get_output`
- `send_input`
- `wait_for`
- `subscribe`
- `unsubscribe`
- `stop_session`
- `get_snapshot`
- `list_capabilities`

## Runtime paths

Defaults:

- Linux/macOS socket: `~/.deeplatch/daemon.sock`
- Windows pipe: `\\?\\pipe\\deeplatch`
- Data dir: `~/.deeplatch`

Overrides:

- `DEEPLATCH_SOCKET_PATH`
- `DEEPLATCH_DATA_DIR`

## Open source and sustainability

See [docs/opensource.md](docs/opensource.md) for an open-core commercialization model (hosted control plane, enterprise policy packs, support contracts) while keeping core runtime OSS.

## Security note

DeepLatch executes shell commands. Use it with least privilege and scoped working directories.
See [docs/security.md](docs/security.md).

## License

MIT
