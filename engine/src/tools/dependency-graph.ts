/**
 * Incremental, lexical dependency graph. No source is executed, no package
 * resolver/hooks run and no semantic/call-graph support is implied.
 */
import {lstat,opendir} from "node:fs/promises";
import path from "node:path";
import type {BigIntStats} from "node:fs";
import {asObject,byteLength,LIMITS,safeTerminal} from "../core/limits.js";
import type {Approve,ToolCall,ToolSchema} from "../core/types.js";
import {Workspace,validRelative} from "./workspace.js";

export const DEPENDENCY_LIMITS=Object.freeze({files:2000,directories:2000,entries:LIMITS.walkEntries,depth:16,pathBytes:2*1024*1024,fileBytes:LIMITS.fileBytes,readBytes:LIMITS.searchBytes,refsPerFile:128,refsTotal:10000,specifierBytes:300,outputBytes:24*1024,results:100,impactDepth:4});
type Language="js"|"python"|"rust";
type Kind="import"|"re-export"|"require"|"dynamic-import"|"python-import"|"rust-mod";
type RawReference={kind:Kind;line:number;specifier:string|null;unsupported?:true};
export type DependencyResolution="resolved"|"ambiguous"|"unresolved"|"external"|"dynamic"|"unsafe"|"unsupported";
export type DependencyEdge={from:string;line:number;kind:Kind;specifier:string|null;resolution:DependencyResolution;to?:string;candidates?:string[];method?:string};
export type DependencyStats={visited:number;files:number;sourceFiles:number;indexed:number;reused:number;read:number;bytesRead:number;skipped:number;references:number;resolved:number;truncated:boolean};
export type DependencyQuery={path:string;directory?:string;direction?:"dependencies"|"dependents"|"impact"|"both";depth?:number;limit?:number};
export type DependencyResult={path:string;directory:string;coverage:"bounded lexical JavaScript/TypeScript, Python relative imports and Rust top-level modules";dependencies:DependencyEdge[];dependents:DependencyEdge[];impact:{path:string;depth:number;via:DependencyEdge}[];stats:DependencyStats;truncated:boolean};
type Entry={identity:string;refs:readonly RawReference[];truncated:boolean};
type Token={type:"id"|"str"|"p"|"opaque"|"nl";value:string;line:number;escaped?:true};
const jsExt=new Set([".js",".jsx",".mjs",".cjs",".ts",".tsx",".mts",".cts"]);
const jsResolution=[".ts",".tsx",".js",".jsx",".mts",".cts",".mjs",".cjs",".json"];
const compare=(a:string,b:string)=>a<b?-1:a>b?1:0;
const identity=(st:BigIntStats)=>[st.dev,st.ino,st.mode,st.nlink,st.size,st.mtimeNs,st.ctimeNs].join(":");
const active=(signal?:AbortSignal)=>{if(signal?.aborted)throw Error("Dependency graph cancelled");};
const safePath=(p:string,directory=false)=>validRelative(p,directory)&&!/[\p{Cf}\p{Zl}\p{Zp}\ud800-\udfff]/u.test(p);
const language=(p:string):Language|null=>{const ext=path.posix.extname(p).toLowerCase();return jsExt.has(ext)?"js":ext===".py"?"python":ext===".rs"?"rust":null;};
const idStart=(c:string)=>/[\p{ID_Start}_$]/u.test(c);
const idPart=(c:string)=>/[\p{ID_Continue}$\u200c\u200d]/u.test(c);
const escapedToken=(t:Token)=>t.escaped===true||byteLength(t.value)>DEPENDENCY_LIMITS.specifierBytes||/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\ud800-\udfff]/u.test(t.value);

/** A small lexical scanner, deliberately not an AST. Templates and JSX
 * regions are opaque (including their expression bodies), so they cannot
 * generate false references from literal text. */
