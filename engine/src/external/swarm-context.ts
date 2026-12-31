/** Shared evidence is prepared locally and appears once in the exact launch
 * preview. Never pluck previous parent conversation data automatically. */
import type {Workspace} from "../tools/workspace.js";
import {buildProjectBrief,formatProjectBrief,verifyProjectBrief} from "../intelligence/project-brief.js";
import {byteLength,safeTerminal} from "../core/limits.js";
import {redactExternal} from "./runtime.js";
import {validateSwarmObjective} from "./swarm-intent.js";
export type SharedTeamEvidence={text:string;verify:(signal?:AbortSignal)=>Promise<void>};
const PROJECT=/\b(?:project|repo(?:sitory)?|codebase|source(?: code)?|files?|tests?|bugs?|regressions?|implementation|architecture|functions?|modules?|dependencies|build|compiler|readme)\b/iu;
/** Only an explicit code/project objective opts into a local bounded sample.
 * Unknown or conversational objectives do not scan the repository. */
export async function prepareSwarmEvidence(workspace:Workspace,objective:string,signal?:AbortSignal,redact:(s:string)=>string=redactExternal):Promise<SharedTeamEvidence|undefined>{
 const query=validateSwarmObjective(objective);
 if(!PROJECT.test(query)||signal?.aborted)return;
 const cleanQuery=validateSwarmObjective(safeTerminal(redact(query)));
 const brief=await buildProjectBrief(workspace,cleanQuery,{maxCandidates:48,maxFiles:6,maxBytes:1024*1024,excerptLines:8,...(signal?{signal}:{})});
 const formatted=formatProjectBrief(brief,4096);
 // If no excerpts fit, the bounded inventory remains legitimate evidence.
 const text=safeTerminal(redact(formatted.text));
 if(!text||byteLength(text)>4096)throw Error("Shared project evidence exceeds 4 KiB after credential screening; shorten the objective");
 return {text,verify:async stop=>verifyProjectBrief(workspace,brief,stop)};
}
