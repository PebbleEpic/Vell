/** Vell-owned UI façade over the pinned, public MIT Ink distribution. */
import React,{useEffect,useLayoutEffect,useImperativeHandle,useMemo,useRef,useState} from "react";
import {Box as InkBox,Text as InkText,measureElement,useStdout,useStdin,render} from "ink";
import stringWidth from "string-width";
import {marked} from "marked";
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
export function Text({dim,dimColor,...props}:any){return <InkText {...props} dimColor={dimColor??dim}/>;}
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
 useLayoutEffect(()=>{if(!process.stdout.isTTY||process.env.TERM==="dumb")return;process.stdout.write("\x1b[?1049h\x1b[H\x1b[?2004h");return()=>{process.stdout.write("\x1b[?2004l\x1b[?1049l");};},[]);
 return <>{children}</>;
}
export function ListItem({children,isFocused,description}:any){return <Box flexDirection="column"><Box gap={1}><Text bold={isFocused} color={isFocused?"#F1F1F3":"#BFC1C7"}>{isFocused?"›":" "}</Text><Text color={isFocused?"#F1F1F3":"#BFC1C7"} bold={isFocused}>{children}</Text></Box>{description&&<Box paddingLeft={2}><Text color="#858588">{description}</Text></Box>}</Box>;}
export function SearchBox({query,placeholder="Search"}:any){return <Box gap={1}><Text color="#858588">⌕</Text><Text color={query?"#F1F1F3":"#858588"}>{query||placeholder}</Text><Text inverse> </Text></Box>;}
export function Divider({width=40}:any){return <Text color="#54575c">{"─".repeat(Math.max(0,Math.min(300,width)))}</Text>;}
export function Ansi({children,dimColor}:any){return <Text color="#BFC1C7" dimColor={dimColor}>{children}</Text>;}
// Plain inline text with semantic styling. No raw HTML or terminal escapes.
function inline(tokens:any[]):React.ReactNode{return tokens.map((t,i)=>{
 if(t.type==="strong")return <Text key={i} bold>{inline(t.tokens??[])}</Text>;
 if(t.type==="em")return <Text key={i} italic>{inline(t.tokens??[])}</Text>;
 if(t.type==="codespan")return <Text key={i} color="#F1F1F3">{t.text}</Text>;
 if(t.type==="link")return <Text key={i} underline>{inline(t.tokens??[])}</Text>;
 if(t.type==="br")return "\n";
 return String(t.text??t.raw??"");
 });}
export function StreamingMarkdown({children}:any){
 const source=String(children??"").replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/gu,"");
 const tokens=useMemo(()=>{try{return marked.lexer(source);}catch{return null;}},[source]);if(!tokens)return <Text color="#BFC1C7">{source}</Text>;
 return <Box flexDirection="column">{tokens.map((t,i)=>{
 if(t.type==="space")return <Text key={i}> </Text>;
 if(t.type==="heading")return <Text key={i} bold color="#F1F1F3">{inline(t.tokens??[])}</Text>;
 if(t.type==="code")return <Box key={i} flexDirection="column" paddingLeft={1}><Text dimColor>{t.lang||"code"}</Text><Text color="#D5D7DC">{t.text}</Text></Box>;
 if(t.type==="list")return <Box key={i} flexDirection="column">{t.items.map((item:any,j:number)=><Box key={j} gap={1}><Text color="#858588">{t.ordered?String((Number(t.start)||1)+j)+".":"•"}</Text><Box flexShrink={1}><Text color="#BFC1C7">{item.text}</Text></Box></Box>)}</Box>;
 if(t.type==="table")return <Box key={i} flexDirection="column">{[t.header,...t.rows].map((row:any[],j:number)=><Text key={j} bold={j===0} color="#BFC1C7">{row.map(cell=>cell.text).join(" │ ")}</Text>)}</Box>;
 return <Text key={i} color="#BFC1C7">{t.tokens?inline(t.tokens):String(t.text??t.raw??"")}</Text>;
 })}</Box>;
}
export type ScrollHandle={scrollBy(n:number):void;scrollTo(n:number):void;scrollToBottom():void};
/** The viewport is fixed in layout; measure the complete child then clip its
 * translated position. No copying/removing transcript messages to fake scrolling. */
export const ScrollBox=React.forwardRef<ScrollHandle,any>(function ScrollBox({children,stickyScroll=false,...props},forwarded){
 const outer=useRef<any>(null),inner=useRef<any>(null),[geometry,setGeometry]=useState({height:0,content:0}),[offset,setOffset]=useState(0),following=useRef(stickyScroll);
 const max=Math.max(0,geometry.content-geometry.height);
 const offsetShown=following.current?max:Math.min(offset,max);
 useImperativeHandle(forwarded,()=>({scrollBy(n){following.current=false;setOffset(Math.max(0,Math.min(max,offsetShown+n)));},scrollTo(n){following.current=false;setOffset(Math.max(0,Math.min(max,n)));},scrollToBottom(){following.current=true;setOffset(max);}}),[max,offsetShown]);
 useLayoutEffect(()=>{const measure=()=>{if(!outer.current||!inner.current)return;const height=measureElement(outer.current).height,content=measureElement(inner.current).height;setGeometry(old=>old.height===height&&old.content===content?old:{height,content});};measure();const handle=setTimeout(measure,0);return()=>clearTimeout(handle);});
 return <Box ref={outer} {...props} overflow="hidden"><Box ref={inner} flexDirection="column" flexShrink={0} width="100%" marginTop={-offsetShown}>{children}</Box></Box>;
});