class Lexer {
  private i=0;private line=1;private tokens:Token[]=[];private lastControl=false;private parens:boolean[]=[];private jsxExamined=0;
  incomplete=false;
  constructor(private readonly text:string,private readonly lang:Language,private readonly jsx=false){}
  private c(n=0){return this.text[this.i+n]??"";}
  private starts(s:string){return this.text.startsWith(s,this.i);}
  private codePoint(){const cp=this.text.codePointAt(this.i);return cp===undefined?"":String.fromCodePoint(cp);}
  private step(){const c=this.c();if(c==="\n")this.line++;else if(c==="\r"&&this.c(1)!=="\n")this.line++;this.i++;return c;}
  private jump(end:number){while(this.i<end&&this.i<this.text.length)this.step();}
  private token(type:Token["type"],value:string,line=this.line,escaped=false){
    this.tokens.push({type,value,line,...(escaped?{escaped:true}:{})});
  }
  private comment(nested=false):boolean{
    if(this.lang!=="python"&&this.starts("//")||this.lang==="python"&&this.c()==="#"){
      while(this.i<this.text.length&&this.c()!=="\n"&&this.c()!=="\r")this.step();return true;
    }
    if(this.lang!=="python"&&this.starts("/*")){
      this.jump(this.i+2);let depth=1;
      while(this.i<this.text.length&&depth){
        if(nested&&this.starts("/*")){depth++;this.jump(this.i+2);}
        else if(this.starts("*/")){depth--;this.jump(this.i+2);}
        else this.step();
      }
      if(depth)this.incomplete=true;
      return true;
    }
    return false;
  }
  private quoted(quote:string,triple=false):{value:string;escaped:boolean;closed:boolean}{
    const n=triple?3:1;this.jump(this.i+n);const start=this.i;let escaped=false;
    while(this.i<this.text.length){
      if(this.text.startsWith(quote.repeat(n),this.i)){const value=this.text.slice(start,this.i);this.jump(this.i+n);return {value,escaped,closed:true};}
      if(this.c()==="\\"){escaped=true;this.step();if(this.i<this.text.length)this.step();continue;}
      if(!triple&&this.lang!=="rust"&&(this.c()==="\n"||this.c()==="\r")){this.incomplete=true;return {value:"",escaped:true,closed:false};}
      this.step();
    }
    this.incomplete=true;return {value:"",escaped:true,closed:false};
  }
  private regex():boolean{
    const start=this.i,oldLine=this.line;this.step();let bracket=false;
    while(this.i<this.text.length&&!/[\r\n]/u.test(this.c())){
      const c=this.step();
      if(c==="\\"){if(this.i<this.text.length)this.step();continue;}
      if(c==="[")bracket=true;else if(c==="]")bracket=false;
      else if(c==="/"&&!bracket){while(/[A-Za-z]/u.test(this.c()))this.step();return true;}
    }
    this.i=start;this.line=oldLine;return false;
  }
  private allowRegex():boolean{
    const t=this.tokens.at(-1);
    if(!t)return true;
    if(this.lastControl)return true;
    return (t.type==="id"&&["return","throw","case","yield","await","delete","void","typeof","in","of","else","do","instanceof"].includes(t.value))
      ||(t.type==="p"&&["(","[","{","=","==","===","!","!=","!==",":",",",";","?","=>","&&","||","??","+","-","*","/","%","~","&","|","^","<",">","<=",">="].includes(t.value));
  }
  /** Consume an embedded brace expression without producing tokens. */
  private braces(nesting:number):boolean{
    if(nesting>32){this.incomplete=true;this.jump(this.text.length);return false;}
    this.step();let depth=1,expr=true;
    while(this.i<this.text.length){
      if(this.comment())continue;
      const c=this.c();
      if(c==="'"||c==='"'){this.quoted(c);expr=false;continue;}
      if(c==="`"){this.template(nesting+1);expr=false;continue;}
      if(c==="/"&&expr&&this.regex()){expr=false;continue;}
      if(c==="{"){depth++;this.step();expr=true;continue;}
      if(c==="}"){this.step();if(--depth===0)return true;expr=false;continue;}
      if(!/\s/u.test(c))expr="([=,:;!?&|+-*~".includes(c);
      this.step();
    }
    return false;
  }
  private template(nesting=0):{value:string;literal:boolean}{
    if(nesting>32){this.incomplete=true;this.jump(this.text.length);return {value:"",literal:false};}
    this.step();const start=this.i;let literal=true;
    while(this.i<this.text.length){
      if(this.c()==="`"){const value=this.text.slice(start,this.i);this.step();return {value,literal};}
      if(this.c()==="\\"){literal=false;this.step();if(this.i<this.text.length)this.step();continue;}
      if(this.starts("${")){literal=false;this.step();if(!this.braces(nesting+1))return {value:"",literal:false};continue;}
      this.step();
    }
    this.incomplete=true;return {value:"",literal:false};
  }
  /** Skip a recognized, balanced JSX element/fragment. On failed recognition
   * restore the scan position, e.g. for TypeScript generic syntax. */
  private element():boolean{
    const start=this.i,line=this.line;const tags:string[]=[];let opening=true;
    const fail=()=>{this.jsxExamined+=this.i-start;this.i=start;this.line=line;return false;};
    while(this.i<this.text.length){
      if(tags.length>32||this.jsxExamined+this.i-start>this.text.length*3){
        // Stop the speculative JSX parse from becoming quadratic on a file
        // full of ambiguous TS generic tokens. The remaining file is opaque.
        this.incomplete=true;this.jump(this.text.length);return true;
      }
      if(this.c()==="<"){
        this.step();let closing=false;if(this.c()==="/"){closing=true;this.step();}
        let name="";
        if(this.c()!==">"){
          while(/[A-Za-z0-9_.:$-]/u.test(this.c()))name+=this.step();
          if(!name||name.length>128)return fail();
        }
        let selfClosing=false,ended=false;
        while(this.i<this.text.length){
          const c=this.c();
          if(c==="'"||c==='"'){if(!this.quoted(c).closed)return fail();continue;}
          if(c==="{"){if(!this.braces(0))return fail();continue;}
          if(this.starts("/>")){this.jump(this.i+2);selfClosing=true;ended=true;break;}
          if(c===">"){this.step();ended=true;break;}
          if(c==="<")return fail();
          this.step();
        }
        if(!ended)return fail();
        if(closing){if(tags.pop()!==name)return fail();if(!tags.length)return true;}
        else if(!selfClosing){tags.push(name);opening=false;}
        else if(opening||!tags.length)return true;
      }else if(this.c()==="{"){if(!tags.length||!this.braces(0))return fail();}
      else {if(!tags.length)return fail();this.step();}
    }
    return fail();
  }
  private rustRaw():boolean{
    const match=/^(?:br|r)(#{0,32})"/u.exec(this.text.slice(this.i,this.i+36));if(!match)return false;
    const end='"'+match[1]!;this.jump(this.i+match[0].length);const at=this.text.indexOf(end,this.i);
    this.jump(at<0?this.text.length:at+end.length);return true;
  }
  scan():Token[]{
    while(this.i<this.text.length){
      const c=this.c(),line=this.line;
      if(this.lang==="js"&&this.i===0&&this.starts("#!")){while(this.i<this.text.length&&!/[\r\n]/u.test(this.c()))this.step();continue;}
      if(this.comment(this.lang==="rust"))continue;
      if(/\s/u.test(c)){
        if(this.lang==="python"&&(c==="\n"||c==="\r"&&this.c(1)!=="\n"))this.token("nl","",line);
        this.step();continue;
      }
      if(this.lang==="python"&&c==="\\"&&/[\r\n]/u.test(this.c(1))){this.step();if(this.c()==="\r")this.step();if(this.c()==="\n")this.step();continue;}
      if(this.lang==="rust"&&this.rustRaw()){this.token("opaque","",line);continue;}
      if(c==="'"||c==='"'){
        // Rust lifetime tokens are not char literals unless a closing quote
        // follows a single code point (or an escaped char).
        if(this.lang==="rust"&&c==="'"&&this.c(1)!=="\\"&&this.c(2)!=="'"&&this.c(3)!=="'"){this.step();this.token("p","'",line);continue;}
        const q=this.quoted(c,this.lang==="python"&&this.text.startsWith(c.repeat(3),this.i));
        this.token(q.closed?"str":"opaque",q.value,line,q.escaped);this.lastControl=false;continue;
      }
      if(this.lang==="js"&&c==="`"){const t=this.template();this.token(t.literal?"str":"opaque",t.value,line);this.lastControl=false;continue;}
      if(this.lang==="js"&&c==="/"&&(this.allowRegex()||this.tokens.at(-1)?.value==="}")&&this.regex()){this.token("opaque","",line);this.lastControl=false;continue;}
      if(this.jsx&&c==="<"&&(idStart(this.c(1))||this.c(1)===">")&&this.allowRegex()&&this.element()){
        this.token("opaque","",line);this.lastControl=false;continue;
      }
      if(idStart(this.codePoint())||/[0-9]/u.test(c)){
        const start=this.i;this.jump(this.i+this.codePoint().length);
        while(idPart(this.codePoint()))this.jump(this.i+this.codePoint().length);
        this.token("id",this.text.slice(start,this.i),line);this.lastControl=false;continue;
      }
      const before=this.tokens.at(-1);
      const punct=["===","!==","=>","?.","==","!=","&&","||","??","<=",">=","::","++","--"].find(p=>this.starts(p))??c;
      if(punct==="(")this.parens.push(before?.type==="id"&&["if","while","for","with","switch","catch"].includes(before.value));
      this.lastControl=punct===")"?(this.parens.pop()??false):false;
      this.jump(this.i+punct.length);this.token("p",punct,line);
    }
    return this.tokens;
  }
}
function parseReferences(text:string,file:string):{refs:RawReference[];truncated:boolean}{
  const lang=language(file);if(!lang)return {refs:[],truncated:false};
  const lexer=new Lexer(text,lang,/\.(jsx|tsx)$/iu.test(file)),tokens=lexer.scan(),refs:RawReference[]=[];let truncated=false;
  const add=(kind:Kind,line:number,t:Token|null,unsupported=false)=>{
    if(refs.length>=DEPENDENCY_LIMITS.refsPerFile){truncated=true;return;}
    if(t?.type==="str"&&escapedToken(t)){refs.push({kind,line,specifier:null,unsupported:true});return;}
    refs.push({kind,line,specifier:t?.value??null,...(unsupported?{unsupported:true}:{})});
  };
  const tokenAt=(i:number)=>tokens[i],v=(i:number)=>tokenAt(i)?.value;
  const lit=(i:number)=>tokenAt(i)?.type==="str"?tokenAt(i)!:null;
  if(lang==="js"){
    let braces=0;
    for(let i=0;i<tokens.length&&!truncated;i++){
      const t=tokens[i]!;
      if(t.type==="p"){if(t.value==="{")braces++;if(t.value==="}")braces=Math.max(0,braces-1);continue;}
      if(t.type!=="id"||v(i-1)==="."||v(i-1)==="?."||v(i-1)==="function")continue;
      if(t.value==="import"||t.value==="require"){
        if(v(i+1)==="("){
          // A method declaration require(x) {} is not a call.
          let parens=0,after=-1;
          for(let j=i+1;j<tokens.length&&j<i+160;j++){
            if(tokens[j]?.type==="p"&&v(j)==="(")parens++;
            if(tokens[j]?.type==="p"&&v(j)===")"&&--parens===0){after=j+1;break;}
          }
          if(after>=0&&v(after)==="{")continue;
          // Only an isolated literal argument (possibly followed by import
          // attributes) resolves. Expressions are recorded as dynamic.
          const value=lit(i+2),single=value&&(v(i+3)===")"||t.value==="import"&&v(i+3)===",");
          add(t.value==="import"?"dynamic-import":"require",t.line,single?value:null);continue;
        }
        if(t.value!=="import"||braces!==0||v(i+1)===".")continue;
        if(lit(i+1)){add("import",t.line,lit(i+1));continue;}
        // TS import foo = require("./foo") is handled by require itself.
        for(let j=i+1;j<tokens.length&&j<i+160;j++){
          const next=tokens[j]!;
          if(next.type==="id"&&next.value==="from"&&lit(j+1)){add("import",t.line,lit(j+1));break;}
          if(next.type==="p"&&[";","=","("].includes(next.value)||next.type==="id"&&["import","export","const","let","var","function","class"].includes(next.value))break;
        }
      }else if(t.value==="export"&&braces===0&&["*","{","type"].includes(v(i+1)??"")){
        for(let j=i+1;j<tokens.length&&j<i+160;j++){
          const next=tokens[j]!;
          if(next.type==="id"&&next.value==="from"&&lit(j+1)){add("re-export",t.line,lit(j+1));break;}
          if(next.type==="p"&&[";","=","("].includes(next.value)||next.type==="id"&&["import","export","const","let","var","function","class"].includes(next.value))break;
        }
      }
    }
  }else if(lang==="python"){
    const make=(value:string,line:number):Token=>({type:"str",value,line});
    for(let i=0;i<tokens.length&&!truncated;i++){
      const t=tokens[i]!;if(t.type!=="id"||v(i-1)===".")continue;
      if(t.value==="from"){
        let j=i+1,spec="";while(j<tokens.length&&(tokens[j]!.type==="id"||v(j)===".")){
          if(v(j)==="import")break;spec+=v(j);j++;
        }
        if(!spec||v(j)!=="import")continue;
        if(/^\.+$/u.test(spec)){
          // from . import a, b -- each could denote a local module or attribute.
          j++;let grouped=0;while(j<tokens.length){const n=tokens[j]!;
            if(n.type==="nl"&&!grouped)break;
            if(n.type==="p"&&n.value==="(")grouped++;
            else if(n.type==="p"&&n.value===")"){grouped--;if(grouped<=0)break;}
            else if(n.type==="id"&&n.value!=="as"){if(v(j-1)!=="as")add("python-import",t.line,make(spec+n.value,t.line));}
            else if(n.type==="p"&&n.value==="*"){add("python-import",t.line,make(spec,t.line),true);break;}
            else if(n.type==="p"&&n.value!==",")break;
            j++;
          }
        }else add("python-import",t.line,make(spec,t.line));
        i=Math.max(i,j);
      }else if(t.value==="import"){
        // Absolute imports may be installed modules or project aliases.
        let j=i+1;
        while(j<tokens.length&&tokens[j]?.type==="id"){
          let spec=v(j++)!;while(v(j)==="."&&tokens[j+1]?.type==="id"){spec+="."+v(j+1);j+=2;}
          add("python-import",t.line,make(spec,t.line));
          if(v(j)==="as"&&tokens[j+1]?.type==="id")j+=2;
          if(v(j)!==",")break;j++;
        }
        i=Math.max(i,j-1);
      }
    }
  }else{
    let depth=0,attribute=false,attributeDepth=0,pathOverride=false;
    for(let i=0;i<tokens.length&&!truncated;i++){
      const t=tokens[i]!;
      if(t.type==="p"){
        if(t.value==="{")depth++;else if(t.value==="}")depth=Math.max(0,depth-1);
        if(depth===0&&t.value==="#"&&v(i+1)==="[")attribute=true;
        if(attribute&&t.value==="[")attributeDepth++;
        if(attribute&&t.value==="]"&&--attributeDepth<=0){attribute=false;attributeDepth=0;}
        if(depth===0&&[";","}"].includes(t.value))pathOverride=false;
        continue;
      }
      if(attribute&&t.type==="id"&&t.value==="path")pathOverride=true;
      if(depth===0&&!attribute&&t.type==="id"&&t.value==="mod"&&tokens[i+1]?.type==="id"&&v(i+2)===";")
        add("rust-mod",t.line,{type:"str",value:v(i+1)!,line:t.line},pathOverride);
    }
  }
  return {refs,truncated:truncated||lexer.incomplete};
}

const joinLocal=(from:string,specifier:string)=>path.posix.normalize(path.posix.join(path.posix.dirname(from),specifier)).replace(/\/$/u,"")||".";
function resolveReference(from:string,ref:RawReference,inventory:ReadonlySet<string>):DependencyEdge{
  const base:DependencyEdge={from,line:ref.line,kind:ref.kind,specifier:ref.specifier,resolution:"unresolved"};
  if(ref.unsupported)return {...base,resolution:"unsupported"};
  if(ref.specifier===null)return {...base,resolution:"dynamic"};
  const s=ref.specifier,lang=language(from);let candidates:string[]=[],method="";
  if(lang==="js"){
    // Do not surface URL credentials or opaque alias payloads in result text.
    if(/^[a-z][a-z0-9+.-]*:\/\//iu.test(s)||s.startsWith("data:"))return {...base,specifier:null,resolution:"external",method:"remote literal omitted"};
    if(s.startsWith("/")||s.includes("\\")||s.includes("\0"))return {...base,specifier:null,resolution:"unsafe"};
    if(s!=="."&&s!==".."&&!s.startsWith("./")&&!s.startsWith("../")){
      const visible=/^(?:[A-Za-z_@#][A-Za-z0-9@#._/-]*|node:[a-z_][a-z0-9_/-]*)$/u.test(s);
      return {...base,specifier:visible?s:null,resolution:"external",method:"package or alias not resolved"};
    }
    const local=joinLocal(from,s);
    if(local===".."||local.startsWith("../")||!safePath(local,true))return {...base,specifier:null,resolution:"unsafe"};
    candidates=[local];method="relative file";
    const ext=path.posix.extname(local),fromExt=path.posix.extname(from);
    if(!ext){
      candidates.push(...jsResolution.map(e=>local+e),...jsResolution.map(e=>path.posix.join(local,"index"+e)));method="extension or index candidate";
    }else if([".ts",".tsx",".mts",".cts"].includes(fromExt)){
      const substitutes:Record<string,string[]>={".js":[".ts",".tsx"],".mjs":[".mts"],".cjs":[".cts"]};
      if(substitutes[ext]){candidates.push(...substitutes[ext]!.map(e=>local.slice(0,-ext.length)+e));method="relative file or TypeScript extension substitution";}
    }
  }else if(lang==="python"){
    const m=/^(\.+)([\w.]+)$/u.exec(s);if(!m)return {...base,resolution:"external",method:"absolute Python import not resolved"};
    let dir=path.posix.dirname(from);for(let i=1;i<m[1]!.length;i++)dir=path.posix.dirname(dir);
    // dirname('.') is '.', so explicitly detect excessive parent levels.
    if(m[1]!.length-1>(path.posix.dirname(from)==="."?0:path.posix.dirname(from).split("/").length))return {...base,specifier:null,resolution:"unsafe"};
    const local=path.posix.normalize(path.posix.join(dir,m[2]!.replaceAll(".","/")));
    if(!safePath(local))return {...base,specifier:null,resolution:"unsafe"};
    candidates=[local+".py",local+"/__init__.py"];method="relative Python module candidate";
  }else if(lang==="rust"){
    const stem=path.posix.basename(from,".rs"),dir=path.posix.dirname(from),moduleDir=["lib","main","mod"].includes(stem)?dir:path.posix.join(dir,stem);
    const local=path.posix.join(moduleDir,s);if(!safePath(local))return {...base,specifier:null,resolution:"unsafe"};
    candidates=[local+".rs",local+"/mod.rs"];method="Rust external module candidate";
  }else return base;
  const matches=[...new Set(candidates)].filter(p=>safePath(p)&&inventory.has(p));
  if(matches.length===1)return {...base,resolution:"resolved",to:matches[0]!,method};
  if(matches.length>1)return {...base,resolution:"ambiguous",candidates:matches,method};
  return {...base,method};
}

export class DependencyGraph{
  private cache=new Map<string,Entry>();
  constructor(private readonly workspace:Workspace){}
  async query(request:DependencyQuery,signal?:AbortSignal):Promise<DependencyResult>{
    active(signal);const directory=request.directory??".",direction=request.direction??"both",depth=request.depth??3,limit=request.limit??40,file=request.path;
    if(typeof file!=="string"||!safePath(file)||typeof directory!=="string"||!safePath(directory,true)||directory!=="."&&!file.startsWith(directory+"/")||!["dependencies","dependents","impact","both"].includes(direction)||!Number.isInteger(depth)||depth<1||depth>DEPENDENCY_LIMITS.impactDepth||!Number.isInteger(limit)||limit<1||limit>DEPENDENCY_LIMITS.results)throw Error("Invalid dependency graph query");
    await this.workspace.checked(directory,"directory");await this.workspace.checked(file,"read");
    const stats:DependencyStats={visited:0,files:0,sourceFiles:0,indexed:0,reused:0,read:0,bytesRead:0,skipped:0,references:0,resolved:0,truncated:false};
    const inventory=new Map<string,{identity:string;size:number}>(),queue=[directory];let pathBytes=0;
    for(let i=0;i<queue.length;i++){
      active(signal);
      if(stats.files>=DEPENDENCY_LIMITS.files||stats.visited>=DEPENDENCY_LIMITS.entries){stats.truncated=true;break;}
      const dir=queue[i]!,children:{relative:string;directory:boolean}[]=[];
      try{
        const checked=await this.workspace.checked(dir,"directory");
        for await(const entry of await opendir(checked.absolute)){
          active(signal);if(stats.visited>=DEPENDENCY_LIMITS.entries){stats.truncated=true;break;}
          stats.visited++;
          const relative=dir==="."?entry.name:dir+"/"+entry.name;
          if(!safePath(relative)||entry.isSymbolicLink()||!(entry.isDirectory()||entry.isFile())){stats.skipped++;continue;}
          children.push({relative,directory:entry.isDirectory()});
        }
      }catch(e){active(signal);if(dir===directory)throw e;stats.skipped++;stats.truncated=true;continue;}
      children.sort((a,b)=>compare(a.relative,b.relative));
      for(const child of children){
        active(signal);const relative=child.relative;
        if(child.directory){if(relative.split("/").length<DEPENDENCY_LIMITS.depth&&queue.length<DEPENDENCY_LIMITS.directories)queue.push(relative);else stats.truncated=true;continue;}
        if(stats.files>=DEPENDENCY_LIMITS.files||pathBytes+byteLength(relative)>DEPENDENCY_LIMITS.pathBytes){stats.truncated=true;break;}
        try{
          const checked=await this.workspace.checked(relative,"read"),st=await lstat(checked.absolute,{bigint:true});
          if(!st.isFile()||st.nlink!==1n||st.size>BigInt(Number.MAX_SAFE_INTEGER)){stats.skipped++;stats.truncated=true;continue;}
          inventory.set(relative,{identity:identity(st),size:Number(st.size)});stats.files++;pathBytes+=byteLength(relative);
        }catch{active(signal);stats.skipped++;stats.truncated=true;}
      }
    }
    if(!inventory.has(file))throw Error("Target file was outside the safe bounded inventory; narrow the directory");
    // Re-resolve every cached literal against the current inventory so new,
    // removed or renamed target files invalidate edges even when source didn't change.
    const next=new Map<string,Entry>(),names=new Set(inventory.keys()),forward=new Map<string,DependencyEdge[]>(),reverse=new Map<string,DependencyEdge[]>();
    const sources=[...inventory.keys()].filter(p=>language(p)).sort((a,b)=>a===file?-1:b===file?1:compare(a,b));stats.sourceFiles=sources.length;
    let readBudget=0;
    for(const source of sources){
      active(signal);const metadata=inventory.get(source)!;
      if(metadata.size>DEPENDENCY_LIMITS.fileBytes){stats.skipped++;stats.truncated=true;continue;}
      let entry=this.cache.get(source);
      if(entry?.identity===metadata.identity)stats.reused++;
      else {
        if(readBudget+metadata.size>DEPENDENCY_LIMITS.readBytes){stats.skipped++;stats.truncated=true;continue;}
        readBudget+=metadata.size;
        try{
          const checked=await this.workspace.checked(source,"read"),st=await lstat(checked.absolute,{bigint:true});
          if(identity(st)!==metadata.identity){stats.skipped++;stats.truncated=true;continue;}
          const text=await this.workspace.read(source,metadata.size);stats.read++;stats.bytesRead+=byteLength(text);
          const after=await lstat(checked.absolute,{bigint:true});if(identity(after)!==metadata.identity){stats.skipped++;stats.truncated=true;continue;}
          const parsed=parseReferences(text,source);entry={identity:metadata.identity,refs:parsed.refs,truncated:parsed.truncated};
        }catch{active(signal);stats.skipped++;stats.truncated=true;continue;}
      }
      const refs=entry.refs.slice(0,DEPENDENCY_LIMITS.refsTotal-stats.references);
      if(entry.truncated||refs.length!==entry.refs.length)stats.truncated=true;
      if(refs.length===entry.refs.length)next.set(source,entry);
      stats.indexed++;stats.references+=refs.length;
      const edges=refs.map(r=>resolveReference(source,r,names));forward.set(source,edges);
      for(const edge of edges)if(edge.resolution==="resolved"&&edge.to){stats.resolved++;const list=reverse.get(edge.to)??[];list.push(edge);reverse.set(edge.to,list);}
    }
    active(signal);this.cache=next;
    const result:DependencyResult={path:file,directory,coverage:"bounded lexical JavaScript/TypeScript, Python relative imports and Rust top-level modules",dependencies:[],dependents:[],impact:[],stats,truncated:stats.truncated};
    let count=0,bytes=0;
    const add=<T>(dest:T[],item:T)=>{const size=byteLength(JSON.stringify(item))+1;if(count>=limit||bytes+size>DEPENDENCY_LIMITS.outputBytes){result.truncated=true;return false;}dest.push(item);count++;bytes+=size;return true;};
    if(direction==="dependencies"||direction==="both")for(const edge of forward.get(file)??[])if(!add(result.dependencies,edge))break;
    if(direction==="dependents"||direction==="both")for(const edge of reverse.get(file)??[])if(!add(result.dependents,edge))break;
    if(direction==="impact"){
      const seen=new Set([file]),pending=[{path:file,depth:0}];
      outer:for(let i=0;i<pending.length;i++){
        const node=pending[i]!;
        if(node.depth>=depth)continue;
        for(const edge of reverse.get(node.path)??[]){
          if(seen.has(edge.from))continue;seen.add(edge.from);const item={path:edge.from,depth:node.depth+1,via:edge};
          if(!add(result.impact,item))break outer;pending.push(item);
        }
      }
    }
    return result;
  }
}
const graphs=new WeakMap<Workspace,DependencyGraph>();
export const dependencySchemas:ToolSchema[]=[{name:"repository_dependencies",description:"Find locally resolved lexical imports/re-exports/require references, reverse dependents and bounded change impact. Source paths and literal references require approval. Not an AST, package resolver or call graph.",parameters:{type:"object",properties:{path:{type:"string",description:"Specific safe workspace-relative target file"},directory:{type:"string",description:"Optional bounded containing directory; default workspace"},direction:{type:"string",enum:["dependencies","dependents","impact","both"]},depth:{type:"integer",minimum:1,maximum:4},limit:{type:"integer",minimum:1,maximum:100}},required:["path"],additionalProperties:false}}];
type Result={status:"ok"|"denied"|"error"|"cancelled";content:string};
export async function invokeDependencies(workspace:Workspace,call:ToolCall,approve:Approve,redact:(s:string)=>string,signal?:AbortSignal,onPhase:(phase:"awaiting_approval"|"running",detail:string)=>void=()=>{}):Promise<Result>{
  try{
    active(signal);if(call.name!=="repository_dependencies"||byteLength(call.arguments)>LIMITS.promptBytes)throw Error("Invalid dependency tool");
    const a=asObject(JSON.parse(call.arguments)),p=a.path,d=a.directory??".",direction=a.direction??"both",depth=a.depth??3,limit=a.limit??40;
    if(Object.keys(a).some(k=>!["path","directory","direction","depth","limit"].includes(k))||typeof p!=="string"||!safePath(p)||typeof d!=="string"||!safePath(d,true)||d!=="."&&!p.startsWith(d+"/")||typeof direction!=="string"||!["dependencies","dependents","impact","both"].includes(direction)||typeof depth!=="number"||!Number.isInteger(depth)||depth<1||depth>4||typeof limit!=="number"||!Number.isInteger(limit)||limit<1||limit>100)throw Error("Invalid dependency query");
    await workspace.checked(d,"directory");await workspace.checked(p,"read");
    onPhase("awaiting_approval","Repository dependencies");
    const yes=await approve({title:"Repository dependencies",detail:"Target: "+p+"\nScope: "+d+"\nInspect up to "+DEPENDENCY_LIMITS.files+" project paths and "+DEPENDENCY_LIMITS.readBytes+" source bytes. Literal references, filenames and line numbers will be sent to the configured model.",risk:"read"},signal);
    active(signal);if(!yes)return {status:"denied",content:"Dependency graph denied. Do not retry or bypass."};
    onPhase("running","Indexing lexical references");
    let graph=graphs.get(workspace);if(!graph){graph=new DependencyGraph(workspace);graphs.set(workspace,graph);}
    const result=await graph.query({path:p,directory:d,direction:direction as NonNullable<DependencyQuery["direction"]>,depth,limit},signal);
    const content=redact(JSON.stringify(result));
    if(byteLength(content)>LIMITS.toolOutputBytes)throw Error("Dependency result exceeds display bounds; request fewer references");
    return {status:"ok",content};
  }catch(e){return {status:signal?.aborted?"cancelled":"error",content:redact(safeTerminal(e instanceof Error?e.message:"Dependency graph failed")).slice(0,2000)};}
}
