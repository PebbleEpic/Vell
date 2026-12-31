import type {DOMElement} from "ink";
import React,{useMemo} from "react";
import {Box,Text,Spacer} from "./ink-adapter.js";
import {useTerminalSize} from "./ink-adapter.js";
import {StreamingMarkdown} from "./ink-adapter.js";
import {BrandMark,useEntrance,mix} from "./motion.js";
import {safeTerminal} from "@vell/engine/core/limits";
import {effortOptions} from "@vell/engine/core/config";
import {modeLabel} from "@vell/engine/core/mode-policy";
import {displayPath,displayLabel,toolSummary as compactPreview} from "./source-bridge.js";
import {toolLabel,toolTarget,toolSummary,elapsedLabel} from "@vell/engine/ui/tool-presentation";
import {compactNumber,gauge} from "./ui-model.js";
import {changeView} from "./change-view.js";
import type {Change} from "./review-model.js";
import type {ContextSnapshot} from "@vell/engine/core/token-context";
export const T={fg:"#bfc1c7",sub:"#a5a5a7",line:"#3c3d40",dim:"#858588",strong:"#f1f1f3",accent:"#e2e2e4",good:"#bfc8c2",warn:"#d5c3a4",bad:"#e4aaa8",panel:"#252629",plus:"#a5d1a9",minus:"#e2a9ac"};
export type Line={kind:"user"|"assistant"|"tool"|"notice"|"job"|"context";text:string;title?:string;name?:string;args?:string;phase?:string;durationMs?:number;details?:string;externalTarget?:string;externalMetadata?:boolean;id?:string;change?:Change;proposal?:string};
const clean=(s:unknown)=>safeTerminal(String(s??""));
export function Header({root,branch,sessionTitle,sessionRef}:{root:string;branch?:string|null;sessionTitle?:string;sessionRef?:(node:DOMElement|null)=>void}){
 const {columns}=useTerminalSize();
 const project=clean(root.split(/[\\/]/u).filter(Boolean).at(-1)??root);
 const location=project+(branch&&columns>=64?" · "+clean(branch):"");
 return <Box marginBottom={1} paddingX={1} flexShrink={0} alignItems="center">
  <BrandMark/><Box flexDirection="column" flexShrink={0}><Text color={T.strong} bold>vell</Text><Text color={T.dim}>0.2.2</Text></Box>
  <Spacer/><Box width={Math.max(8,Math.min(44,columns-27))} flexShrink={1} flexDirection="column" alignItems="flex-end"><Text color={T.sub} wrap="truncate-start">{displayPath(location,Math.max(8,Math.min(44,columns-27)))}</Text>{sessionRef&&<Box ref={sessionRef} gap={1} flexShrink={0}><Text color={T.strong}>Sessions</Text>{columns>=60&&<Text color={T.dim}>· Ctrl+S</Text>}<Text color={T.sub}>⌄</Text></Box>}{sessionTitle&&columns>=76&&<Text color={T.dim} wrap="truncate-end">{displayLabel(clean(sessionTitle),Math.min(44,columns-27))}</Text>}</Box>
 </Box>;
}
export function EmptyConversation({managed,mode}:{managed?:"codex"|"claude"|"opencode"|null;mode?:string}){
 const {ref,eased}=useEntrance(500,60);
 return <Box ref={ref} paddingX={2} flexDirection="column">
  <Text color={mix("#707074",T.sub,eased)}>{managed?"Managed "+managed:modeLabel(mode??"code")} <Text color={T.dim}>· New conversation</Text></Text>
  <Box gap={2} marginTop={1}><Text color={T.sub}>/connect</Text><Text color={T.sub}>/model</Text>{managed?<Text color={T.sub}>/doctor</Text>:<><Text color={T.sub}>/mode</Text><Text color={T.sub}>/effort</Text></>}<Text color={T.sub}>/help</Text></Box>
  <Text color={T.dim}>{managed?"Each prompt is separately approved.":"Ctrl+P files · Ctrl+R prompts · Ctrl+O tools · Ctrl+K context"}</Text>
 </Box>;
}
export const FeedLine=React.memo(function FeedLine({line,inspectable,rowRef}:{line:Line;inspectable?:boolean;rowRef?:(node:DOMElement|null)=>void}){
 const {columns}=useTerminalSize();const change=useMemo(()=>line.change?changeView(line.change):null,[line.change]);
 if(line.kind==="user")return <Box marginTop={1} marginBottom={1} paddingX={1} paddingY={0} backgroundColor={T.panel} flexDirection="row" flexShrink={0}><Text bold color={T.strong}>❯ </Text><Box flexShrink={1} flexGrow={1} minWidth={0}><Text color={T.strong} wrap="wrap">{line.text}</Text></Box></Box>;
 if(line.kind==="notice")return <Box marginTop={1} paddingX={2}><Text color={T.dim}>{line.text}</Text></Box>;
 if(line.kind==="context")return <Box ref={rowRef} paddingX={2} gap={1} marginTop={1} flexShrink={0}><Text color={T.good}>✓</Text><Box flexGrow={1} flexShrink={1} minWidth={0}><Text color={T.sub} wrap="wrap">{line.text}</Text></Box><Text dimColor>›</Text></Box>;
 if(line.kind==="job"){const failed=["failed","blocked","cancelled","timed-out"].includes(line.phase??"");return <Box ref={rowRef} paddingLeft={4} paddingRight={1} gap={1} flexShrink={0}><Text color={failed?T.bad:T.dim}>{line.phase==="completed"?"✓":failed?"×":line.phase==="running"?"○":"·"}</Text><Box flexShrink={1} flexGrow={1} minWidth={0}><Text color={T.sub} wrap="truncate-end">{line.title}{line.text?<Text color={T.dim}> · {line.text}</Text>:null}</Text></Box><Text color={failed?T.bad:T.dim}>{line.phase}{line.durationMs!==undefined?" · "+elapsedLabel(line.durationMs):""}</Text>{inspectable&&<Text dimColor>›</Text>}</Box>;}
 if(line.kind==="tool"){
  const phase=line.phase,name=line.name??line.title??"",finished=phase==="done",failure=["error","denied","cancelled"].includes(phase??""),target=displayPath(line.externalTarget||toolTarget(name,line.args),Math.max(12,Math.floor(columns*0.58))),summary=line.externalMetadata?(finished?"completed":failure?"failed":phase==="proposed"?"pending":"running"):toolSummary(name,phase,line.details)||((line.details&&!/^[{[]/u.test(line.details.trim())&&phase==="done"&&name!=="read_file")?compactPreview(line.details,Math.max(10,Math.floor(columns*.22))):""),elapsed=elapsedLabel(line.durationMs),counts=change?.exact&&finished?change:undefined;
  return <Box ref={rowRef} flexDirection="column" paddingX={2} flexShrink={0}>
   <Box flexDirection="row" gap={1}><Text color={failure?T.bad:finished?T.dim:T.sub}>{failure?"×":finished?"✓":"○"}</Text><Box flexShrink={1} maxWidth={line.externalMetadata?"30%":undefined}><Text color={T.sub} wrap="truncate-end">{toolLabel(name)}</Text></Box><Box flexShrink={1} flexGrow={1} minWidth={0}><Text color={T.fg} wrap="truncate-end">{target||(line.externalMetadata?"No target reported":!summary?clean(line.title):"")}</Text></Box>{counts&&columns>=64?<><Text color={T.plus}>+{counts.additions}</Text><Text color={T.minus}>−{counts.removals}</Text></>:summary?<Box flexShrink={1} maxWidth="37%"><Text color={failure?T.bad:T.dim} wrap="truncate-end">{summary}</Text></Box>:null}{elapsed&&columns>=50&&<Text color={T.dim}>{elapsed}</Text>}{inspectable&&<Text color={T.sub}>›</Text>}</Box>
   {failure&&line.details&&!summary&&<Box paddingLeft={2}><Text color={T.bad} wrap="truncate-end">{clean(line.details).slice(0,180)}</Text></Box>}
  </Box>;
 }
 return <Box flexDirection="column" marginY={1} paddingLeft={2} paddingRight={2} flexShrink={0}><StreamingMarkdown width={Math.max(8,columns-7)}>{line.text||" "}</StreamingMarkdown></Box>;
});
export function StatusLine({session,config,snapshot,managed,managedModel,managedEffort}:{session:any;config:any;snapshot:ContextSnapshot|null;managed?:"codex"|"claude"|"opencode"|null;managedModel?:string;managedEffort?:string}){
 const {columns}=useTerminalSize(),indicator=gauge(snapshot?.utilization);
 const mode=managed?"Managed":modeLabel(session?.mode??"code"),effort=managed==="opencode"?managedEffort||null:!managed&&config&&effortOptions(config).length>1?(config.effort??"auto"):null;
 return <Box paddingX={1} flexShrink={0} gap={1}>
  <Box><Text color={T.sub}>{mode}</Text></Box><Text color={T.dim}>·</Text>
  <Box flexShrink={1} minWidth={0}><Text color={T.fg} wrap="truncate-end">{displayLabel(clean(managed?managed+(managedModel?" · "+managedModel:""):config?.model||"no model"),Math.max(8,columns-(effort?41:28)))}</Text></Box>{effort&&columns>=64&&<Text color={T.sub}>· {effort} effort</Text>}<Spacer/>
  <Box><Text color={indicator.warning?T.warn:T.dim}>{managed?"Context managed":snapshot?(snapshot.limit===null?(snapshot.source==="estimate"?"~":"")+compactNumber(snapshot.used)+" tokens · ?":(snapshot.source==="estimate"?"~":"")+indicator.bar+" "+indicator.label):"Context —"}</Text></Box>
 </Box>;
}
