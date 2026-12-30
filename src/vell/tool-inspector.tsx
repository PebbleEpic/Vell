import React,{useMemo} from "react";
import {Box,Text,Spacer} from "./ink-adapter.js";
import {ScrollBox} from "./ink-adapter.js";
import {useTerminalSize} from "./ink-adapter.js";
import {stringWidth} from "./ink-adapter.js";
import {safeTerminal} from "@vell/engine/core/limits";
import {toolLabel,toolTarget,elapsedLabel} from "@vell/engine/ui/tool-presentation";
import {changeView,sidePairs,type ChangeLine} from "./change-view.js";
import {T,type Line} from "./presentation.js";

function showJson(value:string){
 try{return JSON.stringify(JSON.parse(value),null,2);}catch{return value;}
}
export function ToolInspector({line,scrollRef,sideBySide=false}:{line?:Line;scrollRef:any;sideBySide?:boolean}){
 const {columns}=useTerminalSize();
 const title=line?.kind==="context"?"Context compaction":line?.kind==="job"?line.title??"Agent activity":toolLabel(line?.name??line?.title??"Tool");
 const phase=line?.phase??"historical",failed=["denied","cancelled","error","failed","blocked"].includes(phase);
 const target=line?.externalTarget??line?.change?.path??toolTarget(line?.name??"",line?.args);
 const view=useMemo(()=>line?.change?changeView(line.change):null,[line?.change]);const rows=view?.lines??[];const sides=useMemo(()=>view?sidePairs(view.lines):[],[view]);
 const label=phase==="done"?"Completed":phase==="historical"?"Saved result":phase;
 return <Box flexGrow={1} flexShrink={1} minHeight={0} paddingX={1} flexDirection="column">
  <Box gap={1} marginBottom={1}><Text bold color={T.strong}>{title}</Text><Spacer/><Text color={failed?T.bad:T.sub}>{label}{line?.durationMs!==undefined?" · "+elapsedLabel(line.durationMs):""}</Text></Box>
  <ScrollBox ref={scrollRef} flexGrow={1} flexShrink={1} flexBasis={0} minHeight={1} flexDirection="column">
   {target&&<Text color={T.fg} wrap="wrap">{safeTerminal(target)}</Text>}
   {line?.change&&<>
    <Box marginY={1} gap={1}><Text color={T.sub}>{phase==="done"?"Applied change":phase==="denied"?"Rejected proposal":"Proposed change"}</Text><Text color={T.dim}>{line.change.kind==="fragment"?"· exact fragment; relative line numbers":"· reviewed file contents"}</Text></Box>
    {view&&!view.exact&&<Text color={T.dim}>Large region · full before/after comparison, not a minimal diff.</Text>}
    {sideBySide&&columns>=90?<Box flexDirection="column"><Box><Box width="50%"><Text color={T.dim}>Before</Text></Box><Text color={T.dim}>After</Text></Box>{sides.map((r,i)=><Box key={i} flexDirection="row" flexShrink={0}><SideCell line={r.left} side="left"/><SideCell line={r.right} side="right"/></Box>)}</Box>:
     rows.map((r,i)=><Box key={i} backgroundColor={r.kind==="remove"?"#33272a":r.kind==="add"?"#263129":undefined} paddingX={1} flexShrink={0}>
       <Box width={12} flexShrink={0}><Text color={r.kind==="remove"?T.minus:r.kind==="add"?T.plus:T.dim}>{String(r.left??"").padStart(4)} {String(r.right??"").padStart(4)} {r.kind==="remove"?"−":r.kind==="add"?"+":" "}</Text></Box>
       <Box flexShrink={1} minWidth={0}><Text color={r.kind==="remove"?T.minus:r.kind==="add"?T.plus:T.fg} wrap="wrap">{safeTerminal(r.text)||" "}</Text></Box>
     </Box>)}
   </>}
   {!!line?.proposal&&!line.change&&<Box flexDirection="column" marginTop={1}><Text bold color={T.sub}>Reviewed proposal</Text><Text color={T.fg} wrap="wrap">{safeTerminal(line.proposal)}</Text></Box>}
   {!!line?.args&&!line.change&&<Box flexDirection="column" marginTop={1}><Text bold color={T.sub}>Arguments</Text><Text color={T.fg} wrap="wrap">{safeTerminal(showJson(line.args))}</Text></Box>}
   {!!line?.details&&<Box flexDirection="column" marginTop={1}><Text bold color={T.sub}>{line.kind==="context"?"Retention details":line.externalMetadata?"Agent-reported metadata":"Result"}</Text><Text color={T.fg} wrap="wrap">{safeTerminal(line.kind==="context"||line.externalMetadata?line.details:showJson(line.details))}</Text></Box>}
   {!line?.args&&!line?.details&&!line?.change&&<Text color={T.dim}>No additional details received.</Text>}
  </ScrollBox>
  <Box paddingY={1} flexDirection={columns>=65?"row":"column"} gap={1}><Box><Text color={T.sub}>Esc back</Text></Box><Text color={T.dim}>↑↓ scroll · PgUp/PgDn page</Text>{line?.change&&columns>=90&&<Box><Text color={T.sub}>V {sideBySide?"unified":"split"}</Text></Box>}</Box>
 </Box>;
}

function SideCell({line,side}:{line?:ChangeLine;side:"left"|"right"}){
 const removed=line?.kind==="remove",added=line?.kind==="add";
 return <Box width="50%" minWidth={0} backgroundColor={removed?"#33272a":added?"#263129":undefined} paddingX={1} flexDirection="row"><Box width={6} flexShrink={0}><Text color={T.dim}>{String((side==="left"?line?.left:line?.right)??"").padStart(4)} </Text></Box><Box minWidth={0} flexShrink={1}><Text color={removed?T.minus:added?T.plus:T.fg} wrap="wrap">{safeTerminal(line?.text??"")||" "}</Text></Box></Box>;
}
