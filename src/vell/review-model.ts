/** Structured permission preview. Presentation rows never infer boundaries from file contents. */
export type Change = {path:string;kind:"fragment"|"replace"|"create";before:string|null;after:string};
export type ReviewRequest = {title:string;detail:string;risk:"read"|"write"|"execute";change?:Change;rememberLabel?:string};
export type ReviewRow = {kind:"remove"|"add"|"body"|"empty";text:string;continued:boolean;line?:number};
const graphemes=new Intl.Segmenter(undefined,{granularity:"grapheme"});
export function sourceLines(source:string): {text:string;eol:"LF"|"CRLF"|""}[] {
 if(source==="")return [];
 const rows:{text:string;eol:"LF"|"CRLF"|""}[]=[];
 let start=0;
 for(let i=0;i<source.length;i++)if(source[i]==="\n"){
   const cr=i>start&&source[i-1]==="\r";
   rows.push({text:source.slice(start,cr?i-1:i),eol:cr?"CRLF":"LF"});start=i+1;
 }
 if(start<source.length)rows.push({text:source.slice(start),eol:""});
 return rows;
}
/** Visible whitespace for text approval only. No file data is changed. */
export function visibleCodeLine(text:string,eol:"LF"|"CRLF"|""):string {
 const visible=text.replace(/\t/gu,"⇥").replace(/ +$/u,s=>"·".repeat(s.length));
 return (visible||"")+(eol==="CRLF"?"␍⏎":eol==="LF"?"⏎":"");
}
function wrap(value:string,width:number,measure:(s:string)=>number):string[]{
 const result:string[]=[];let row="",cells=0;
 for(const {segment} of graphemes.segment(value)){
  const n=measure(segment);
  if(cells+n>width&&row){result.push(row);row="";cells=0;}
  row+=segment;cells+=n;
 }
 result.push(row);return result;
}
export function reviewRows(request:ReviewRequest,width:number,measure:(s:string)=>number,safe:(s:string)=>string):ReviewRow[]{
 const result:ReviewRow[]=[];
 const append=(kind:ReviewRow["kind"],text:string,line?:number)=>{
   for(const [i,row] of wrap(text,width,measure).entries())result.push({kind,text:row,continued:i>0,...(line!==undefined?{line}:{})});
 };
 if(request.change){
   const {kind,path,before,after}=request.change;
   if(measure(path)>Math.floor(width/2))append("body","Path: "+safe(path));
   if(before===null&&kind==="create")append("empty","New file · no existing contents");
   else if(before==="")append("empty","Previous text is empty");
   else for(const [i,row] of sourceLines(before??"").entries())append("remove",safe(visibleCodeLine(row.text,row.eol)),i+1);
   if(after==="")append("empty","Replacement text is empty");
   else for(const [i,row] of sourceLines(after).entries())append("add",safe(visibleCodeLine(row.text,row.eol)),i+1);
 }else for(const source of safe(request.detail).split("\n"))append("body",source);
 return result.length?result:[{kind:"empty",text:"No additional detail",continued:false}];
}
export function paginate(rows:ReviewRow[],pageHeight:number):ReviewRow[][]{
 const height=Math.max(1,Math.floor(pageHeight));const out:ReviewRow[][]=[];
 for(let i=0;i<rows.length;i+=height)out.push(rows.slice(i,i+height));
 return out.length?out:[[{kind:"empty",text:"No additional detail",continued:false}]];
}
export function reviewSummary(change:Change):string{
 const a=change.before===null?0:sourceLines(change.before).length,b=sourceLines(change.after).length;
 return change.kind==="fragment"?"Exact fragment · "+a+" → "+b+(b===1?" line":" lines"):change.kind==="create"?"New file · "+b+" lines":"Full file · "+a+" → "+b+" lines";
}
