/** Observed, non-content progress for live turns. Never synthesizes thoughts,
 * text, tokens or completion estimates. */
import React from "react";
import {Box,Text,Spacer,useTerminalSize,useAnimationFrame} from "./ink-adapter.js";
import {Orbit} from "./motion.js";
import {T} from "./theme.js";
import {displayLabel} from "./source-bridge.js";
import {safeTerminal} from "@vell/engine/core/limits";
export type LiveTurn={started:number;lastEvent:number;label:string;stages:string[];chunks:number;characters:number;tools:number};
export function startLiveTurn(label:string,now=Date.now()):LiveTurn{return {started:now,lastEvent:now,label,stages:[],chunks:0,characters:0,tools:0};}
export function observeLiveTurn(turn:LiveTurn,label:string,observation:{text?:string;newTool?:boolean}={},now=Date.now()):LiveTurn{
 const safe=safeTerminal(label).replace(/\s+/gu," ").slice(0,120)||turn.label;
 const stages=safe!==turn.label?[...turn.stages,turn.label].slice(-3):turn.stages;
 const chars=observation.text?.length??0;
 return {...turn,label:safe,stages,lastEvent:Math.max(turn.started,now),chunks:turn.chunks+(chars>0?1:0),characters:turn.characters+chars,tools:turn.tools+(observation.newTool?1:0)};
}
export function LiveProgress({turn,pinned,step,width}:{turn:LiveTurn;pinned:boolean;step:number;width?:number}){
 const terminal=useTerminalSize(),columns=width??terminal.columns,rows=terminal.rows,[,now]=useAnimationFrame(1000);
 const age=Math.max(0,Math.floor((now-turn.lastEvent)/1000)),last=age>0?age+"s since last update":"Update received";
 const response=turn.chunks?turn.chunks+" public text chunk"+(turn.chunks===1?"":"s")+" received":"No public reply text yet";
 const counts=turn.tools?" · "+turn.tools+" tool"+(turn.tools===1?"":"s")+" reported":"";
 return <Box flexDirection="column" marginBottom={1} paddingX={1} flexShrink={0}>
   <Box><Orbit started={turn.started} step={step} label={turn.label}/><Spacer/><Text dimColor>Ctrl+C cancel</Text></Box>
   <Box flexDirection="row" gap={1}><Box flexGrow={1} flexShrink={1} minWidth={0}><Text color={T.dim} wrap="truncate-end">{response}{counts}</Text></Box>{columns>=66&&<Text color={T.dim}>{last}</Text>}</Box>
   {(!pinned||columns>=85&&rows>=28&&turn.stages.length>0)&&<Box flexDirection="row" gap={1}><Box flexGrow={1} flexShrink={1} minWidth={0}><Text color={T.sub} wrap="truncate-end">{pinned?displayLabel(turn.stages.slice(-2).join(" › "),Math.max(12,columns-9)):"Scrollback paused · Ctrl+E follow live"}</Text></Box></Box>}
 </Box>;
}
/** Keep the newest bounded display with an explicit truncation marker. Full
 * provider/session history is kept separately by the engine. */
export function appendPublicText(previous:string,delta:string,limit=65536):string{
 const mark="[Earlier response display shortened]\n";
 let combined=previous+delta;
 if(combined.length<=limit)return combined;
 combined=combined.slice(-(limit-mark.length)).replace(/^[\udc00-\udfff]/u,"");
 return mark+combined;
}
