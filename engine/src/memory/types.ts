import {createHash,randomUUID} from "node:crypto";
import {byteLength} from "../core/limits.js";

export const MEMORY_LIMITS = Object.freeze({
  entries: 1000,
  snapshotBytes: 4 * 1024 * 1024,
  titleBytes: 240,
  bodyBytes: 8192,
  tags: 12,
  tagBytes: 32,
  queryBytes: 512,
  queryTerms: 32,
  results: 50,
  excerptBytes: 1000,
  sessionDocuments: 4096,
  sessionTextBytes: 4 * 1024 * 1024,
  sessionMessageBytes: 64 * 1024,
  recallBytes: 24 * 1024,
});
export const MEMORY_KINDS = ["decision","preference","fact","finding","task","reference"] as const;
export type MemoryKind = typeof MEMORY_KINDS[number];
export type SessionOrigin={type:"session";id:string;index:number;role:"user"|"assistant";digest:string};
export type Origin={type:"user"}|SessionOrigin;
export type MemoryInput={kind:MemoryKind;title:string;text:string;tags:readonly string[]};
export type Entry=MemoryInput&{id:string;revision:number;created:string;updated:string;origin:Origin};
export type Binding={workspace:string;identity:string};
export type Snapshot={version:1;binding:Binding;revision:number;entries:Entry[]};

