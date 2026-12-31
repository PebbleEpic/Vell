/** Vell-owned UI façade over the pinned, public MIT Ink distribution. */
import React,{useEffect,useLayoutEffect,useImperativeHandle,useMemo,useRef,useState} from "react";
import type {DOMElement} from "ink";
import {mouseEnabled} from "./ui-model.js";
import {T} from "./theme.js";
import {Box as InkBox,Text as InkText,measureElement,useStdout,useStdin,render} from "ink";
import stringWidth from "string-width";
export {render,measureElement,useApp,useStdin,Spacer,Newline} from "ink";
import {TerminalInputDecoder,type TerminalKey} from "./terminal-input.js";
/** Use Ink’s public raw-mode API but retain the original bytes. The data
 * stream also receives chunks consumed through Ink’s readable listener. */
export function useInput(handler:(input:string,key:TerminalKey)=>void){
 const {stdin,setRawMode,isRawModeSupported}=useStdin(),latest=useRef(handler);latest.current=handler;
 useEffect(()=>{if(!isRawModeSupported)return;const decoder=new TerminalInputDecoder();let timer:ReturnType<typeof setTimeout>|undefined;
  const emit=(chunk:string,flush=false)=>{for(const event of decoder.feed(chunk,flush))latest.current(event.input,event.key);};
  const data=(chunk:string|Buffer)=>{if(timer)clearTimeout(timer);emit(typeof chunk==="string"?chunk:chunk.toString("utf8"));if(decoder.incomplete)timer=setTimeout(()=>emit("",true),45);};
  stdin.on("data",data);setRawMode(true);return()=>{if(timer)clearTimeout(timer);stdin.off("data",data);setRawMode(false);};
 },[stdin,setRawMode,isRawModeSupported]);
}
export {stringWidth};
export const Box=React.forwardRef<any,any>(function Box(props,ref){return <InkBox {...props} ref={ref}/>});
export function Text({dim,dimColor,...props}:any){return <InkText color={T.fg} {...props} dimColor={dimColor??dim}/>;}
export function useTerminalSize(){
 const {stdout}=useStdout(),read=()=>({columns:stdout.columns||80,rows:stdout.rows||24});
 const [size,setSize]=useState(read);useEffect(()=>{const update=()=>setSize(read());stdout.on("resize",update);update();return()=>{stdout.off("resize",update);};},[stdout]);return size;
}
export function useAnimationFrame(interval:number|null){
 const ref=useRef<any>(null),[time,setTime]=useState(Date.now);
 useEffect(()=>{if(interval===null)return;const tick=setInterval(()=>setTime(Date.now()),Math.max(30,interval));return()=>clearInterval(tick);},[interval]);
 return [ref,time] as const;
}
export function AlternateScreen({children}:any){
 useLayoutEffect(()=>{if(!process.stdout.isTTY||process.env.TERM==="dumb")return;const mouse=mouseEnabled();process.stdout.write("\x1b[?1049h\x1b[H\x1b[?2004h"+(mouse?"\x1b[?1000h\x1b[?1006h":""));return()=>{process.stdout.write((mouse?"\x1b[?1006l\x1b[?1000l":"")+"\x1b[?2004l\x1b[?1049l");};},[]);
 return <>{children}</>;
}
export function ListItem({children,isFocused,description}:any){return <Box flexDirection="column"><Box gap={1}><Text bold={isFocused} color={isFocused?T.accent:T.fg}>{isFocused?"›":" "}</Text><Text color={isFocused?T.accent:T.fg} bold={isFocused}>{children}</Text></Box>{description&&<Box paddingLeft={2}><Text color={T.dim}>{description}</Text></Box>}</Box>;}
export function SearchBox({query,placeholder="Search"}:any){return <Box gap={1}><Text color={T.dim}>⌕</Text><Text color={query?T.strong:T.dim}>{query||placeholder}</Text><Text inverse> </Text></Box>;}
export function Divider({width=40}:any){return <Text color={T.line}>{"─".repeat(Math.max(0,Math.min(300,width)))}</Text>;}
export function Ansi({children,dimColor}:any){return <Text color={T.fg} dimColor={dimColor}>{children}</Text>;}
export {StreamingMarkdown} from "./markdown.js";
export type TerminalRect={left:number;top:number;right:number;bottom:number};
/** Ink exposes DOMElement on Box refs. Its computed Yoga coordinates use
 * terminal cells; sum only the attached ancestor chain. Never guess based on
 * transcript length or text wrapping. */
export function terminalRect(node:DOMElement|null|undefined):TerminalRect|null{
 if(!node?.yogaNode)return null;
 try{
  const width=node.yogaNode.getComputedWidth(),height=node.yogaNode.getComputedHeight();
  let left=0,top=0,n:DOMElement|undefined=node,depth=0;
  while(n&&depth++<128){
   if(!n.yogaNode)return null;
   left+=n.yogaNode.getComputedLeft();top+=n.yogaNode.getComputedTop();
   if(n.nodeName==="ink-root"){if(n.parentNode)return null;return width>0&&height>0&&[left,top,width,height].every(Number.isFinite)?{left,top,right:left+width,bottom:top+height}:null;}
   n=n.parentNode;
  }
 }catch{/* An unmounted ref or unknown layout is not clickable. */}
 return null;
}
export function containsCell(rect:TerminalRect|null,x:number,y:number):boolean{return !!rect&&x>=rect.left&&x<rect.right&&y>=rect.top&&y<rect.bottom;}
export type ScrollHandle={scrollBy(n:number):void;scrollTo(n:number):void;scrollToBottom():void;contains(x:number,y:number):boolean};
/** The viewport is fixed in layout; measure the complete child then clip its
 * translated position. No copying/removing transcript messages to fake scrolling. */
export const ScrollBox=React.forwardRef<ScrollHandle,any>(function ScrollBox({children,stickyScroll=false,...props},forwarded){
 const outer=useRef<any>(null),inner=useRef<any>(null),[geometry,setGeometry]=useState({height:0,content:0}),[offset,setOffset]=useState(0),following=useRef(stickyScroll);
 const max=Math.max(0,geometry.content-geometry.height);
 const offsetShown=following.current?max:Math.min(offset,max);
 useImperativeHandle(forwarded,()=>({scrollBy(n){following.current=false;setOffset(Math.max(0,Math.min(max,offsetShown+n)));},scrollTo(n){following.current=false;setOffset(Math.max(0,Math.min(max,n)));},scrollToBottom(){following.current=true;setOffset(max);},contains(x,y){return containsCell(terminalRect(outer.current),x,y);}}),[max,offsetShown]);
 useLayoutEffect(()=>{const measure=()=>{if(!outer.current||!inner.current)return;const height=measureElement(outer.current).height,content=measureElement(inner.current).height;setGeometry(old=>old.height===height&&old.content===content?old:{height,content});};measure();const handle=setTimeout(measure,0);return()=>clearTimeout(handle);});
 return <Box ref={outer} {...props} overflow="hidden"><Box ref={inner} flexDirection="column" flexShrink={0} width="100%" marginTop={-offsetShown}>{children}</Box></Box>;
});
