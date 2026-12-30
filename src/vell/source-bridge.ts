/** Vell-owned bounded input and filename helpers. No archive imports. */
import stringWidth from "string-width";
const segmenter=new Intl.Segmenter(undefined,{granularity:"grapheme"});
function truncateToWidth(input:string,width:number):string {
 if(stringWidth(input)<=width)return input;
 if(width<=1)return width===1?"…":"";
 let result="",used=0;
 for(const {segment} of segmenter.segment(input)){const w=stringWidth(segment);if(used+w>width-1)break;result+=segment;used+=w;}
 return result+"…";
}
function truncatePathMiddle(input:string,width:number):string {
 if(stringWidth(input)<=width)return input;
 const suffix=input.match(/[\\/][^\\/]*$/u)?.[0]??input;
 const takeTail=(text:string,n:number)=>{let out="",used=0;for(const {segment} of Array.from(segmenter.segment(text)).reverse()){const w=stringWidth(segment);if(used+w>n)break;out=segment+out;used+=w;}return out;};
 if(stringWidth(suffix)>=width-1)return "…"+takeTail(suffix,width-1);
 const prefix=truncateToWidth(input,width-stringWidth(suffix));
 return prefix+suffix;
}
const firstLineOf=(text:string)=>{const i=text.indexOf("\n");return i<0?text:text.slice(0,i);};
const countCharInString=(text:string,char:string)=>{let count=0;for(let i=0;i<text.length;i++)if(text[i]===char)count++;return count;};
export type LocalSlashCommand = { cmd: string; arg: string };

/** Parse a local command with an explicit grammar.
 * The host's explicit dispatch table remains authoritative; upstream MCP commands
 * and malformed names never become local commands. Arguments are not rewritten.
 */
export function parseLocalSlash(input: string): LocalSlashCommand | null {
  // Local slash commands are single-line actions. Never normalize or hide control
  // characters in arguments; reject input so an invisible suffix cannot act.
  if (/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/u.test(input)) return null;
  const match=/^\s*\/([A-Za-z][A-Za-z0-9-]*)(?: +(.+))? *$/u.exec(input);
  if(!match || /^\(MCP\)(?: |$)/u.test(match[2]??""))return null;
  return {cmd:"/"+match[1],arg:(match[2]??"").trim()};
}

/** Rolling, in-process prompt recall. Capacity is capped before constructing the
 * fixed ring so invalid or abusive capacity cannot allocate memory.
 * New writes are O(1); recall copies at most the (small) requested window.
 * This stores no files, sends no requests and restores no commands automatically.
 */
export function createPromptHistory(capacity = 100) {
  if (!Number.isSafeInteger(capacity) || capacity < 1 || capacity > 1000) {
    throw new RangeError("Prompt history capacity must be an integer from 1 to 1000");
  }
  const ring = new Array<string>(capacity);let next=0,size=0;
  return {
    add(prompt: string): void { ring[next]=prompt;next=(next+1)%capacity;size=Math.min(size+1,capacity); },
    get length(): number { return size; },
    newest():string[]{return Array.from({length:size},(_,i)=>ring[(next-1-i+capacity)%capacity]!);},
    clear():void{ring.fill("");next=0;size=0;},
    atOffset(indexFromNewest: number): string {
      if (!Number.isSafeInteger(indexFromNewest) || indexFromNewest < 0 || indexFromNewest >= size) return "";
      return ring[(next-1-indexFromNewest+capacity)%capacity] ?? "";
    }
  };
}

function usableWidth(width: number): number {
  return Number.isFinite(width) ? Math.max(0, Math.floor(width)) : 0;
}

/** Display-only filtering. Never apply to a command argument or file content. */
function displayLine(text: string): string {
  return firstLineOf(text)
    .replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/gu, "")
    .replace(/\t/gu, " ");
}

/** The middle truncation keeps path context and basename where possible.
 * On Windows separators are preserved; its no-slash branch retains the path tail.
 */
export function displayPath(text: string, width: number): string {
  const columns = usableWidth(width);
  if (columns === 0) return "";
  return truncatePathMiddle(displayLine(text), columns);
}

/** Grapheme-aware terminal-column truncation used for compact labels. */
export function displayLabel(text: string, width: number): string {
  const columns = usableWidth(width);
  if (columns === 0) return "";
  return truncateToWidth(displayLine(text), columns);
}

/** Compact tool-output view only; expanded output and provider data remain exact.
 * firstLineOf and countCharInString do not allocate an array of all output lines.
 * Preserve the hidden-line count where the available width can accommodate it.
 */
export function toolSummary(detail: string, width: number): string {
  const columns = usableWidth(width);
  if (columns === 0) return "";
  const hiddenLines = countCharInString(detail, "\n");
  const first = displayLine(detail);
  if (hiddenLines === 0) return truncateToWidth(first, columns);
  const suffix = " · +" + hiddenLines + (hiddenLines === 1 ? " line" : " lines");
  const available = columns - stringWidth(suffix);
  if (available < 2) return truncateToWidth(first || suffix.trimStart(), columns);
  return truncateToWidth(first || "…", available) + suffix;
}


