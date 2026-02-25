# AGENTS.md

## What This Is

DeepLatch is a process persistence and runtime awareness layer for AI agents.
Agents start long-running machine work, detach, and return later to query status, output, and outcomes.

## Why It Matters

- Agent request/response loops are stateless; machine processes are stateful.
- Long-running commands outlive any single agent session.
- Multi-agent setups need a shared runtime ledger of what is running and what finished.

## Tech Stack Choices

- Runtime: Node.js (TypeScript)
- PTY management: `node-pty` (do not substitute with `child_process.spawn`)
- Terminal rendering dependency: `xterm-headless`
- Protocol: MCP + local JSON-RPC IPC
- Transport: Unix socket on Linux/macOS, named pipe on Windows
- Package manager: `bun`
- Build: `tsup`
- Test: `vitest`

## Project Structure

```
src/
  shared/      <- shared types, constants, errors, transport helpers
  daemon/      <- PTY session manager and IPC server
  api/         <- protocol and reusable IPC client
  mcp/         <- MCP tool adapter
  cli/         <- human CLI
```

The daemon is the source of truth. MCP and CLI are clients.

## Build and Test

```bash
bun install
bun run build
bun run dev
bun run test
bun run test:e2e
bun run daemon:start
bun run mcp:start
```

## Non-Obvious Conventions

- Session IDs are caller-supplied for API/MCP.
- CLI can auto-generate IDs when omitted.
- Ring buffer keeps the last 10,000 output lines per session.
- Session event log is append-only JSONL per session.
- Exit/failure states distinguish normal exit from classified failures.
- `noOutputTimeoutMs` is opt-in and disabled by default.
- If no output arrives for `noOutputTimeoutMs`, daemon emits a status event, stops the process, and sets `failureReason=no_output_timeout`.
- `send_input` is policy-limited to 64KB per call and 100 calls/second per session; violations return `ERR_POLICY_DENIED`.
- `wait_for` is available in API and MCP tool surface for regex-based waiting.
