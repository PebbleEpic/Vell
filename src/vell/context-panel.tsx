import React from "react";
import {Box,Text,Spacer} from "./ink-adapter.js";
import {ScrollBox} from "./ink-adapter.js";
import {useTerminalSize} from "./ink-adapter.js";
import {compactNumber,gauge} from "./ui-model.js";
import {T} from "./presentation.js";
import {Orbit} from "./motion.js";
import {safeNotice} from "./ui-model.js";
const exactTokens=(n:number|null|undefined)=>n===null||n===undefined||!Number.isFinite(n)?"—":n.toLocaleString("en-US");
import type {ContextSnapshot} from "@vell/engine/core/token-context";

export type ContextCompaction={before:number;after:number;removed:number;retained:number;summarized:number;source:"tokenizer"|"estimate";durationMs:number;archiveId?:string;detail:string};
export function contextEventTitle(event:ContextCompaction):string{
 const recovered=Math.max(0,event.before-event.after);
 return recovered>0
  ?"Context compacted · "+compactNumber(recovered)+(event.source==="estimate"?" estimated":"")+" tokens recovered"
  :"Context compacted · no token reduction";
}
export function contextEventDetail(event:ContextCompaction):string{
 return [
  compactNumber(event.before)+" → "+compactNumber(event.after)+" tokens ("+(event.source==="tokenizer"?"tokenizer + estimated framing":"estimated")+")",
  event.retained+" retained · "+event.summarized+" summarized · "+event.removed+" archived/excluded",
  "Duration: "+Math.round(event.durationMs)+" ms",
  event.archiveId?"Original conversation saved in Sessions.":"No separate archive in this operation.",
  safeNotice(event.detail),
 ].filter(Boolean).join("\n");
}
function Row({label,value,color}:{label:string;value:string;color?:string}){
 return <Box flexDirection="row" gap={1} flexShrink={0}><Text color={T.sub}>{label}</Text><Spacer/><Text color={color??T.fg}>{value}</Text></Box>;
}
/** Native window and last provider-reported usage are deliberately separate.
 * An installed managed agent's internal context is never estimated here. */
