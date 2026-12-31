import {byteLength} from "../core/limits.js";
import {type Entry,type MemoryKind, MEMORY_LIMITS,cleanText,validateTags,validateKind,integer,sha256} from "./types.js";

export type DocumentSource =
  | {type:"memory";id:string;revision:number;kind:MemoryKind}
  | {type:"session";id:string;index:number;role:"user"|"assistant";digest:string};
export type SearchDocument={key:string;source:DocumentSource;title:string;text:string;tags:readonly string[];updated:string;
  /** True when the source itself has additional text not included in the index. */
  sourceTruncated?:boolean};
export type Excerpt={text:string;start:number;end:number;leadingOmitted:boolean;trailingOmitted:boolean};
export type SearchHit={source:DocumentSource;title:string;tags:readonly string[];score:number;updated:string;
  excerpt:Excerpt;matchedTerms:string[]};
export type SearchOptions={limit?:number;kind?:MemoryKind;tag?:string;signal?:AbortSignal};
type Token={term:string;start:number;end:number};
type Indexed={source:SearchDocument;length:number};
const compare=(a:string,b:string)=>a<b?-1:a>b?1:0;
const cancel=(signal?:AbortSignal)=>{if(signal?.aborted)throw Error("Memory search cancelled");};
const TERM_LIMIT=128;
// Tokenize original Unicode so excerpt offsets always refer to original text.
// Splitting camelCase, '_' and punctuation keeps filenames and identifiers useful.
// Normalized Unicode terms do not alter the exact displayed excerpts.
function tokenize(input:string,limit=100_000):Token[]{
  const tokens:Token[]=[];
  for(const m of input.matchAll(/[\p{L}\p{N}\p{M}]+/gu)){
    const word=m[0],offset=m.index!;let pieces=0;
    for(const p of word.matchAll(/(?:\p{Lu}+(?=\p{Lu}\p{Ll}|[^\p{L}]|$)|\p{Lu}?\p{Ll}[\p{Ll}\p{M}]*|[\p{L}\p{M}]|\p{N}+)/gu)){
      const term=p[0].normalize("NFKC").toLowerCase();pieces++;
      // For uncased scripts the character matcher above yields characters;
      // adjacent characters are searchable as a phrase via their constituent terms.
      if(term&&byteLength(term)<=TERM_LIMIT)tokens.push({term,start:offset+p.index!,end:offset+p.index!+p[0].length});
      if(tokens.length>=limit)return tokens;
    }
    if(pieces>1){
      const full=word.normalize("NFKC").toLowerCase();
      if(byteLength(full)<=TERM_LIMIT)tokens.push({term:full,start:offset,end:offset+word.length});
      if(tokens.length>=limit)return tokens;
    }
  }
  return tokens;
}
function queryTokens(query:string):string[]{
  const valid=cleanText(query,MEMORY_LIMITS.queryBytes,"memory search query");
  const terms=[...new Set(tokenize(valid,MEMORY_LIMITS.queryTerms+1).map(t=>t.term))];
  if(!terms.length||terms.length>MEMORY_LIMITS.queryTerms)throw Error("Search query must contain 1–"+MEMORY_LIMITS.queryTerms+" searchable terms");
  // Avoid silently truncating query words, even if duplicates were present.
  if(tokenize(valid,MEMORY_LIMITS.queryTerms+1).length>MEMORY_LIMITS.queryTerms)throw Error("Search query has too many terms");
  return terms;
}
export function memoryDocument(entry:Entry):SearchDocument{
  return {key:"memory:"+entry.id,source:{type:"memory",id:entry.id,revision:entry.revision,kind:entry.kind},
    title:entry.title,text:entry.text,tags:entry.tags,updated:entry.updated};
}
/** Largest Unicode-safe prefix fitting a byte budget. No replacement characters. */
export function utf8Prefix(value:string,max:number):string{
  if(byteLength(value)<=max)return value;
  let n=0,end=0;
  for(const cp of value){
    const b=byteLength(cp);if(n+b>max)break;n+=b;end+=cp.length;
  }
  return value.slice(0,end);
}
function leftCodePoint(value:string,i:number):number{
  const n=i-1;
  return n>0&&/[\uDC00-\uDFFF]/u.test(value[n]!)&&/[\uD800-\uDBFF]/u.test(value[n-1]!)?n-1:n;
}
export function exactExcerpt(doc:SearchDocument,query:string[],max=MEMORY_LIMITS.excerptBytes):Excerpt{
  integer(max,32,MEMORY_LIMITS.sessionMessageBytes,"excerpt length");
  const text=doc.text;
  if(byteLength(text)<=max)return {text,start:0,end:text.length,leadingOmitted:false,trailingOmitted:doc.sourceTruncated===true};
  const wanted=new Set(query),tokens=tokenize(text),matches=tokens.filter(t=>wanted.has(t.term)).sort((a,b)=>a.start-b.start||a.end-b.end);
  // Choose the window with the greatest number of distinct matched terms.
  // A two-pointer sweep is linear even for thousands of repeated terms.
  const counts=new Map<string,number>();let endIndex=0,best=0,bestCount=0,bestTotal=-1;
  for(let i=0;i<matches.length;i++){
    while(endIndex<matches.length&&matches[endIndex]!.start-matches[i]!.start<=Math.floor(max/2)){
      const t=matches[endIndex++]!;counts.set(t.term,(counts.get(t.term)??0)+1);
    }
    if(counts.size>bestCount||(counts.size===bestCount&&endIndex-i>bestTotal)){
      best=matches[i]!.start;bestCount=counts.size;bestTotal=endIndex-i;
    }
    const term=matches[i]!.term,n=(counts.get(term)??1)-1;
    if(n===0)counts.delete(term);else counts.set(term,n);
  }
  let start=best,used=0;
  while(start>0){
    const next=leftCodePoint(text,start),b=byteLength(text.slice(next,start));
    if(used+b>Math.floor(max/4))break;
    used+=b;start=next;
  }
  let excerpt=utf8Prefix(text.slice(start),max);
  if(start+excerpt.length===text.length&&byteLength(excerpt)<max){
    // At the end, recover useful preceding text within the same byte budget.
    let remaining=max-byteLength(excerpt);
    while(start>0){
      const next=leftCodePoint(text,start),b=byteLength(text.slice(next,start));
      if(b>remaining)break;remaining-=b;start=next;
    }
    excerpt=text.slice(start);
  }
  return {text:excerpt,start,end:start+excerpt.length,leadingOmitted:start>0,
    trailingOmitted:start+excerpt.length<text.length||doc.sourceTruncated===true};
}
/** Bounded transient inverted index; no second private data store and no stale
 * disk index. Weighted BM25 over title (3x), tags (3x), kind and body (1x).
 * Scores are relative within the chosen corpus, not semantic confidence. */
