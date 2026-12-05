# DeepLatch

> **No longer maintained.** This repository is archived and kept as a showcase. It is read-only: issues and pull requests are closed, but you are welcome to fork it under the MIT licence.

DeepLatch is a daemon-first process persistence layer for AI agents.  
Agents can start long-running commands, detach, and later recover exact session state/output.

## Runtime model

- Toolchain: **Bun** (`install`, `build`, `test`)
- Execution: **Node.js** runs built binaries from `dist/`
- Supported platforms: **Windows**, **macOS**, **Linux**

## Core features

- Durable session lifecycle (`start`, `get`, `list`, `update`, `stop`, `delete`)
- Per-session event log (`events.jsonl`) + in-memory ring buffer
- `wait_for` regex primitive for condition-based blocking
- Input guardrails:
  - `64KB` max per `send_input` call
  - `100` `send_input` calls/sec/session
- Optional inactivity timeout (`noOutputTimeoutMs`)
- Restart durability:
  - session metadata persisted to `~/.deeplatch/sessions/<id>/session.json`
  - on daemon restart, previously `running` sessions become `lost` with `failureReason=daemon_restart_lost`

## Install

```bash
bun install
```

## Build and test

```bash
bun run build
bun run test
bun run test:e2e
```

## Start in production mode

```bash
# build once
bun run build

# daemon (source of truth)
node dist/daemon/index.js

# MCP adapter (stdio transport, MCP SDK compliant)
node dist/mcp/index.js

# WebSocket MCP adapter
node dist/mcp/websocket.js

# CLI
node dist/cli/index.js list --json
```

## Scripts

```bash
bun run daemon:start
bun run mcp:start
bun run mcp:ws
bun run mcp:inspect
```

## MCP v1.0 tools

- `start_session`
- `get_session`
- `list_sessions`
- `update_session`
- `delete_session`
- `get_output`
- `wait_for`
- `subscribe`
- `unsubscribe`
- `stop_session`
- `send_input`
- `get_snapshot`
- `list_capabilities`

WebSocket adapter endpoint: `ws://127.0.0.1:8765/mcp`

WebSocket mode supports OpenAI-style event envelopes:

- `response.create` with `deeplatch_tool: { name, args }`
- `response.created` / `response.completed`
- `previous_response_id` chaining with `previous_response_not_found` validation
- one in-flight response per connection (`response_in_progress` error on violation)

## Runtime paths

Defaults:

- Linux/macOS socket: `~/.deeplatch/daemon.sock`
- Windows pipe: `\\?\pipe\deeplatch`
- Data dir: `~/.deeplatch`

Overrides:

- `DEEPLATCH_SOCKET_PATH`
- `DEEPLATCH_DATA_DIR`

## Documentation

- [docs/architecture.md](docs/architecture.md)
- [docs/mcp-tools.md](docs/mcp-tools.md)
- [docs/security.md](docs/security.md)
- [docs/opensource.md](docs/opensource.md)
- [CHANGELOG.md](CHANGELOG.md)

## License

MIT