export function ContextPanel({snapshot,managed,history,usage,scrollRef,busy,activity,started,archive,toolScope}:{snapshot:ContextSnapshot|null;managed:string|null;history:readonly ContextCompaction[];usage:{input:number;output:number;cached?:number};scrollRef:any;busy:boolean;activity:string;started:number;archive:boolean;toolScope?:ContextSnapshot["toolScope"]}){
 const {columns}=useTerminalSize(),indicator=gauge(snapshot?.utilization);
 const details=snapshot?.breakdown;
 return <Box flexDirection="column" flexGrow={1} flexShrink={1} minHeight={0} paddingX={1}>
  <Box gap={1} marginBottom={1}><Text bold color={T.strong}>Context</Text><Spacer/><Text color={T.dim}>Esc close</Text></Box>
  <ScrollBox ref={scrollRef} flexGrow={1} flexShrink={1} flexBasis={0} flexDirection="column" minHeight={1}>
   {managed?<Box flexDirection="column"><Text color={T.fg}>{managed} manages its own context.</Text><Text color={T.sub}>Internal window and compaction are not observable through this bridge.</Text><Box marginTop={1} flexDirection="column"><Row label="Reported input this view" value={exactTokens(usage.input)}/><Row label="Reported output this view" value={exactTokens(usage.output)}/></Box></Box>:
   snapshot?<Box flexDirection="column">
     <Box flexDirection="row" gap={1}><Text color={T.fg} bold>{exactTokens(snapshot.used)} tokens</Text><Spacer/>{snapshot.limit!==null&&<Text color={indicator.warning?T.warn:T.sub}>{indicator.bar} {indicator.label}</Text>}</Box>
     <Text color={T.dim}>{snapshot.source==="tokenizer"?"Tokenizer count · message framing estimated":"Estimated tokens · no exact tokenizer"}{snapshot.limit===null?" · window unknown":""}</Text>
     <Box flexDirection="column" marginTop={1}>
      <Row label="Context window" value={exactTokens(snapshot.limit)}/>
      <Row label="Available input" value={exactTokens(snapshot.available)}/>
      <Row label="Reserved output" value={exactTokens(snapshot.reserved)}/>
      <Text color={T.dim} wrap="wrap">{snapshot.limitSource}</Text>
     </Box>
     {details&&<Box flexDirection="column" marginTop={1}>
      <Text bold color={T.sub}>Input composition</Text>{!busy&&toolScope&&<Text color={T.dim}>Idle estimate · all mode-permitted definitions</Text>}
      <Row label="System instructions" value={exactTokens(details.system)}/>
      <Row label="Conversation" value={exactTokens(details.conversation)}/>
      <Row label="Repository references" value={exactTokens(details.repository)}/>
      <Row label="Tool results & calls" value={exactTokens(details.tools)}/>
      <Row label="Tool definitions" value={exactTokens(details.schemas)}/>
      <Row label="Summary" value={exactTokens(details.summary)}/>
     </Box>}
     {toolScope&&<Box flexDirection="column" marginTop={1}>
      <Text bold color={T.sub}>{busy?"Current tool scope":"Last run tool scope"}</Text>
      <Row label="Native capabilities" value={toolScope.advertised+" / "+toolScope.modeAvailable}/>
      <Row label="Definition tokens (planning)" value={exactTokens(toolScope.schemaTokens)}/>
      {toolScope.discovery&&<Text color={T.dim}>Includes one discovery schema in addition to native capabilities.</Text>}
      <Text color={T.dim} wrap="wrap">{toolScope.advertised<toolScope.modeAvailable?"Focused tools · additional mode-permitted groups available through discovery.":"All mode-permitted tools advertised."} Permissions are unchanged.</Text>
     </Box>}
     <Box flexDirection="column" marginTop={1}>
      <Text bold color={T.sub}>Last reported provider usage</Text>
      {snapshot.reportedInput===undefined&&snapshot.reportedOutput===undefined?<Text color={T.dim}>No measured usage reported yet.</Text>:<>
       <Row label="Input" value={exactTokens(snapshot.reportedInput)}/>
       <Row label="Cached input" value={exactTokens(snapshot.cached)}/>
       {("cacheWrite" in snapshot)&&<Row label="Cache creation" value={exactTokens((snapshot as any).cacheWrite)}/>}
       <Row label="Output" value={exactTokens(snapshot.reportedOutput)}/>
       <Text color={T.dim}>Prior request metrics, not the current window.</Text>
      </>}
     </Box>
     <Box marginTop={1} flexDirection="column">
      <Text bold color={T.sub}>Compaction history</Text>
      {!history.length?<Text color={T.dim}>No compactions yet.</Text>:history.slice(-6).reverse().map((entry,i)=><Box key={i} marginTop={1} flexDirection="column"><Text color={T.fg}>{contextEventTitle(entry)}</Text><Text color={T.dim}>{compactNumber(entry.before)} → {compactNumber(entry.after)} · {Math.round(entry.durationMs)}ms · {entry.archiveId?"original retained":"no archive"}</Text><Text color={T.sub}>{entry.retained} retained · {entry.summarized} summarized · {entry.removed} archived/excluded</Text><Text color={T.dim}>{safeNotice(entry.detail)}</Text></Box>)}
     </Box>
   </Box>:<Text color={T.sub}>No active model context.</Text>}
  </ScrollBox>
  <Box flexDirection={columns>=64?"row":"column"} gap={columns>=64?2:0} paddingY={1}>
   {busy&&<Orbit step={0} started={started} label={activity}/>}
   {!busy&&!managed&&!archive&&<Box><Text color={busy?T.dim:T.fg}>C compact{busy?" (running)":""}</Text></Box>}
   <Box><Text color={T.sub}>Esc close</Text></Box>
   <Text color={T.dim}>↑↓ scroll</Text>
  </Box>
 </Box>;
}
