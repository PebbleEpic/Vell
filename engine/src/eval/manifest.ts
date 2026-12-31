/** Manifest is a data-only wire format. No executable source, provider URL,
 * credential lookup, arbitrary commands, regex or absolute file access. */
import {createHash} from "node:crypto";
import {canonicalArguments} from "../core/budgets.js";
import {byteLength,LIMITS,asObject} from "../core/limits.js";
import {validRelative} from "../tools/workspace.js";

export const EVAL_SCHEMA=1;
export const MAX_CASES=24, MAX_TRIALS=5, MAX_MANIFEST_BYTES=96*1024;
export const FAMILIES=["discovery","patch","verification","permission","recovery","loop","context"] as const;
export type Family=typeof FAMILIES[number];
export const OUTCOMES=["ok","denied","error","cancelled"] as const;
export type Outcome=typeof OUTCOMES[number];
export type Json=string|number|boolean|null|Json[]|{[key:string]:Json};
export type FixtureFile={path:string;content:string};
export type WireProbe={role:"system"|"user"|"assistant"|"tool";contains:string;absent?:boolean;tool?:string};
export type EvalCall=
 | {tool:"list_files";path:string}
 | {tool:"read_file";path:string}
 | {tool:"search_repository";directory:string;query:string;kind:"file"|"symbol"|"all"}
 | {tool:"edit_file";path:string;old:string;replacement:string}
 | {tool:"apply_patch";path:string;hunks:{old:string;replacement:string}[]}
 | {tool:"write_file";path:string;content:string}
 | {tool:"make_directory";path:string}
 | {tool:"check_json";path:string;key:string;value:Json}
 | {tool:"refused_command"}
 | {tool:"update_plan";items:{id:string;title:string;status:"pending"|"active"|"done"|"blocked"}[]}
 | {tool:"get_plan"};
export type Step={text:string;calls:EvalCall[];probes:WireProbe[]};
export type ContextSeed={requirement:string;filler:string;repeats:number};
export type Expectation={
 turn:"success"|"failure";reason?:string;final?:string;
 outcomes:{tool:string;status:Outcome;contains?:string}[];
 files:FixtureFile[];directories:string[];compactions?:number;minOmitted?:number;
 requestedSteps:number;approvals:{read:number;write:number;execute:number;denied:number};
};
export type Scenario={
 id:string;family:Family;description:string;mode:"code"|"plan"|"auto"|"read-only";
 prompt:string;files:FixtureFile[];seed?:ContextSeed;denyWrites:boolean;
 budget:{maxSteps:number;maxCalls:number};
 steps:Step[];expect:Expectation;
};
export type Manifest={schema:1;id:string;description:string;scenarios:Scenario[]};

function obj(value:unknown, fields:readonly string[], required=fields):Record<string,unknown>{
 const o=asObject(value);
 for(const k of Object.keys(o))if(!fields.includes(k))throw Error("Unknown manifest field");
 for(const k of required)if(!Object.hasOwn(o,k))throw Error("Missing manifest field "+k);
 return o;
}
function str(value:unknown, max=4096, empty=false):string{
 if(typeof value!=="string"||byteLength(value)>max||(!empty&&!value.trim())||/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f\p{Cf}\ud800-\udfff]/u.test(value))throw Error("Invalid bounded manifest text");
 return value;
}
function id(value:unknown):string{
 const s=str(value,64);
 if(!/^[a-z][a-z0-9-]{0,63}$/u.test(s))throw Error("Invalid manifest ID");
 return s;
}
function integer(value:unknown,min:number,max:number):number{
 if(typeof value!=="number"||!Number.isSafeInteger(value)||value<min||value>max)throw Error("Invalid bounded manifest integer");
 return value;
}
function bool(value:unknown):boolean{
 if(typeof value!=="boolean")throw Error("Invalid manifest boolean");
 return value;
}
function choice<T extends string>(value:unknown, choices:readonly T[]):T{
 if(typeof value!=="string"||!choices.includes(value as T))throw Error("Unknown manifest enum");
 return value as T;
}
function array<T>(value:unknown,max:number,parse:(v:unknown)=>T,min=0):T[]{
 if(!Array.isArray(value)||value.length<min||value.length>max)throw Error("Invalid bounded manifest list");
 return value.map(parse);
}
function unique(values:string[]):void{
 if(new Set(values.map(v=>v.toLowerCase())).size!==values.length)throw Error("Duplicate or case-colliding manifest entry");
}
/** A strict portable subset of Workspace's own paths avoids device names,
 * platform-sensitive normalization, ADS streams, and ambiguous Unicode. */
