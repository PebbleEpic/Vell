import type {Approve} from "../core/types.js";
/** Shared contract for installed, user-authorized external processes. */
export type ExternalProvider = "codex" | "claude" | "opencode";
export type ExternalUsage = { input:number; output:number; cachedInput?:number };
export type ExternalEvent =
 | {type:"text";text:string;id?:string}
 | {type:"status";text:string}
 | {type:"tool";name:string;id?:string;target?:string;detail?:string;state?:"pending"|"in_progress"|"completed"|"failed";status:"started"|"completed"|"failed"}
 | {type:"session";id:string}
 | {type:"usage";usage:ExternalUsage}
 | {type:"models";models:{id:string;label?:string}[];currentModel?:string;efforts?:{id:string;label?:string}[];currentEffort?:string};
export type ExternalRequest = {
 executable:string; cwd:string; prompt:string; model?:string; effort?:string; sessionId?:string; approve?:Approve; signal?:AbortSignal;
 timeoutMs?:number; onEvent?:(event:ExternalEvent)=>void;
};
export type ExternalResult = {
 ok:boolean; summary:string; exitCode:number|null; completion?:"protocol"; reason?:string;
 sessionId?:string; usage?:ExternalUsage; cancelled?:boolean;
};
export type ExternalStatus = {available:boolean;version?:string;authenticated?:boolean;detail:string};
