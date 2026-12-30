/** Semantic Markdown for the terminal. All content is rendered as text;
 * links/images never navigate or fetch, and HTML never executes. */
import React,{useMemo} from "react";
import {Box,Text} from "ink";
import {marked} from "marked";
import stringWidth from "string-width";
import {safeTerminal} from "@vell/engine/core/limits";

const C={body:"#D0D1D5",strong:"#F1F1F3",muted:"#85888E",code:"#E1E2E6",rule:"#414347",panel:"#202124"};
type MdToken={type:string;raw?:string;text?:string;tokens?:MdToken[];items?:MdToken[];ordered?:boolean;start?:number|string;loose?:boolean;task?:boolean;checked?:boolean;depth?:number;lang?:string;href?:string;header?:MdToken[];rows?:MdToken[][]};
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
  if(!["https:","http:"].includes(url.protocol)||url.username||url.password||[...url.searchParams.keys()].some(k=>/key|token|password|secret|auth|signature/i.test(k)))return;
  return raw;
 }catch{return;}
}
function inline(tokens:MdToken[],depth=0):React.ReactNode{
 if(depth>=24)return tokens.map(t=>plain(textOf(t))).join("");
 return tokens.map((t,i)=>{
  const children=t.tokens?.length?inline(t.tokens,depth+1):plain(textOf(t));
  switch(t.type){
   case "strong":return <Text key={i} bold color={C.strong}>{children}</Text>;
   case "em":return <Text key={i} italic>{children}</Text>;
   case "del":return <Text key={i} strikethrough color={C.muted}>{children}</Text>;
   case "codespan":return <Text key={i} color={C.code} backgroundColor={C.panel}>{clean(textOf(t))}</Text>;
   case "link":{const destination=linkTarget(t.href);return <Text key={i}><Text underline color={C.strong}>{children}</Text>{destination&&destination!==textOf(t)&&<Text color={C.muted}> ({destination})</Text>}</Text>;}
   case "image":return <Text key={i} color={C.muted}>[Image: {children||"image"}]</Text>;
   case "br":return "\n";
   case "checkbox":return "";
   default:return children;
  }
 });
}
const visible=(tokens:MdToken[])=>tokens.filter(t=>t.type!=="space"&&t.type!=="checkbox"&&t.type!=="def");
const marker=(t:MdToken,i:number,item:MdToken)=>item.task?(item.checked?"✓":"□"):t.ordered?String((Number(t.start)||1)+i)+".":"•";
function codeLines(text:string,width:number):string[]{
 width=Math.max(4,width);const result:string[]=[];
 const graphemes=new Intl.Segmenter(undefined,{granularity:"grapheme"});
 for(const line of clean(text).split("\n")){
  let row="",cells=0;
  for(const {segment} of graphemes.segment(line)){
   const glyph=segment==="\t"?" ".repeat(4-cells%4):segment,n=stringWidth(glyph);
   if(cells+n>width&&row){result.push(row);row="";cells=0;}
   row+=glyph;cells+=n;
  }
  result.push(row||" ");
 }
 return result;
}
function Table({token,width}:{token:MdToken;width:number}){
 const header=token.header??[],rows=token.rows??[],n=header.length,w=Math.floor((width-n+1)/Math.max(1,n));
 const cell=(t:MdToken)=>t.tokens?inline(t.tokens):plain(textOf(t));
 if(!n)return null;
 if(w<9||n>8)return <Box flexDirection="column" gap={1}>{rows.length?rows.map((row,i)=><Box key={i} flexDirection="column" borderStyle="single" borderLeft borderRight={false} borderTop={false} borderBottom={false} borderColor={C.rule} paddingLeft={1}>{row.map((t,j)=><Text key={j} color={C.body} wrap="wrap"><Text color={C.muted} bold>{header[j]?cell(header[j]):"Column "+(j+1)}: </Text>{cell(t)}</Text>)}</Box>):<Text bold color={C.strong}>{header.map(cell)}</Text>}</Box>;
 const desired=header.map((t,j)=>Math.min(44,Math.max(8,...[t,...rows.map(r=>r[j]).filter(Boolean)].map(c=>stringWidth(plain(textOf(c)))+1))));
 const widths=desired.map(v=>Math.min(v,w));let spare=width-n+1-widths.reduce((a,b)=>a+b,0);
 while(spare>0){let changed=false;for(let j=0;j<n&&spare>0;j++)if(widths[j]!<desired[j]!){widths[j]++;spare--;changed=true;}if(!changed)break;}
 return <Box flexDirection="column">
  {[header,...rows].map((row,i)=><Box key={i} flexDirection="row" gap={1}>{row.map((t,j)=><Box key={j} width={widths[j]??w} flexShrink={0}><Text color={i===0?C.strong:C.body} bold={i===0} wrap="wrap">{cell(t)}</Text></Box>)}</Box>)}
 </Box>;
}
function Block({token,width,depth}:{token:MdToken;width:number;depth:number}){
 const t=token;
 if(depth>=12)return <Text color={C.body} wrap="wrap">{clean(textOf(t))}</Text>;
 switch(t.type){
  case "heading":return <Text bold color={C.strong} wrap="wrap">{inline(t.tokens??[t])}</Text>;
  case "code":{
   const lang=clean(String(t.lang??"").trim().split(/\s/u)[0]??"").slice(0,32)||"code";
   return <Box flexDirection="column" borderStyle="single" borderLeft borderRight={false} borderTop={false} borderBottom={false} borderColor={C.rule} paddingLeft={1}>
    <Text color={C.muted}>{lang} · code</Text>
    {codeLines(textOf(t),width-2).map((line,i)=><Text key={i} color={C.code} wrap="wrap">{line}</Text>)}
   </Box>;
  }
  case "list":{
   const items=t.items??[],gutter=Math.max(1,...items.map((item,i)=>stringWidth(marker(t,i,item))));
   return <Box flexDirection="column" gap={t.loose?1:0}>{items.map((item,i)=><Box key={i} flexDirection="row" gap={1}><Box width={gutter} flexShrink={0}><Text color={C.muted}>{marker(t,i,item)}</Text></Box><Box flexDirection="column" flexGrow={1} flexShrink={1} minWidth={0}><Blocks tokens={item.tokens??[item]} width={Math.max(4,width-gutter-1)} depth={depth+1} compact={!item.loose}/></Box></Box>)}</Box>;
  }
  case "blockquote":return <Box flexDirection="column" borderStyle="single" borderLeft borderRight={false} borderTop={false} borderBottom={false} borderColor={C.rule} paddingLeft={1}><Blocks tokens={t.tokens??[]} width={Math.max(4,width-2)} depth={depth+1}/></Box>;
  case "table":return <Table token={t} width={width}/>;
  case "hr":return <Text color={C.rule}>{"─".repeat(Math.min(24,width))}</Text>;
  case "html":return <Text color={C.body} wrap="wrap">{clean(textOf(t))}</Text>;
  default:return <Text wrap="wrap" color={C.body}>{t.tokens?.length?inline(t.tokens):plain(textOf(t))}</Text>;
 }
}
function Blocks({tokens,width,depth=0,compact=false}:{tokens:MdToken[];width:number;depth?:number;compact?:boolean}){
 return <Box flexDirection="column" gap={compact?0:1} minWidth={0}>{visible(tokens).map((token,i)=><Block key={i} token={token} width={width} depth={depth}/>)}</Box>;
}
export function StreamingMarkdown({children,width=80}:{children:unknown;width?:number}){
 const source=clean(String(children??""));
 const tokens=useMemo(()=>{try{return marked.lexer(source,{gfm:true}) as unknown as MdToken[];}catch{return null;}},[source]);
 if(!tokens)return <Text color={C.body} wrap="wrap">{source}</Text>;
 return <Blocks tokens={tokens} width={Math.max(4,width)}/>;
}
