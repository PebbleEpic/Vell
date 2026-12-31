import type {ContextSnapshot} from "./token-context.js";
export type ToolCall = { id: string; name: string; arguments: string };
export type Message =
  | { role: "system" | "user"; content: string }
  | { role: "assistant"; content: string; tools?: ToolCall[] }
  | { role: "tool"; content: string; id: string; name: string };
export type ToolSchema = {
  name: string; description: string; parameters: Record<string, unknown>;
};
export type Usage = { input: number; output: number; cachedInput?: number; cacheWriteInput?: number };
export type Reply = { text: string; tools: ToolCall[]; finish: "stop" | "tools" | "incomplete"; usage?: Usage };
export type ModelInfo = { id: string; label: string; contextWindow?: number; maxOutputTokens?: number; contextWindowSource?: string };
export type Mode = "code" | "plan" | "auto" | "bypass" | "read-only" | "agent"; // "agent" is a legacy input alias
export type ContextCompaction = {before:number;after:number;removed:number;retained:number;summarized:number;source:"tokenizer"|"estimate";durationMs:number;archiveId?:string;detail:string};
export type StreamActivity = {type:"stream";phase:"connected"|"buffered"|"reasoning"|"tool_arguments"|"awaiting_finish";toolCount?:number};
export type Event =
  | StreamActivity
  | { type: "request"; step: number; provider: string; model: string }
  | { type: "text"; text: string }
  | { type: "tool"; name: string; id: string; phase: "proposed" | "awaiting_approval" | "running" | "done" | "denied" | "error" | "cancelled"; detail: string; durationMs?: number; arguments?: string; change?: ChangePreview }
  | { type: "job"; batchId:string; jobId:string; role:string; status:"queued"|"running"|"completed"|"failed"|"blocked"|"cancelled"; durationMs?:number; reason?:string }
  | { type: "usage"; usage: Usage }
  | { type: "context"; phase: "measured"|"compacting"|"compacted"; snapshot:ContextSnapshot; compaction?:ContextCompaction }
  | { type: "warning"; text: string };
export type Emit = (event: Event) => void;
export type ChangePreview = { path: string; kind: "fragment" | "replace" | "create"; before: string | null; after: string };
export type ApprovalRequest = { title: string; detail: string; risk: "read" | "write" | "execute"; change?: ChangePreview };
export type Approve = (request: ApprovalRequest, signal?: AbortSignal) => Promise<boolean>;
export interface Provider {
  readonly name: string; readonly model: string; readonly endpoint?: string;
  listModels(signal?: AbortSignal): Promise<ModelInfo[]>;
  complete(messages: Message[], tools: ToolSchema[], emit: Emit, signal?: AbortSignal): Promise<Reply>;
}