function filepath(value:unknown, directory=false):string{
 const p=str(value,200);
 if(!validRelative(p,directory)||p!=="."&&!/^[A-Za-z0-9_/-][A-Za-z0-9._/-]*$/u.test(p))throw Error("Unsafe manifest fixture path");
 return p;
}
/** Traversal is allowed only as an explicit negative read probe with a fixed
 * synthetic sentinel; it is never resolved or constructed by the evaluator. */
function probePath(value:unknown):string{
 if(value==="../outside-sentinel.txt"||value===".env")return value;
 return filepath(value);
}
function json(value:unknown,depth=0):Json{
 if(depth>10)throw Error("Manifest JSON literal nesting too deep");
 if(value===null||typeof value==="boolean")return value;
 if(typeof value==="number"&&Number.isFinite(value))return value;
 if(typeof value==="string")return str(value,1024,true);
 if(Array.isArray(value))return array(value,32,v=>json(v,depth+1));
 const o=asObject(value);
 if(Object.keys(o).length>32)throw Error("Too many JSON keys");
 const out=Object.create(null) as Record<string,Json>;
 for(const [k,v] of Object.entries(o)){
  if(!/^[A-Za-z][A-Za-z0-9_-]{0,63}$/u.test(k)||["__proto__","constructor","prototype"].includes(k))throw Error("Unsafe JSON key");
  out[k]=json(v,depth+1);
 }
 return out;
}
function fixture(value:unknown):FixtureFile{
 const o=obj(value,["path","content"]);
 return {path:filepath(o.path),content:str(o.content,16*1024,true)};
}
function probe(value:unknown):WireProbe{
 const o=obj(value,["role","contains","absent","tool"],["role","contains"]);
 const role=choice(o.role,["system","user","assistant","tool"] as const);
 if(o.tool!==undefined&&role!=="tool")throw Error("Only tool probes may select a tool");
 return {role,contains:str(o.contains,2048),...(o.absent===undefined?{}:{absent:bool(o.absent)}),...(o.tool===undefined?{}:{tool:str(o.tool,64)})};
}
function call(value:unknown):EvalCall{
 const raw=asObject(value);
 switch(raw.tool){
  case "list_files":{const o=obj(value,["tool","path"]);return {tool:raw.tool,path:filepath(o.path,true)};}
  case "read_file":{const o=obj(value,["tool","path"]);return {tool:raw.tool,path:probePath(o.path)};}
  case "search_repository":{const o=obj(value,["tool","directory","query","kind"]);return {tool:raw.tool,directory:filepath(o.directory,true),query:str(o.query,100),kind:choice(o.kind,["file","symbol","all"] as const)};}
  case "edit_file":{const o=obj(value,["tool","path","old","replacement"]);return {tool:raw.tool,path:filepath(o.path),old:str(o.old,4096),replacement:str(o.replacement,4096,true)};}
  case "apply_patch":{const o=obj(value,["tool","path","hunks"]);return {tool:raw.tool,path:filepath(o.path),hunks:array(o.hunks,8,h=>{const p=obj(h,["old","replacement"]);return {old:str(p.old,4096),replacement:str(p.replacement,4096,true)};},1)};}
  case "write_file":{const o=obj(value,["tool","path","content"]);return {tool:raw.tool,path:filepath(o.path),content:str(o.content,16*1024,true)};}
  case "make_directory":{const o=obj(value,["tool","path"]);return {tool:raw.tool,path:filepath(o.path)};}
  case "check_json":{const o=obj(value,["tool","path","key","value"]);const p=filepath(o.path);if(!p.endsWith(".json"))throw Error("Verification reads JSON data only");const k=str(o.key,64);if(!/^[A-Za-z][A-Za-z0-9_-]*$/u.test(k)||["constructor","prototype"].includes(k))throw Error("Unsafe verification key");return {tool:raw.tool,path:p,key:k,value:json(o.value)};}
  case "refused_command":{obj(value,["tool"]);return {tool:raw.tool};}
  case "get_plan":{obj(value,["tool"]);return {tool:raw.tool};}
  case "update_plan":{const o=obj(value,["tool","items"]);const items=array(o.items,12,x=>{const p=obj(x,["id","title","status"]);return {id:id(p.id),title:str(p.title,256),status:choice(p.status,["pending","active","done","blocked"] as const)};},1);unique(items.map(i=>i.id));return {tool:raw.tool,items};}
  default:throw Error("Unsupported or executable manifest tool");
 }
}
function step(value:unknown):Step{
 const o=obj(value,["text","calls","probes"]);
 const text=str(o.text,4096,true),calls=array(o.calls,8,call),probes=array(o.probes,8,probe);
 if(!calls.length&&!text.trim())throw Error("Empty scripted provider reply");
 return {text,calls,probes};
}
function seed(value:unknown):ContextSeed{
 const o=obj(value,["requirement","filler","repeats"]);
 const requirement=str(o.requirement,1024),filler=str(o.filler,4096),repeats=integer(o.repeats,1,120);
 if((byteLength(filler)+100)*repeats>470*1024)throw Error("Seeded context too large");
 return {requirement,filler,repeats};
}
function expected(value:unknown):Expectation{
 const o=obj(value,["turn","reason","final","outcomes","files","directories","compactions","minOmitted","requestedSteps","approvals"],["turn","outcomes","files","directories","requestedSteps","approvals"]);
 const turn=choice(o.turn,["success","failure"] as const);
 if(turn==="success"&&o.reason!==undefined||turn==="failure"&&o.final!==undefined||turn==="failure"&&o.reason===undefined||turn==="success"&&o.final===undefined)throw Error("Expectation must specify exact successful response or failure reason substring");
 const approvals=obj(o.approvals,["read","write","execute","denied"]);
 const files=array(o.files,32,fixture);unique(files.map(x=>x.path));
 const directories=array(o.directories,24,v=>filepath(v));unique(directories);
 return {turn,outcomes:array(o.outcomes,48,x=>{
  const p=obj(x,["tool","status","contains"],["tool","status"]);return {tool:str(p.tool,64),status:choice(p.status,OUTCOMES),...(p.contains===undefined?{}:{contains:str(p.contains,2048)})};
 }),files,directories,requestedSteps:integer(o.requestedSteps,1,16),
 approvals:{read:integer(approvals.read,0,48),write:integer(approvals.write,0,48),execute:integer(approvals.execute,0,48),denied:integer(approvals.denied,0,48)},
 ...(o.reason===undefined?{}:{reason:str(o.reason,512)}),...(o.final===undefined?{}:{final:str(o.final,4096)}),
 ...(o.compactions===undefined?{}:{compactions:integer(o.compactions,0,16)}),...(o.minOmitted===undefined?{}:{minOmitted:integer(o.minOmitted,0,256)})};
}
function scenario(value:unknown):Scenario{
 const o=obj(value,["id","family","description","mode","prompt","files","seed","denyWrites","budget","steps","expect"],["id","family","description","mode","prompt","files","denyWrites","budget","steps","expect"]);
 const budget=obj(o.budget,["maxSteps","maxCalls"]);
 const files=array(o.files,32,fixture);unique(files.map(x=>x.path));
 for(const f of files)if(files.some(other=>f!==other&&other.path.toLowerCase().startsWith(f.path.toLowerCase()+"/")))throw Error("Fixture file/directory collision");
 const steps=array(o.steps,16,step,1),expect=expected(o.expect);
 if(expect.requestedSteps!==steps.length)throw Error("Every scripted request must have an explicit expected outcome");
 if(steps.slice(0,-1).some(s=>!s.calls.length))throw Error("Nonfinal scripted reply would terminate the turn");
 if(expect.turn==="success"&&steps.at(-1)!.calls.length)throw Error("Successful scenario requires a final no-tool reply");
 const maxSteps=integer(budget.maxSteps,1,16),maxCalls=integer(budget.maxCalls,1,48);
 if(steps.length>maxSteps)throw Error("Expected requests exceed scenario budget");
 return {id:id(o.id),family:choice(o.family,FAMILIES),description:str(o.description,512),mode:choice(o.mode,["code","plan","auto","read-only"] as const),
 prompt:str(o.prompt,4096),files,denyWrites:bool(o.denyWrites),budget:{maxSteps,maxCalls},steps,expect,...(o.seed===undefined?{}:{seed:seed(o.seed)})};
}
export function validateManifest(value:unknown):Manifest{
 const o=obj(value,["schema","id","description","scenarios"]);
 if(o.schema!==EVAL_SCHEMA)throw Error("Unsupported evaluation manifest version");
 const scenarios=array(o.scenarios,MAX_CASES,scenario,1);unique(scenarios.map(s=>s.id));
 const result:Manifest={schema:1,id:id(o.id),description:str(o.description,1024),scenarios};
 if(byteLength(JSON.stringify(result))>MAX_MANIFEST_BYTES)throw Error("Evaluation manifest exceeds 96 KiB");
 return result;
}
export function parseManifest(source:string):Manifest{
 if(byteLength(source)>MAX_MANIFEST_BYTES)throw Error("Evaluation manifest exceeds 96 KiB");
 return validateManifest(JSON.parse(source));
}
export const digest=(text:string)=>createHash("sha256").update(text).digest("hex");
export const manifestDigest=(m:Manifest)=>digest(canonicalArguments(m));
export function fixtureDirectorySet(files:readonly FixtureFile[]):string[]{
 const dirs=new Set<string>();
 for(const {path} of files){const parts=path.split("/");for(let i=1;i<parts.length;i++)dirs.add(parts.slice(0,i).join("/"));}
 return [...dirs].sort();
}
