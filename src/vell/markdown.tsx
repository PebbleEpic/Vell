/** Semantic Markdown for the terminal. All content is rendered as text;
 * links/images never navigate or fetch, and HTML never executes. */
import React,{useMemo} from "react";
import {Box,Text} from "ink";
import {marked} from "marked";
import stringWidth from "string-width";
import {safeTerminal} from "@vell/engine/core/limits";
import {fenceLanguage,layoutCode} from "./code-layout.js";
import {highlightFenceRows,selectSyntaxFences} from "./code-syntax.js";
import {T} from "./theme.js";
type MdToken={type:string;raw?:string;text?:string;tokens?:MdToken[];items?:MdToken[];ordered?:boolean;start?:number|string;loose?:boolean;task?:boolean;checked?:boolean;depth?:number;lang?:string;href?:string;header?:MdToken[];rows?:MdToken[][]};
const FenceAdmission=React.createContext<WeakSet<MdToken>|null>(null);
const textOf=(t:MdToken)=>String(t.text??t.raw??"");
const clean=(s:string)=>safeTerminal(s.replace(/\r\n?/gu,"\n"));
const entities:Record<string,string>={amp:"&",lt:"<",gt:">",quot:'"',apos:"'",nbsp:" "};
function plain(s:string):string{
 return clean(s.replace(/&(#x[0-9a-f]{1,6}|#\d{1,7}|amp|lt|gt|quot|apos|nbsp);/giu,(raw,entity:string)=>{
  if(entity.startsWith("#")){const n=entity[1]?.toLowerCase()==="x"?parseInt(entity.slice(2),16):Number(entity.slice(1));return Number.isInteger(n)&&n>=32&&n<=0x10ffff&&!(n>=0xd800&&n<=0xdfff)?String.fromCodePoint(n):raw;}
  return entities[entity.toLowerCase()]??raw;
 })).replace(/\s*\n\s*/gu," ");
}
function linkTarget(raw:string|undefined):string|undefined{
 if(!raw||raw.length>256||clean(raw)!==raw||/[\p{Cc}\p{Cf}]/u.test(raw))return;
 try{
  const url=new URL(raw);
  const sensitive=(k:string)=>/key|token|password|secret|auth|signature|^sig$|^code$/i.test(k);
  const hashParams=new URLSearchParams(url.hash.slice(1).replace(/^.*?\?/u,""));
  if(!["https:","http:"].includes(url.protocol)||url.username||url.password||[...url.searchParams.keys(),...hashParams.keys()].some(sensitive))return;
  return raw;
 }catch{return;}
}
function inline(tokens:MdToken[],depth=0):React.ReactNode{
 if(depth>=24)return tokens.map(t=>plain(textOf(t))).join("");
 return tokens.map((t,i)=>{
  const children=t.tokens?.length?inline(t.tokens,depth+1):plain(textOf(t));
  switch(t.type){
   case "strong":return <Text key={i} bold color={T.strong}>{children}</Text>;
   case "em":return <Text key={i} italic>{children}</Text>;
   case "del":return <Text key={i} strikethrough color={T.sub}>{children}</Text>;
   case "codespan":return <Text key={i} color={T.code} backgroundColor={T.codeBg}>{clean(textOf(t))}</Text>;
   case "link":{
    const destination=linkTarget(t.href),label=plain(textOf(t));
    // Markdown autolinks repeat their destination as link text. Hiding only
    // the destination would still print credentials back into the transcript.
    const rawLabel=/^www\./iu.test(label)?"http://"+label:label;
    const hidden=/^https?:\/\//iu.test(rawLabel)&&!linkTarget(rawLabel);
    return <Text key={i}><Text underline={!hidden} color={hidden?T.sub:T.link}>{hidden?"[link hidden]":children}</Text>{destination&&destination!==label&&<Text color={T.sub}> ({destination})</Text>}</Text>;
   }
   case "image":return <Text key={i} color={T.sub}>[Image: {children||"image"}]</Text>;
   case "br":return "\n";
   case "checkbox":return "";
   default:return children;
  }
 });
}
const visible=(tokens:MdToken[])=>tokens.filter(t=>t.type!=="space"&&t.type!=="checkbox"&&t.type!=="def");
const marker=(t:MdToken,i:number,item:MdToken)=>item.task?(item.checked?"✓":"□"):t.ordered?String((Number(t.start)||1)+i)+".":"•";
function CodeBlock({token,width}:{token:MdToken;width:number}){
 const language=fenceLanguage(token.lang),source=clean(textOf(token));
 const {lineCount,digits,rows}=useMemo(()=>layoutCode(source,language,width-3),[source,language,width]);
 const admitted=React.useContext(FenceAdmission)?.has(token);
 const highlights=useMemo(()=>admitted?highlightFenceRows(language,rows):undefined,[admitted,language,rows]);
 const groups:React.ReactNode[]=[];
 // One layout node per group, not one Yoga node per display row.
 for(let start=0;start<rows.length;start+=32){
  groups.push(<Text key={start} color={T.code}>{rows.slice(start,start+32).map((row,i)=>
   <React.Fragment key={i}>{i>0?"\n":""}{digits>0&&<Text aria-hidden color={T.sub}>{(row.continuation?"":String(row.number)).padStart(digits)}  </Text>}
    <Text color={row.tone==="context"?T.sub:row.tone==="removal"?T.minus:row.tone==="addition"?T.plus:T.code}
     bold={row.tone==="addition"}>{highlights?.get(start+i)?.map((run,j)=>run.tone
      ? <Text key={j} color={T[run.tone]}>{run.text}</Text> : run.text)??(row.text||" ")}</Text></React.Fragment>)}</Text>);
 }
 return <Box flexDirection="column" borderStyle="single" borderLeft borderRight={false} borderTop={false} borderBottom={false} borderColor={T.line} backgroundColor={T.codeBg} paddingX={1}>
  <Box justifyContent="space-between"><Text color={T.accent}>{language?language+" · code":"Code"}</Text>
   {width>=34&&lineCount>1&&<Text color={T.sub}>{lineCount} lines</Text>}</Box>
  {groups}
 </Box>;
}
function Table({token,width}:{token:MdToken;width:number}){
 const header=token.header??[],rows=token.rows??[],n=header.length,w=Math.floor((width-n+1)/Math.max(1,n));
 const cell=(t:MdToken)=>t.tokens?inline(t.tokens):plain(textOf(t));
 if(!n)return null;
 if(w<9||n>8)return <Box flexDirection="column" gap={1}>{rows.length?rows.map((row,i)=><Box key={i} flexDirection="column" borderStyle="single" borderLeft borderRight={false} borderTop={false} borderBottom={false} borderColor={T.line} paddingLeft={1}>{row.map((t,j)=><Text key={j} color={T.fg} wrap="wrap"><Text color={T.sub} bold>{header[j]?cell(header[j]):"Column "+(j+1)}: </Text>{cell(t)}</Text>)}</Box>):<Text bold color={T.strong}>{header.map(cell)}</Text>}</Box>;
 const desired=header.map((t,j)=>{
  let size=Math.max(8,stringWidth(plain(textOf(t)))+1);
  for(const row of rows){if(size>=44)break;if(row[j])size=Math.max(size,stringWidth(plain(textOf(row[j]!)))+1);}
  return Math.min(44,size);
 });
 const widths=desired.map(v=>Math.min(v,w));let spare=width-n+1-widths.reduce((a,b)=>a+b,0);
 while(spare>0){let changed=false;for(let j=0;j<n&&spare>0;j++)if(widths[j]!<desired[j]!){widths[j]++;spare--;changed=true;}if(!changed)break;}
 return <Box flexDirection="column">
  {[header,...rows].map((row,i)=><Box key={i} flexDirection="row" gap={1}>{row.map((t,j)=><Box key={j} width={widths[j]??w} flexShrink={0}><Text color={i===0?T.strong:T.fg} bold={i===0} wrap="wrap">{cell(t)}</Text></Box>)}</Box>)}
 </Box>;
}
function Block({token,width,depth}:{token:MdToken;width:number;depth:number}){
 const t=token;
 if(depth>=12)return <Text color={T.fg} wrap="wrap">{clean(textOf(t))}</Text>;
 switch(t.type){
  case "heading":return <Text bold color={T.strong} wrap="wrap">{inline(t.tokens??[t])}</Text>;
  case "code":return <CodeBlock token={t} width={width}/>;
  case "list":{
   const items=t.items??[],gutter=items.reduce((max,item,i)=>Math.max(max,stringWidth(marker(t,i,item))),1);
   return <Box flexDirection="column" gap={t.loose?1:0}>{items.map((item,i)=><Box key={i} flexDirection="row" gap={1}><Box width={gutter} flexShrink={0}><Text color={T.sub}>{marker(t,i,item)}</Text></Box><Box flexDirection="column" flexGrow={1} flexShrink={1} minWidth={0}><Blocks tokens={item.tokens??[item]} width={Math.max(4,width-gutter-1)} depth={depth+1} compact={!item.loose}/></Box></Box>)}</Box>;
  }
  case "blockquote":return <Box flexDirection="column" borderStyle="single" borderLeft borderRight={false} borderTop={false} borderBottom={false} borderColor={T.line} paddingLeft={1}><Blocks tokens={t.tokens??[]} width={Math.max(4,width-2)} depth={depth+1}/></Box>;
  case "table":return <Table token={t} width={width}/>;
  case "hr":return <Text color={T.line}>{"─".repeat(Math.min(24,width))}</Text>;
  case "html":return <Text color={T.fg} wrap="wrap">{clean(textOf(t))}</Text>;
  default:return <Text wrap="wrap" color={T.fg}>{t.tokens?.length?inline(t.tokens):plain(textOf(t))}</Text>;
 }
}
function Blocks({tokens,width,depth=0,compact=false}:{tokens:MdToken[];width:number;depth?:number;compact?:boolean}){
 return <Box flexDirection="column" gap={compact?0:1} minWidth={0}>{visible(tokens).map((token,i)=><Block key={i} token={token} width={width} depth={depth}/>)}</Box>;
}
export function StreamingMarkdown({children,width=80}:{children:unknown;width?:number}){
 const source=clean(String(children??""));
 const tokens=useMemo(()=>{try{return marked.lexer(source,{gfm:true}) as unknown as MdToken[];}catch{return null;}},[source]);
 const admitted=useMemo(()=>tokens&&process.env.NO_COLOR===undefined&&process.env.FORCE_COLOR!=="0"&&process.env.TERM!=="dumb"?selectSyntaxFences(tokens):null,[tokens]);
 if(!tokens)return <Text color={T.fg} wrap="wrap">{source}</Text>;
 return <FenceAdmission.Provider value={admitted}><Blocks tokens={tokens} width={Math.max(4,width)}/></FenceAdmission.Provider>;
}
