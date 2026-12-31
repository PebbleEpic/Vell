/**
 * Process-local lexical hint cache. Store only unsigned term hashes and line
 * boundaries, not source strings, excerpts, prompts or secrets. Hash matches
 * are candidates, never evidence: the source is reread, content digest checked
 * and exact lexical matches recovered before an excerpt can be published.
 */
import type {Workspace} from "../tools/workspace.js";
const FILE_HASH_CAP=32_768;
export const BRIEF_CACHE_LIMITS=Object.freeze({files:120,bytes:2*1024*1024,fileHashes:FILE_HASH_CAP});
export type LineLexicon={offsets:Uint32Array;hashes:Uint32Array;all:Uint32Array};
type LexiconEntry={identity:string;digest:string;index:LineLexicon};
const cache=new WeakMap<Workspace,Map<string,LexiconEntry>>();
export function lexicalHash(term:string):number{
 let h=0x811c9dc5;
 for(let i=0;i<term.length;i++){h=Math.imul(h^term.charCodeAt(i),0x01000193);}
 return h>>>0;
}
const sortUnique=(values:Iterable<number>)=>[...new Set(values)].sort((a,b)=>a-b);
function has(values:Uint32Array,hash:number,lo=0,hi=values.length):boolean{
 const end=hi;
 while(lo<hi){const at=(lo+hi)>>>1;if(values[at]!<hash)lo=at+1;else hi=at;}
 return lo<end&&values[lo]===hash;
}
export function queryHashes(words:readonly string[]):number[]{
 return words.some(w=>w.length===1)?[]:sortUnique(words.map(lexicalHash));
}
export function mayMatchLine(index:LineLexicon,line:number,hashes:readonly number[]):boolean{
 if(!hashes.length||line<0||line+1>=index.offsets.length)return true;
 const lo=index.offsets[line]!,hi=index.offsets[line+1]!;
 if(lo===hi)return false;
 // Restrict the binary search to this line, including duplicate values at
 // the right boundary; otherwise a hash on the next line is a false hint.
 for(const hash of hashes)if(has(index.hashes,hash,lo,hi))return true;
 return false;
}
export function matchingHints(index:LineLexicon,hashes:readonly number[]):number{
 let n=0;for(const hash of hashes)if(has(index.all,hash))n++;return n;
}
export class LexiconBuilder{
 private readonly flat:number[]=[];
 private readonly offsets:number[]=[0];
 private readonly all=new Set<number>();
 // Temporary build-only memo. It is not retained by the finished cache.
 private readonly memo=new Map<string,number>();
 private failed=false;
 add(tokens:readonly string[]):void{
  if(this.failed)return;
  if(this.flat.length+tokens.length>FILE_HASH_CAP||this.offsets.length>FILE_HASH_CAP){this.failed=true;return;}
  const found:number[]=[];
  for(const token of tokens){
   let h=this.memo.get(token);
   if(h===undefined){h=lexicalHash(token);if(this.memo.size<4096)this.memo.set(token,h);}
   found.push(h);this.all.add(h);
  }
  // Source token arrays already contain unique strings. Duplicate hashes are
  // harmless since membership is followed by exact token verification.
  found.sort((a,b)=>a-b);this.flat.push(...found);this.offsets.push(this.flat.length);
 }
 build():LineLexicon|undefined{
  if(this.failed)return;
  return {offsets:Uint32Array.from(this.offsets),hashes:Uint32Array.from(this.flat),all:Uint32Array.from([...this.all].sort((a,b)=>a-b))};
 }
}
const size=(entry:LexiconEntry)=>entry.index.offsets.byteLength+entry.index.hashes.byteLength+entry.index.all.byteLength;
export class BriefLexicalCache{
 private readonly prior:ReadonlyMap<string,LexiconEntry>;
 private readonly next=new Map<string,LexiconEntry>();
 private readonly rejected=new Set<string>();
 constructor(private readonly workspace:Workspace){this.prior=cache.get(workspace)??new Map();}
 lookup(path:string,identity:string,digest?:string):LineLexicon|undefined{
  const entry=this.prior.get(path);
  if(!entry||entry.identity!==identity||(digest!==undefined&&entry.digest!==digest))return;
  return entry.index;
 }
 accept(path:string,identity:string,digest:string,index:LineLexicon):void{
  const entry={identity,digest,index};
  if(size(entry)<=BRIEF_CACHE_LIMITS.bytes){this.rejected.delete(path);this.next.set(path,entry);}
 }
 reject(path:string):void{this.next.delete(path);this.rejected.add(path);}
 /** Commit only after the entire brief succeeds. Existing out-of-scope cache
  * entries may be retained but are unusable without matching current identity. */
 commit():void{
  const merged=new Map(cache.get(this.workspace));
  for(const p of this.rejected)merged.delete(p);
  for(const [p,e] of [...this.next].sort(([a],[b])=>a<b?-1:a>b?1:0)){merged.delete(p);merged.set(p,e);}
  let bytes=0;for(const entry of merged.values())bytes+=size(entry);
  while(merged.size>BRIEF_CACHE_LIMITS.files||bytes>BRIEF_CACHE_LIMITS.bytes){
   const p=merged.keys().next().value;if(p===undefined)break;
   bytes-=size(merged.get(p)!);merged.delete(p);
  }
  cache.set(this.workspace,merged);
 }
}
