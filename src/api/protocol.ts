import { IPC_NOTIFICATION_METHODS } from "../shared/constants.js";
import type {
  Capabilities,
  FindResourceParams,
  GetConventionsParams,
  GetMemoryProposalsParams,
  GetSessionContextParams,
  GetSessionSummaryParams,
  GetOutputParams,
  LeaseSessionParams,
  OutputLine,
  PruneSessionsParams,
  PruneSessionsResult,
  ReleaseSessionParams,
  Session,
  SessionContext,
  SessionConventions,
  SessionEvent,
  SessionListParams,
  SessionMemoryProposals,
  SessionResource,
  SessionSummary,
  SessionUpdatePatch,
  Snapshot,
  StartSessionParams,
  WaitForParams,
  WaitForResult,
} from "../shared/types.js";

export interface JsonRpcRequest<P = unknown> {
  jsonrpc: "2.0";
  id: number | string;
  method: string;
  params?: P;
}

export interface JsonRpcNotification<P = unknown> {
  jsonrpc: "2.0";
  method: string;
  params?: P;
}

export interface JsonRpcSuccessResponse<R = unknown> {
  jsonrpc: "2.0";
  id: number | string;
  result: R;
}

export interface JsonRpcErrorResponse {
  jsonrpc: "2.0";
  id: number | string | null;
  error: {
    code: number;
    message: string;
    data?: unknown;
  };
}

export type JsonRpcResponse<R = unknown> = JsonRpcSuccessResponse<R> | JsonRpcErrorResponse;

export interface SessionStartResult {
  session: Session;
}

export interface SessionGetParams {
  id: string;
}

export interface SessionUpdateParams {
  id: string;
  patch: SessionUpdatePatch;
}

export interface SessionDeleteParams {
  id: string;
}

export interface SessionStopParams {
  id: string;
  signal?: string;
  clientId?: string;
}

export interface SessionSubscribeParams {
  id: string;
}

export interface SessionUnsubscribeParams {
  id: string;
}

export interface SessionSendInputParams {
  id: string;
  input: string;
  clientId?: string;
}

export interface SessionWaitForParams extends WaitForParams {}

export interface SessionWaitForRpcResult extends WaitForResult {}

export interface ProtocolMethods {
  "session.start": {
    params: StartSessionParams;
    result: SessionStartResult;
  };
  "session.get": {
    params: SessionGetParams;
    result: Session;
  };
  "session.list": {
    params: SessionListParams;
    result: Session[];
  };
  "session.update": {
    params: SessionUpdateParams;
    result: Session;
  };
  "session.delete": {
    params: SessionDeleteParams;
    result: { deleted: boolean };
  };
  "session.getOutput": {
    params: GetOutputParams;
    result: OutputLine[];
  };
  "session.getContext": {
    params: GetSessionContextParams;
    result: SessionContext;
  };
  "session.getConventions": {
    params: GetConventionsParams;
    result: SessionConventions;
  };
  "session.getMemoryProposals": {
    params: GetMemoryProposalsParams;
    result: SessionMemoryProposals;
  };
  "session.summary": {
    params: GetSessionSummaryParams;
    result: SessionSummary;
  };
  "session.subscribe": {
    params: SessionSubscribeParams;
    result: { subscribed: boolean };
  };
  "session.unsubscribe": {
    params: SessionUnsubscribeParams;
    result: { unsubscribed: boolean };
  };
  "session.stop": {
    params: SessionStopParams;
    result: { stopped: true };
  };
  "session.sendInput": {
    params: SessionSendInputParams;
    result: { accepted: true };
  };
  "session.waitFor": {
    params: SessionWaitForParams;
    result: SessionWaitForRpcResult;
  };
  "session.acquire": {
    params: LeaseSessionParams;
    result: { granted: boolean; lease?: Session["lease"] };
  };
  "session.observe": {
    params: LeaseSessionParams;
    result: { granted: boolean; lease?: Session["lease"] };
  };
  "session.release": {
    params: ReleaseSessionParams;
    result: { released: boolean };
  };
  "system.snapshot": {
    params: Record<string, never>;
    result: Snapshot;
  };
  "system.prune": {
    params: PruneSessionsParams;
    result: PruneSessionsResult;
  };
  "system.capabilities": {
    params: Record<string, never>;
    result: Capabilities;
  };
  "system.ping": {
    params: Record<string, never>;
    result: { ok: true };
  };
  "system.getResources": {
    params: Record<string, never>;
    result: SessionResource[];
  };
  "system.findResource": {
    params: FindResourceParams;
    result: SessionResource | null;
  };
}

export interface SessionEventNotification extends JsonRpcNotification<SessionEvent> {
  method: typeof IPC_NOTIFICATION_METHODS.SESSION_EVENT;
}