export const sha256=(s:string|Buffer):string=>createHash("sha256").update(s).digest("hex");
export const uuidPattern=/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/u;
const digestPattern=/^[a-f0-9]{64}$/u;
export function object(value:unknown, keys:readonly string[], label:string):Record<string,unknown>{
  if(!value||typeof value!=="object"||Array.isArray(value))throw Error("Invalid "+label);
  const o=value as Record<string,unknown>,own=Object.keys(o).sort();
  if(own.join("\0")!==[...keys].sort().join("\0"))throw Error("Unexpected fields in "+label);
  return o;
}
export function validId(v:unknown):string{
  if(typeof v!=="string"||!uuidPattern.test(v))throw Error("Invalid memory or session id");
  return v;
}
export function integer(v:unknown,min:number,max:number,label:string):number{
  if(typeof v!=="number"||!Number.isSafeInteger(v)||v<min||v>max)throw Error("Invalid "+label);
  return v;
}
export function timestamp(v:unknown):string{
  if(typeof v!=="string"||!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/u.test(v)
     || !Number.isFinite(Date.parse(v)) || new Date(v).toISOString()!==v)throw Error("Invalid memory timestamp");
  return v;
}
// Note text may have LF and tab; never persist terminal escape sequences, bidi
// controls or malformed UTF-16. Natural language and ordinary Unicode remain.
export function cleanText(value:unknown,max:number,label:string,multiline=false):string{
  if(typeof value!=="string"||!value.trim()||byteLength(value)>max
    || /[\p{Cf}\p{Zl}\p{Zp}\ud800-\udfff]/u.test(value)
    || (multiline?/[\x00-\x08\x0b-\x1f\x7f-\x9f]/u:/\p{Cc}/u).test(value))
    throw Error("Invalid "+label+" (nonempty, safe Unicode, maximum "+max+" UTF-8 bytes)");
  return value;
}
export function validateKind(v:unknown):MemoryKind{
  if(typeof v!=="string"||!(MEMORY_KINDS as readonly string[]).includes(v))throw Error("Memory kind must be "+MEMORY_KINDS.join(", "));
  return v as MemoryKind;
}
export function validateTags(value:unknown):string[]{
  if(!Array.isArray(value)||value.length>MEMORY_LIMITS.tags)throw Error("Too many memory tags");
  const normalized=value.map(v=>{
    if(typeof v!=="string")throw Error("Invalid memory tag");
    const tag=v.normalize("NFKC").toLowerCase();
    if(byteLength(tag)>MEMORY_LIMITS.tagBytes||!/^\p{L}[\p{L}\p{N}_-]*$/u.test(tag))throw Error("Invalid memory tag");
    return tag;
  });
  return [...new Set(normalized)].sort();
}
export function validateInput(raw:unknown):MemoryInput{
  const v=object(raw,["kind","title","text","tags"],"memory input");
  return {kind:validateKind(v.kind),title:cleanText(v.title,MEMORY_LIMITS.titleBytes,"memory title"),
    text:cleanText(v.text,MEMORY_LIMITS.bodyBytes,"memory text",true),tags:validateTags(v.tags)};
}
export function validateOrigin(raw:unknown):Origin{
  if(raw&&typeof raw==="object"&&(raw as Record<string,unknown>).type==="user"){
    object(raw,["type"],"user provenance");return {type:"user"};
  }
  const v=object(raw,["type","id","index","role","digest"],"session provenance");
  if(v.type!=="session"||(v.role!=="user"&&v.role!=="assistant")||typeof v.digest!=="string"||!digestPattern.test(v.digest))
    throw Error("Invalid memory provenance");
  return {type:"session",id:validId(v.id),index:integer(v.index,1,4095,"message index"),role:v.role,digest:v.digest};
}
export function newEntry(input:MemoryInput,origin:Origin={type:"user"}):Entry{
  const at=new Date().toISOString(),fields=validateInput(input),source=validateOrigin(origin);
  if(source.type==="session"&&source.digest!==sha256(fields.text))throw Error("Captured text does not match provenance");
  return {...fields,id:randomUUID(),revision:1,created:at,updated:at,origin:source};
}
export function validateEntry(raw:unknown):Entry{
  const v=object(raw,["id","revision","created","updated","kind","title","text","tags","origin"],"memory entry");
  const fields=validateInput({kind:v.kind,title:v.title,text:v.text,tags:v.tags});
  const origin=validateOrigin(v.origin),created=timestamp(v.created),updated=timestamp(v.updated);
  if(updated<created)throw Error("Invalid memory chronology");
  if(origin.type==="session"&&sha256(fields.text)!==origin.digest)throw Error("Captured text provenance mismatch");
  return {...fields,id:validId(v.id),revision:integer(v.revision,1,Number.MAX_SAFE_INTEGER,"entry revision"),created,updated,origin};
}
export function validateSnapshot(raw:unknown,binding:Binding):Snapshot{
  const v=object(raw,["version","binding","revision","entries"],"memory snapshot"),
    b=object(v.binding,["workspace","identity"],"memory workspace binding");
  if(v.version!==1||b.workspace!==binding.workspace||b.identity!==binding.identity)throw Error("Memory belongs to a different workspace identity");
  if(!Array.isArray(v.entries)||v.entries.length>MEMORY_LIMITS.entries)throw Error("Invalid memory entry count");
  const entries=v.entries.map(validateEntry),revision=integer(v.revision,0,Number.MAX_SAFE_INTEGER,"snapshot revision");
  const ids=new Set(entries.map(e=>e.id));
  if(ids.size!==entries.length||entries.some(e=>e.revision>revision))throw Error("Invalid memory revisions or duplicate ids");
  return {version:1,binding:{...binding},revision,entries};
}
export function encodeSnapshot(snapshot:Snapshot):string{
  const payload=JSON.stringify(validateSnapshot(snapshot,snapshot.binding));
  const result=JSON.stringify({format:"vell-memory-v1",sha256:sha256(payload),payload:JSON.parse(payload)});
  if(byteLength(result)>MEMORY_LIMITS.snapshotBytes)throw Error("Memory store is full; remove unused entries first");
  return result;
}
export function decodeSnapshot(body:Buffer,binding:Binding):Snapshot{
  if(body.length>MEMORY_LIMITS.snapshotBytes)throw Error("Memory snapshot exceeds size limit");
  const raw:unknown=JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(body));
  const env=object(raw,["format","sha256","payload"],"memory envelope");
  if(env.format!=="vell-memory-v1"||typeof env.sha256!=="string"||env.sha256!==sha256(JSON.stringify(env.payload)))
    throw Error("Memory checksum mismatch; restore a known-good backup, do not overwrite");
  const snapshot=validateSnapshot(env.payload,binding);
  // Also reject noncanonical serialized fields (including duplicate JSON keys).
  if(JSON.stringify({format:"vell-memory-v1",sha256:sha256(JSON.stringify(snapshot)),payload:snapshot})!==body.toString("utf8"))
    throw Error("Noncanonical or corrupted memory snapshot");
  return snapshot;
}