export class MemoryIndex{
  private readonly docs:Indexed[]=[];
  private readonly postings=new Map<string,Map<number,number>>();
  private readonly avgLength:number;
  constructor(documents:readonly SearchDocument[],signal?:AbortSignal){
    if(documents.length>MEMORY_LIMITS.entries+MEMORY_LIMITS.sessionDocuments)throw Error("Too many memory index records");
    let total=0,bytes=0;
    const keys=new Set<string>();
    for(const doc of documents){
      cancel(signal);
      if(keys.has(doc.key))throw Error("Duplicate memory index record");
      keys.add(doc.key);
      bytes+=byteLength(doc.text)+byteLength(doc.title)+doc.tags.reduce((n,t)=>n+byteLength(t),0);
      if(bytes>MEMORY_LIMITS.sessionTextBytes+MEMORY_LIMITS.snapshotBytes+MEMORY_LIMITS.sessionDocuments*1024)
        throw Error("Memory search corpus exceeds limit");
      const tf=new Map<string,number>();let length=0;
      const add=(text:string,weight:number)=>{
        for(const token of tokenize(text)){
          tf.set(token.term,(tf.get(token.term)??0)+weight);length+=weight;
        }
      };
      add(doc.title,3);for(const tag of doc.tags)add(tag,3);
      if(doc.source.type==="memory")add(doc.source.kind,1);
      add(doc.text,1);
      const i=this.docs.length;this.docs.push({source:doc,length});total+=length;
      for(const [term,freq] of tf){
        let posting=this.postings.get(term);
        if(!posting){posting=new Map();this.postings.set(term,posting);}
        posting.set(i,freq);
      }
    }
    this.avgLength=Math.max(1,total/Math.max(1,this.docs.length));
  }
  get size(){return this.docs.length;}
  search(query:string,options:SearchOptions={}):SearchHit[]{
    const tokens=queryTokens(query),limit=integer(options.limit??10,1,MEMORY_LIMITS.results,"search limit");
    const kind=options.kind===undefined?undefined:validateKind(options.kind);
    const tag=options.tag===undefined?undefined:validateTags([options.tag])[0];
    const scores=new Map<number,number>(),terms=new Map<number,string[]>();
    const k=1.2,b=.75,N=this.docs.length;
    for(const term of tokens){
      cancel(options.signal);
      const posting=this.postings.get(term);if(!posting)continue;
      const idf=Math.log(1+(N-posting.size+.5)/(posting.size+.5));
      for(const [idx,tf] of posting){
        const {source,length}=this.docs[idx]!;
        if(kind&&(source.source.type!=="memory"||source.source.kind!==kind))continue;
        if(tag&&!source.tags.includes(tag))continue;
        scores.set(idx,(scores.get(idx)??0)+idf*(tf*(k+1))/(tf+k*(1-b+b*length/this.avgLength)));
        const items=terms.get(idx)??[];items.push(term);terms.set(idx,items);
      }
    }
    return [...scores.entries()].sort(([i,a],[j,b])=>b-a||
      terms.get(j)!.length-terms.get(i)!.length||compare(this.docs[j]!.source.updated,this.docs[i]!.source.updated)||
      compare(this.docs[i]!.source.key,this.docs[j]!.source.key))
      .slice(0,limit).map(([i,score])=>{
        cancel(options.signal);const doc=this.docs[i]!.source;
        return {source:doc.source,title:doc.title,tags:[...doc.tags],score,updated:doc.updated,
          excerpt:exactExcerpt(doc,tokens),matchedTerms:terms.get(i)!};
      });
  }
}
export function contentKey(role:string,text:string):string{return sha256(role+"\0"+text);}
