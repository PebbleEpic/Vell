import React,{useRef,useState,useEffect} from "react";
import {Box,Text,useAnimationFrame} from "./ink-adapter.js";
import {T} from "./theme.js";
/** Terminal motion is optional and never drives application or consent logic. */
export function reducedMotion(){return /^(1|true|on|yes)$/i.test(process.env.VELL_REDUCED_MOTION??"")||process.env.TERM==="dumb"||process.env.NO_COLOR!==undefined;}
export const PALETTE={get silver(){return T.logoDark},get white(){return T.logoLight},get shadow(){return T.line},get ink(){return T.dim},get accent(){return T.accent}};
export function mix(a:string,b:string,t:number){
 const p=Math.max(0,Math.min(1,t)),aa=a.slice(1),bb=b.slice(1);
 return "#"+[0,2,4].map(i=>Math.round(parseInt(aa.slice(i,i+2),16)*(1-p)+parseInt(bb.slice(i,i+2),16)*p).toString(16).padStart(2,"0")).join("");
}
const ease=(x:number)=>1-Math.pow(1-x,3);
/** Finite reveal. Unsubscribes after duration, so the idle screen does not tick. */
export function useEntrance(duration=640,interval=60,enabled=true){
 const reduced=reducedMotion()||!enabled;const [done,setDone]=useState(reduced);
 const [ref,t]=useAnimationFrame(done||reduced?null:interval);
 const origin=useRef(t);const p=done||reduced?1:Math.max(0,Math.min(1,(t-origin.current)/duration));
 useEffect(()=>{if(p>=1&&!done)setDone(true);},[p,done]);
 return {ref,progress:p,eased:ease(p)};
}
/** Original two-tone faceted V: 13×8 raster of half blocks, terminal rendering of the folded V motif. */
export const MARK=[
 "AAA.......BBB",
 " AAA.....BBB ",
 "  AAA...BBB  ",
 "   AAA.BBB   ",
 "    AABBB    ",
 "     BBB     ",
 "      B      ",
 "             ",
].map(s=>s.padEnd(13," ").replace(/\./g," "));
export function BrandMark(){
 const {ref,progress}=useEntrance(820,65);
 const shade=(part:string,row:number)=>{
   const base=part==="A"?PALETTE.silver:PALETTE.white;
   const sweep=Math.max(0,Math.min(1,(progress*1.4-row/10)*2.3));
   return progress>=1?base:mix(PALETTE.shadow,base,sweep);
 };
 const rows=[];
 for(let y=0;y<MARK.length;y+=2){
  const cells=[];
  for(let x=0;x<13;x++){
   const a=MARK[y]![x]!,b=MARK[y+1]![x]!,top=a===" "?undefined:shade(a,y),bottom=b===" "?undefined:shade(b,y+1);
   cells.push(!top&&!bottom?<Text key={x}> </Text>:top&&bottom?<Text key={x} color={top} backgroundColor={bottom}>▀</Text>:top?<Text key={x} color={top}>▀</Text>:<Text key={x} color={bottom}>▄</Text>);
  }
  rows.push(<Box key={y} flexDirection="row" flexShrink={0}>{cells}</Box>);
 }
 return <Box ref={ref} width={15} flexShrink={0} flexDirection="column" alignItems="center" justifyContent="center">{rows}</Box>;
}
export function Orbit({step,started,label="Waiting for model"}:{step:number;started:number;label?:string}){
 const reduce=reducedMotion();const [ref,t]=useAnimationFrame(reduce?null:90);
 const frames=["⠋","⠙","⠹","⠸","⠼","⠴","⠦","⠧","⠇","⠏"];
 const seconds=Math.max(0,Math.floor((Date.now()-started)/1000));
 return <Box ref={ref} gap={1} flexShrink={1} minWidth={0}><Text color={T.accent}>{reduce?"·":frames[Math.floor(t/90)%frames.length]}</Text><Box flexShrink={1} minWidth={0}><Text color={T.link} wrap="truncate-end">{label}</Text></Box>{!reduce&&<Text color={T.dim}>{seconds}s elapsed</Text>}</Box>;
}
