import {sourceLines,type Change,visibleCodeLine} from "./review-model.js";
export type ChangeLine={kind:"same"|"remove"|"add";text:string;left?:number;right?:number};
export type ChangeView={lines:ChangeLine[];additions:number;removals:number;exact:boolean};
type Source=ReturnType<typeof sourceLines>[number];
const key=(l:Source)=>l.text+"\0"+l.eol;
/** A bounded LCS over the changed region, not fake counts from replacement
 * lengths. Large regions remain a complete before/after comparison and are
 * expressly labeled non-minimal. Text and EOLs participate in comparison. */
export function changeView(change:Change):ChangeView{
 const a=sourceLines(change.before??""),b=sourceLines(change.after),out:ChangeLine[]=[];
 const old=(i:number):ChangeLine=>({kind:"remove",left:i+1,text:visibleCodeLine(a[i]!.text,a[i]!.eol)});
 const next=(j:number):ChangeLine=>({kind:"add",right:j+1,text:visibleCodeLine(b[j]!.text,b[j]!.eol)});
 const same=(i:number,j:number):ChangeLine=>({kind:"same",left:i+1,right:j+1,text:visibleCodeLine(a[i]!.text,a[i]!.eol)});
 let prefix=0;while(prefix<a.length&&prefix<b.length&&key(a[prefix]!)===key(b[prefix]!)){out.push(same(prefix,prefix));prefix++;}
 let suffix=0;while(suffix<a.length-prefix&&suffix<b.length-prefix&&key(a[a.length-1-suffix]!)===key(b[b.length-1-suffix]!))suffix++;
 const n=a.length-prefix-suffix,m=b.length-prefix-suffix,exact=n*m<=250_000;
 let i=0,j=0,additions=0,removals=0;
 if(exact&&n&&m){
  const width=m+1,table=new Uint32Array((n+1)*width),ak=a.slice(prefix,prefix+n).map(key),bk=b.slice(prefix,prefix+m).map(key);
  for(let x=n-1;x>=0;x--)for(let y=m-1;y>=0;y--)table[x*width+y]=ak[x]===bk[y]?1+table[(x+1)*width+y+1]!:Math.max(table[(x+1)*width+y]!,table[x*width+y+1]!);
  while(i<n&&j<m){
   if(ak[i]===bk[j]){out.push(same(prefix+i,prefix+j));i++;j++;}
   else if(table[(i+1)*width+j]!>=table[i*width+j+1]!){out.push(old(prefix+i++));removals++;}
   else{out.push(next(prefix+j++));additions++;}
  }
 }
 while(i<n){out.push(old(prefix+i++));removals++;}
 while(j<m){out.push(next(prefix+j++));additions++;}
 for(let k=0;k<suffix;k++)out.push(same(a.length-suffix+k,b.length-suffix+k));
 return {lines:out,additions,removals,exact};
}
export type SidePair={left?:ChangeLine;right?:ChangeLine};
export function sidePairs(lines:readonly ChangeLine[]):SidePair[]{
 const pairs:SidePair[]=[];let removed:ChangeLine[]=[],added:ChangeLine[]=[];
 const flush=()=>{for(let i=0;i<Math.max(removed.length,added.length);i++)pairs.push({left:removed[i],right:added[i]});removed=[];added=[];};
 for(const line of lines){if(line.kind==="same"){flush();pairs.push({left:line,right:line});}else if(line.kind==="remove")removed.push(line);else added.push(line);}
 flush();return pairs;
}