export type FileSearchRecord={path:string;bytes:number};
export type SourceFileFinder={readonly count:number;search(query:string,limit?:number):FileSearchRecord[]};
/** Rank a trusted, bounded metadata list without filesystem reads.
 * It never walks the repository or executes hooks. Empty queries return file records, never directory suggestions. */
export async function createSourceFileFinder(records:readonly FileSearchRecord[]):Promise<SourceFileFinder>{
  const files=new Map<string,FileSearchRecord>();let bytes=0;
  for(const record of records){
    if(files.size>=5000||typeof record.path!=="string"||record.path.length>1024||!record.path||!/^[^\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]+$/u.test(record.path)||!Number.isSafeInteger(record.bytes)||record.bytes<0)continue;
    if(files.has(record.path))continue;
    const cost=Buffer.byteLength(record.path);if(bytes+cost>2*1024*1024)break;
    bytes+=cost;files.set(record.path,{path:record.path,bytes:record.bytes});
  }
  const paths=[...files.keys()].sort();
  function rank(path:string,q:string):number {
    const target=path.toLowerCase(),needle=q.toLowerCase();
    if(target===needle)return 10000;
    const at=target.indexOf(needle);if(at>=0)return 5000-at;
    let j=0,first=-1,last=-1,gaps=0;for(let i=0;i<target.length&&j<needle.length;i++)if(target[i]===needle[j]){if(first<0)first=i;if(last>=0)gaps+=i-last-1;last=i;j++;}
    return j===needle.length?Math.max(1,1000-4*gaps-first):-1;
  }
  const popular=[...paths].sort((a,b)=>a.split("/").length-b.split("/").length||a.length-b.length||a.localeCompare(b));
  return {count:paths.length,search(query:string,limit=50){
    if(!Number.isSafeInteger(limit)||limit<1||limit>100)throw new RangeError("File result limit must be 1–100");
    const q=query.trim();
    if(!q)return popular.slice(0,limit).map(p=>({...files.get(p)!}));
    // Long queries use full-query literal matching to bound fuzzy work.
    if(q.length>64){const sensitive=q!==q.toLowerCase();return paths.filter(p=>(sensitive?p:p.toLowerCase()).includes(sensitive?q:q.toLowerCase())).slice(0,limit).map(p=>({...files.get(p)!}));}
    return paths.map(path=>({path,score:rank(path,q)})).filter(x=>x.score>=0).sort((a,b)=>b.score-a.score||a.path.length-b.path.length||a.path.localeCompare(b.path)).slice(0,limit).map(x=>({...files.get(x.path)!}));
  }};
}
export type MentionSpan={start:number;end:number;query:string};
export function mentionAtCaret(input:string,caret:number):MentionSpan|undefined{
  const chars=Array.from(input);if(!Number.isSafeInteger(caret)||caret<0||caret>chars.length)return;
  const prefix=chars.slice(0,caret).join("");
  const match=/(?:^|\s)@([^\s@"]*)$/u.exec(prefix);
  if(!match)return;
  return {start:caret-Array.from(match[1]??"").length-1,end:caret,query:match[1]??""};
}
export function insertFileMention(input:string,caret:number,path:string,span?:MentionSpan):{value:string;cursor:number}{
  const chars=Array.from(input);if(!Number.isSafeInteger(caret)||caret<0||caret>chars.length||!path||/[\u0000-\u001f\u007f-\u009f]/u.test(path))throw Error("Invalid file mention");
  const start=span?.start??caret,end=span?.end??caret;
  if(start<0||end<start||end>chars.length)throw Error("Invalid mention span");
  const mention="@"+(/[\s@"]/u.test(path)?JSON.stringify(path):path);
  const before=!span&&start>0&&!/\s/u.test(chars[start-1]!)?" ":"";
  const after=end<chars.length&&!/\s/u.test(chars[end]!)?" ":"";
  const inserted=before+mention+after;
  const value=[...chars.slice(0,start),...Array.from(inserted),...chars.slice(end)].join("");
  if(Buffer.byteLength(value)>64*1024)throw Error("Prompt limit reached");
  return {value,cursor:start+Array.from(inserted).length};
}
export function recallPrompts(prompts:readonly string[],query:string,limit=50):string[]{
  const terms=query.trim().toLowerCase().split(/\s+/u).filter(Boolean).slice(0,12);
  const match:string[]=[],seen=new Set<string>();
  for(const p of prompts.slice(0,100)){
    if(seen.has(p)||!p.trim())continue;seen.add(p);
    const lower=p.toLowerCase();if(terms.every(t=>lower.includes(t)))match.push(p);
    if(match.length>=limit)break;
  }
  return match;
}
