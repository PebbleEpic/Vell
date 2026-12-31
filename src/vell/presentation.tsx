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
import {T} from "./theme.js";
export {T} from "./theme.js";
export type Line={kind:"user"|"assistant"|"tool"|"notice"|"job"|"context";text:string;title?:string;name?:string;args?:string;phase?:string;durationMs?:number;details?:string;externalTarget?:string;externalMetadata?:boolean;id?:string;change?:Change;proposal?:string};
const clean=(s:unknown)=>safeTerminal(String(s??""));
/** A two-cell-high folded mark for the active conversation. The full animated
 * raster remains on the welcome screen; neither is a font-dependent icon. */
function CompactMark(){
 return <Box width={5} flexShrink={0} flexDirection="column">
  <Text><Text color={T.logoDark}>▀▄</Text> <Text color={T.logoLight}>▄▀</Text></Text>
  <Text>  <Text color={T.logoLight}>▀</Text>  </Text>
 </Box>;
}
export function Header({root,branch,sessionTitle,sessionRef,paletteRef,themeRef,themeName,compact=false}:{root:string;branch?:string|null;sessionTitle?:string;sessionRef?:(node:DOMElement|null)=>void;paletteRef?:(node:DOMElement|null)=>void;themeRef?:(node:DOMElement|null)=>void;themeName?:string;compact?:boolean}){
 const {columns}=useTerminalSize();
 const project=clean(root.split(/[\\/]/u).filter(Boolean).at(-1)??root);
 const location=project+(branch&&columns>=64?" / "+clean(branch):"");
 const showTheme=!!themeRef&&columns>=96,showCommands=!!paletteRef&&columns>=66,showSessions=!!sessionRef;
 const controlBudget=(showTheme?15:0)+(showCommands?13:0)+(showSessions?13:0);
 const titleWidth=Math.max(8,columns-15-controlBudget);
 const title=displayLabel(clean(sessionTitle||"New conversation"),titleWidth);
 const controls=<Box alignItems="center" alignSelf={compact?"flex-start":undefined} gap={2} flexShrink={0}>
  {showTheme&&<Box ref={themeRef} gap={1}><Text color={T.accent}>◈</Text><Text color={T.sub}>{displayLabel(themeName??"Theme",8)}</Text></Box>}
  {showCommands&&<Box ref={paletteRef} gap={1}><Text color={T.link}>⌘</Text><Text color={T.strong}>Commands</Text></Box>}
  {showSessions&&<Box ref={sessionRef} gap={1}><Text color={T.link}>▤</Text><Text color={T.strong}>Sessions</Text><Text color={T.dim}>⌄</Text></Box>}
 </Box>;
 if(compact)return <Box backgroundColor={T.rail} marginBottom={1} paddingX={1} flexShrink={0} alignItems="center" gap={1}>
  <CompactMark/>
  <Box flexDirection="column" flexGrow={1} flexShrink={1} minWidth={0}>
   <Box gap={1} minWidth={0}><Text bold color={T.strong}>vell</Text><Text color={T.line}>│</Text><Box flexShrink={1} minWidth={0}><Text color={T.sub} wrap="truncate-end">{displayPath(location,Math.max(6,titleWidth-7))}</Text></Box></Box>
   <Text bold color={T.strong} wrap="truncate-end">{title}</Text>
  </Box>
  {controls}
 </Box>;
 return <Box marginBottom={1} paddingX={1} flexShrink={0} alignItems="center" gap={1}>
  <BrandMark/><Box flexDirection="column" flexShrink={0}><Text color={T.strong} bold>vell</Text><Text color={T.dim}>0.2.4</Text></Box>
  <Box flexGrow={1} flexShrink={1} minWidth={0} justifyContent="flex-end"><Text color={T.sub} wrap="truncate-start">{displayPath(location,Math.max(8,columns-29-controlBudget))}</Text></Box>
  {controls}
 </Box>;
}
export function EmptyConversation({managed,mode,wide}:{managed?:"codex"|"claude"|"opencode"|null;mode?:string;wide?:boolean}){
 const {ref,eased}=useEntrance(500,60);
 return <Box ref={ref} paddingX={2} flexDirection="column" alignItems="flex-start" marginTop={wide?2:1}>
  <Text bold color={mix(T.dim,T.accent,eased)}>New conversation</Text>
  <Text color={T.dim}>{managed?"Managed "+managed:modeLabel(mode??"code")} · {managed?"Each prompt is separately approved.":"Your project, ready to work."}</Text>
  <Box marginTop={1} flexDirection="column"><Text color={T.sub}>Start with a task, file, or question.</Text><Text color={T.dim}>/model choose model · /connect switch provider</Text></Box>
 </Box>;
}
export const FeedLine=React.memo(function FeedLine({line,inspectable,rowRef,width}:{line:Line;inspectable?:boolean;rowRef?:(node:DOMElement|null)=>void;width?:number}){
 const terminal=useTerminalSize();const columns=width??terminal.columns;const change=useMemo(()=>line.change?changeView(line.change):null,[line.change]);
 if(line.kind==="user")return <Box marginTop={1} marginBottom={1} paddingX={1} backgroundColor={T.panel} borderStyle="single" borderLeft borderRight={false} borderTop={false} borderBottom={false} borderColor={T.accent} flexDirection="row" flexShrink={0}><Text bold color={T.accent}>❯ </Text><Box flexShrink={1} flexGrow={1} minWidth={0}><Text color={T.strong} wrap="wrap">{line.text}</Text></Box></Box>;
 if(line.kind==="notice")return <Box marginTop={1} paddingX={2}><Text color={T.dim}>{line.text}</Text></Box>;
 if(line.kind==="context")return <Box ref={rowRef} paddingX={2} gap={1} marginTop={1} flexShrink={0}><Text color={T.good}>✓</Text><Box flexGrow={1} flexShrink={1} minWidth={0}><Text color={T.sub} wrap="wrap">{line.text}</Text></Box><Text dimColor>›</Text></Box>;
 if(line.kind==="job"){const failed=["failed","blocked","cancelled","timed-out"].includes(line.phase??"");return <Box ref={rowRef} paddingLeft={4} paddingRight={1} gap={1} flexShrink={0}><Text color={failed?T.bad:line.phase==="completed"?T.good:line.phase==="running"?T.link:T.dim}>{line.phase==="completed"?"✓":failed?"×":line.phase==="running"?"○":"·"}</Text><Box flexShrink={1} flexGrow={1} minWidth={0}><Text color={T.sub} wrap="truncate-end">{line.title}{line.text?<Text color={T.dim}> · {line.text}</Text>:null}</Text></Box><Text color={failed?T.bad:line.phase==="completed"?T.good:line.phase==="running"?T.link:T.dim}>{line.phase}{line.durationMs!==undefined?" · "+elapsedLabel(line.durationMs):""}</Text>{inspectable&&<Text dimColor>›</Text>}</Box>;}
 if(line.kind==="tool"){
  const phase=line.phase,name=line.name??line.title??"",finished=phase==="done",failure=["error","denied","cancelled"].includes(phase??""),target=displayPath(line.externalTarget||toolTarget(name,line.args),Math.max(12,Math.floor(columns*0.58))),summary=line.externalMetadata?(finished?"completed":failure?"failed":phase==="proposed"?"pending":"running"):toolSummary(name,phase,line.details)||((line.details&&!/^[{[]/u.test(line.details.trim())&&phase==="done"&&name!=="read_file")?compactPreview(line.details,Math.max(10,Math.floor(columns*.22))):""),elapsed=elapsedLabel(line.durationMs),counts=change?.exact&&finished?change:undefined;
  return <Box ref={rowRef} flexDirection="column" paddingX={2} flexShrink={0}>
   <Box flexDirection="row" gap={1}><Text color={failure?T.bad:finished?T.good:phase==="awaiting_approval"?T.warn:T.link}>{failure?"×":finished?"✓":"○"}</Text><Box flexShrink={1} maxWidth={line.externalMetadata?"30%":undefined}><Text color={T.link} wrap="truncate-end">{toolLabel(name)}</Text></Box><Box flexShrink={1} flexGrow={1} minWidth={0}><Text color={T.strong} wrap="truncate-end">{target||(line.externalMetadata?"No target reported":!summary?clean(line.title):"")}</Text></Box>{counts&&columns>=64?<><Text color={T.plus}>+{counts.additions}</Text><Text color={T.minus}>−{counts.removals}</Text></>:summary?<Box flexShrink={1} maxWidth="37%"><Text color={failure?T.bad:T.dim} wrap="truncate-end">{summary}</Text></Box>:null}{elapsed&&columns>=50&&<Text color={T.dim}>{elapsed}</Text>}{inspectable&&<Text color={T.sub}>›</Text>}</Box>
   {failure&&line.details&&!summary&&<Box paddingLeft={2}><Text color={T.bad} wrap="truncate-end">{clean(line.details).slice(0,180)}</Text></Box>}
  </Box>;
 }
 return <Box flexDirection="column" marginY={1} paddingLeft={2} paddingRight={1} flexShrink={0}><StreamingMarkdown width={Math.max(8,columns-7)}>{line.text||" "}</StreamingMarkdown></Box>;
});
export function StatusLine({session,config,snapshot,managed,managedModel,managedEffort,width}:{session:any;config:any;snapshot:ContextSnapshot|null;managed?:"codex"|"claude"|"opencode"|null;managedModel?:string;managedEffort?:string;width?:number}){
 const terminal=useTerminalSize(),columns=width??terminal.columns,indicator=gauge(snapshot?.utilization);
 const mode=managed?"Managed":modeLabel(session?.mode??"code"),effort=managed==="opencode"?managedEffort||null:!managed&&config&&effortOptions(config).length>1?(config.effort??"auto"):null;
 return <Box width="100%" paddingX={1} flexShrink={0} gap={1}>
  <Box><Text bold color={T.accent}>{mode}</Text></Box><Text color={T.dim}>·</Text>
  <Box flexShrink={1} minWidth={0}><Text color={T.fg} wrap="truncate-end">{displayLabel(clean(managed?managed+(managedModel?" · "+managedModel:""):config?.model||"no model"),Math.max(8,columns-(effort?41:28)))}</Text></Box>{effort&&columns>=64&&<Text color={T.sub}>· {effort} effort</Text>}<Spacer/>
  <Box><Text color={indicator.warning?T.warn:T.link}>{managed?"Context managed":snapshot?(snapshot.limit===null?(snapshot.source==="estimate"?"~":"")+compactNumber(snapshot.used)+" tokens · ?":(snapshot.source==="estimate"?"~":"")+indicator.bar+" "+indicator.label):"Context —"}</Text></Box>
 </Box>;
}
