# Changelog

All notable changes to this project are documented in this file.

## [1.0.0] - 2026-02-25

### Added
- Standards-compliant MCP server transport using `@modelcontextprotocol/sdk` with stdio lifecycle.
- MCP `wait_for` tool with regex + timeout semantics.
- MCP live streaming tools: `subscribe` and `unsubscribe`.
- WebSocket MCP adapter at `ws://127.0.0.1:8765/mcp` with heartbeat, one in-flight call guard, and outbound event caps.
- Session durability metadata at `~/.deeplatch/sessions/<id>/session.json`.
- Daemon restart recovery: persisted `running` sessions are converted to `lost` with `failureReason=daemon_restart_lost` and a status event.
- Audit trail at `~/.deeplatch/audit.jsonl` for start/stop/kill/delete actions.
- Cross-platform CI matrix for Linux/macOS/Windows (Node 22 + Bun 1.3).
- Release workflow gated on successful matrix test jobs.
- Issue templates for general bugs and platform regressions.

### Changed
- Runtime contract clarified: Node executes built binaries (`dist/*`), Bun is package/build/test toolchain.
- Added strict package metadata (`engines`, publish files list, public publish config).

### Security
- `send_input` guardrails enforced: 64KB max payload and 100 calls/sec/session.
- `no_output_timeout` termination path emits status reason and records `failureReason=no_output_timeout`.
