# MCP Tools (v1.0)

DeepLatch MCP uses `@modelcontextprotocol/sdk` with stdio transport and tool registration.

## Tool list

- `start_session(id, command, no_output_timeout_ms?, tags?, metadata?, cwd?, shell?)`
- `get_session(id)`
- `list_sessions(status?, tag?)`
- `update_session(id, tags?, metadata?)`
- `delete_session(id)`
- `get_output(session_id, since_sequence?, count?)`
- `wait_for(session_id, pattern, timeout_ms?, flags?)`
- `subscribe(session_id)`
- `unsubscribe(session_id)`
- `stop_session(session_id, signal?)`
- `send_input(session_id, input)`
- `get_snapshot()`
- `list_capabilities()`

## Semantics

- `wait_for` returns:
  - `{ matched: boolean, line?: string, sequence?: number, elapsedMs: number }`
- `send_input` limits are enforced at daemon level:
  - 64KB per call
  - 100 calls/sec/session
- `list_capabilities` exposes limits and timeout defaults.

## Streaming notifications

When subscribed, session events are forwarded as MCP notifications:

- stdio MCP: `notifications/deeplatch/session_event`
- WebSocket MCP: `type = "deeplatch.session.event"`

WebSocket adapter:

- URL: `ws://127.0.0.1:8765/mcp`
- heartbeat ping interval: `20s`
- outbound event cap: `1000` events/client (`drop + warn` after cap)
- one in-flight `deeplatch.tool.call` per client (returns `response_in_progress` if violated)

## WebSocket mode (OpenAI-style envelopes)

The adapter also accepts:

- request: `type = "response.create"`
- payload: `deeplatch_tool: { name, args }`
- optional chaining: `previous_response_id`

Responses:

- `type = "response.created"`
- `type = "response.completed"`
- `type = "error"` with codes including:
  - `response_in_progress`
  - `previous_response_not_found`

## Error behavior

Tool-level errors are returned as MCP tool results (`isError: true`) with structured error payload:

```json
{
  "error": {
    "code": "ERR_POLICY_DENIED",
    "message": "send_input exceeds 65536 bytes",
    "details": {
      "maxBytes": 65536,
      "actualBytes": 70000
    }
  }
}
```
