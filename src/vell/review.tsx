import React from "react";
import {Box,Text,Spacer} from "./ink-adapter.js";
import {useTerminalSize} from "./ink-adapter.js";
import {mix,useEntrance} from "./motion.js";
import {type ReviewRequest,type ReviewRow,reviewSummary} from "./review-model.js";
import {T} from "./theme.js";
const C={get ink(){return T.strong},get muted(){return T.sub},get quiet(){return T.dim},get line(){return T.line},get accent(){return T.link},get minus(){return T.minus},get minusBg(){return T.minusBg},get plus(){return T.plus},get plusBg(){return T.plusBg},get selected(){return T.selected},get warn(){return T.warn}};
function Action({selected,disabled,label,k}:{selected:boolean;disabled?:boolean;label:string;k:string}){
 const {ref,eased}=useEntrance(180,45,selected&&!disabled);
 return <Box ref={ref} backgroundColor={selected&&!disabled?mix(T.panel,C.selected,eased):undefined} paddingX={1} flexShrink={0}>
  <Text color={disabled?C.quiet:selected?C.ink:C.muted} bold={selected&&!disabled}>{selected?"› ":"  "}{k} {label}</Text>
 </Box>;
}
function CodeRow({row}:{row:ReviewRow}){
 const change=row.kind==="remove"||row.kind==="add";
 const color=row.kind==="remove"?C.minus:row.kind==="add"?C.plus:C.muted;
 const bg=row.kind==="remove"?C.minusBg:row.kind==="add"?C.plusBg:undefined;
 const prefix=row.continued?"↳":row.kind==="remove"?"−":row.kind==="add"?"+":" ";
 return <Box backgroundColor={bg} flexDirection="row" paddingX={1} flexShrink={0}>
  <Box width={3} flexShrink={0}><Text color={color} bold={change}>{prefix}</Text></Box>
  {change&&<Box width={5} flexShrink={0}><Text color={C.quiet}>{row.continued?"    ":String(row.line).padStart(3," ")+" "}</Text></Box>}
  <Text color={row.kind==="empty"?C.quiet:color} wrap="wrap">{row.text||" "}</Text>
 </Box>;
}
export function Approval({request,decision,page,pages}:{request:ReviewRequest;decision:number;page:number;pages:ReviewRow[][]}){
 const {columns}=useTerminalSize(),canAllow=page===pages.length-1;
 const {ref,eased}=useEntrance(580,55);
 const isChange=!!request.change,isWrite=request.risk==="write";
 const title=isChange?"Review change":request.risk==="execute"?"Review command":"Review access";
 const base=request.risk==="execute"?C.warn:C.accent;
 const rail=mix(T.line,base,eased);
 const label=request.title||(isChange?(request.change?.kind==="create"?"Create file":request.change?.kind==="fragment"?"Edit file":"Replace file"):"Request");
 return <Box ref={ref} flexDirection="column" flexShrink={0} marginBottom={1} marginX={1} borderStyle="single" borderTop={false} borderRight={false} borderBottom={false} borderColor={rail} paddingLeft={1}>
   <Box flexDirection="row" alignItems="center">
    <Text bold color={rail}>◇ </Text><Text bold>{title}</Text><Spacer/><Text color={C.quiet}>{request.risk.toUpperCase()}{pages.length>1?"  "+(page+1)+"/"+pages.length:""}</Text>
   </Box>
   <Box flexDirection="row">
    <Text color={C.muted}>{label}</Text>{request.change&&<Text color={C.quiet}>  /  </Text>}
    {request.change&&<Text bold wrap="truncate-middle">{request.change.path}</Text>}
    {columns>72&&request.change&&<><Spacer/><Text color={C.quiet}>{reviewSummary(request.change)}</Text></>}
   </Box>
   <Box flexDirection="column" marginTop={1} flexShrink={0}>
    {pages[page]?.map((row,i)=><CodeRow key={i} row={row}/>)}
   </Box>
   <Box marginTop={1} flexDirection={columns>=(request.rememberLabel?90:64)?"row":"column"} gap={columns>=64?2:0} alignItems={columns>=64?"center":"flex-start"}>
     <Action key={"deny-"+(decision===0)} k="1" label={isWrite?"Keep unchanged":"Deny request"} selected={decision===0}/>
     <Action key={"allow-"+(decision===1&&canAllow)} k="2" label={isChange?"Apply change once":"Allow once"} disabled={!canAllow} selected={decision===1&&canAllow}/>
     {request.rememberLabel&&<Action key={"remember-"+(decision===2&&canAllow)} k="3" label={request.rememberLabel} disabled={!canAllow} selected={decision===2&&canAllow}/>}
     {columns>=95&&<><Spacer/><Text color={C.quiet}>{canAllow?"Awaiting your choice":"Read page "+(page+1)+" of "+pages.length}</Text></>}
   </Box>
   <Text color={C.quiet}>{canAllow?"↑↓ select · Enter confirm · Y allow · N deny · Esc cancel":"PgDn / → next · PgUp / ← back · review all pages to allow"}</Text>
 </Box>;
}
