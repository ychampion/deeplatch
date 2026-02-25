# MCP Tools

DeepLatch MCP adapter exposes the following tools:

- `start_session(id, command, no_output_timeout_ms?, tags?, metadata?)`
- `get_session(id)`
- `list_sessions(status?, tag?)`
- `update_session(id, tags?, metadata?)`
- `delete_session(id)`
- `get_output(session_id, since_sequence?, count?)`
- `send_input(session_id, input)`
- `wait_for(session_id, pattern, timeout_ms?, flags?)`
- `subscribe(session_id)`
- `unsubscribe(session_id)`
- `stop_session(session_id, signal?)`
- `get_snapshot()`
- `list_capabilities()`

## Semantics

- `wait_for` returns `{ matched, line?, sequence?, elapsedMs }`
- `send_input` enforces runtime guardrails
- `list_capabilities` advertises hard limits and timeout defaults
