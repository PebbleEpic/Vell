import type {Workspace} from "../tools/workspace.js";
import {safeTerminal} from "../core/limits.js";
import {MemoryStore} from "../memory/store.js";
import {MEMORY_KINDS,MEMORY_LIMITS,integer,validateKind,validId,validateInput,cleanText,validateTags,type Entry} from "../memory/types.js";
import {MemoryIndex,memoryDocument,type SearchHit,type SearchOptions} from "../memory/search.js";
import {buildMemoryRecall,captureSessionMessage,sessionCorpus} from "../memory/recall.js";

export interface MemoryUI{info(message:string):void}
export const MEMORY_HELP=`vell memory list|add|show|edit|remove|search|sessions|recall|capture|status|unlock
  vell memory list [limit]
  vell memory add <kind> <title> <text> [tag...]
  vell memory show <id>
  vell memory edit <id> <revision> <kind> <title> <text> [tag...]
  vell memory remove <id> <revision>
  vell memory search <query> [limit] [kind=...] [tag=...]
  vell memory sessions <query> [limit]
  vell memory recall <query> [limit] [sessions]
  vell memory capture <session-id> <message-index> <kind> <title> [tag...]
  vell memory status
  vell memory unlock <stale-lock-token>
Kinds: ${MEMORY_KINDS.join(", ")}.
Quote text, titles and multi-word searches. IDs and revisions appear in show/list/search.
Memory is local to this workspace. Nothing is added to prompts or sent to providers automatically.
Session search excludes tools, system instructions and synthetic reference blocks; capture is explicit.
Recall prints a bounded reference preview; it does not send or attach it.
--no-save disables all persistent memory operations.`;
function usage():never{throw Error(MEMORY_HELP);}
function decimal(value:string|undefined,max:number,min=1):number{
  if(!value||!/^\d{1,16}$/u.test(value))throw Error("Expected a decimal integer");
  return integer(Number(value),min,max,"memory number");
}
function parseSearch(args:string[],filters:boolean):{query:string;options:SearchOptions}{
  if(!args[0])usage();
  const query=cleanText(args[0],MEMORY_LIMITS.queryBytes,"memory query"),options:SearchOptions={};
  for(const arg of args.slice(1)){
    if(/^\d+$/u.test(arg)&&options.limit===undefined)options.limit=decimal(arg,MEMORY_LIMITS.results);
    else if(filters&&arg.startsWith("kind=")&&options.kind===undefined)options.kind=validateKind(arg.slice(5));
    else if(filters&&arg.startsWith("tag=")&&options.tag===undefined)options.tag=validateTags([arg.slice(4)])[0]!;
    else usage();
  }
  return {query,options};
}
/** Validate shape before storage access, also useful in the lazy launcher. */
export function validateMemoryArguments(values:string[]):void{
  const [action="list",...args]=values;
  switch(action){
    case "help":case "status":if(args.length)usage();break;
    case "list":if(args.length>1)usage();if(args.length)decimal(args[0],MEMORY_LIMITS.results);break;
    case "show":case "unlock":if(args.length!==1)usage();validId(args[0]);break;
    case "remove":if(args.length!==2)usage();validId(args[0]);decimal(args[1],Number.MAX_SAFE_INTEGER);break;
    case "add":
      if(args.length<3)usage();
      validateInput({kind:args[0],title:args[1],text:args[2],tags:args.slice(3)});break;
    case "edit":
      if(args.length<5)usage();
      validId(args[0]);decimal(args[1],Number.MAX_SAFE_INTEGER);
      validateInput({kind:args[2],title:args[3],text:args[4],tags:args.slice(5)});break;
    case "search":parseSearch(args,true);break;
    case "sessions":parseSearch(args,false);break;
    case "recall":{
      if(!args[0]||args.length>3)usage();
      const rest=args.slice(1);if(rest.filter(a=>a==="sessions").length>1)usage();
      parseSearch([args[0],...rest.filter(a=>a!=="sessions")],false);break;
    }
    case "capture":
      if(args.length<4)usage();
      validId(args[0]);decimal(args[1],4095);
      validateKind(args[2]);cleanText(args[3],MEMORY_LIMITS.titleBytes,"memory title");validateTags(args.slice(4));break;
    default:usage();
  }
}
function entryLine(e:Entry):string{
  return e.kind+" · "+e.title+"\n  "+e.id+" · revision "+e.revision+
    (e.tags.length?" · "+e.tags.map(t=>"#"+t).join(" "):"");
}
function entryDetails(e:Entry):string{
  return entryLine(e)+"\n  Updated "+e.updated+" · "+(e.origin.type==="user"?"user-authored":
    "captured "+e.origin.role+" message "+e.origin.id+":"+e.origin.index+" · SHA-256 "+e.origin.digest)+"\n\n"+e.text;
}
function describeHit(h:SearchHit):string{
  const source=h.source.type==="memory"?h.source.kind+" · "+h.source.id+" · revision "+h.source.revision:
    h.source.role+" · "+h.source.id+":"+h.source.index;
  return h.title+"\n  "+source+(h.tags.length?" · "+h.tags.map(t=>"#"+t).join(" "):"")+"\n  "+
    (h.excerpt.leadingOmitted?"[…] ":"")+h.excerpt.text+(h.excerpt.trailingOmitted?" […]":"");
}
function hitText(hits:SearchHit[],scope:string,truncated=false):string{
  return (hits.length?hits.length+" "+scope+" result(s)":"No "+scope+" matches")+
    (truncated?" · search corpus was bounded; older or excess text may be omitted.":"")+
    (hits.length?"\n\n"+hits.map(describeHit).join("\n\n"):"");
}
export async function runMemoryCommand(values:string[],ui:MemoryUI,workspace:Workspace,save:boolean):Promise<number>{
  validateMemoryArguments(values);
  const [action="list",...args]=values,print=(s:string)=>ui.info(safeTerminal(s).replace(/[\p{Cf}\p{Zl}\p{Zp}]/gu,""));
  if(action==="help"){print(MEMORY_HELP);return 0;}
  if(!save)throw Error("Persistent project memory is disabled by --no-save; no memory was accessed");
  const store=await MemoryStore.open(workspace);
  if(action==="status"){
    const s=await store.status(),orphans=await store.orphanedTempFiles();
    print("Project memory · "+s.entries+"/"+MEMORY_LIMITS.entries+" entries · "+s.storageBytes+" bytes · revision "+s.revision+
      "\nLocal state: "+store.directory+"\n"+(s.lease?"Writer PID "+s.lease.pid+" · "+s.lease.at+" · recovery token "+s.lease.token:"No active memory lease")+
      (orphans.length?"\n"+orphans.length+" uncommitted temporary file(s); ignored by the reader.":""));
  }else if(action==="unlock"){
    await store.recoverLock(args[0]!);print("Confirmed stopped writer's lease removed. No interrupted writes replayed.");
  }else if(action==="list"){
    const s=await store.snapshot(),limit=args.length?decimal(args[0],MEMORY_LIMITS.results):20;
    const entries=s.entries.sort((a,b)=>b.updated.localeCompare(a.updated)||a.id.localeCompare(b.id));
    print(entries.length?entries.length+" saved entries · showing "+Math.min(entries.length,limit)+"\n\n"+entries.slice(0,limit).map(entryLine).join("\n\n"):
      "No project memory yet. Save an explicit decision with vell memory add decision \"Title\" \"Text\".");
  }else if(action==="show"){
    print(entryDetails(await store.get(args[0]!)));
  }else if(action==="add"){
    const entry=await store.add({kind:validateKind(args[0]),title:args[1]!,text:args[2]!,tags:validateTags(args.slice(3))});
    print("Memory saved locally.\n"+entryLine(entry));
  }else if(action==="edit"){
    const entry=await store.edit(args[0]!,decimal(args[1],Number.MAX_SAFE_INTEGER),
      {kind:validateKind(args[2]),title:args[3]!,text:args[4]!,tags:validateTags(args.slice(5))});
    print("Memory updated locally.\n"+entryLine(entry));
  }else if(action==="remove"){
    const entry=await store.remove(args[0]!,decimal(args[1],Number.MAX_SAFE_INTEGER));
    print("Memory removed: "+entry.title+". Other session history is unchanged.");
  }else if(action==="capture"){
    const entry=await captureSessionMessage(store,args[0]!,decimal(args[1],4095),
      {kind:validateKind(args[2]),title:args[3]!,tags:validateTags(args.slice(4))});
    print("Exact session message captured locally.\n"+entryLine(entry));
  }else if(action==="search"){
    const {query,options}=parseSearch(args,true),snapshot=await store.snapshot();
    print(hitText(new MemoryIndex(snapshot.entries.map(memoryDocument)).search(query,options),"memory"));
  }else if(action==="sessions"){
    const {query,options}=parseSearch(args,false),corpus=await sessionCorpus(workspace);
    print(hitText(new MemoryIndex(corpus.documents).search(query,options),"session",corpus.truncated)+
      "\nIndexed "+corpus.documents.length+" messages; system, tool, synthetic and duplicate content excluded.");
  }else if(action==="recall"){
    const {query,options}=parseSearch([args[0]!,...args.slice(1).filter(v=>v!=="sessions")],false);
    const recalled=await buildMemoryRecall(workspace,query,{...options,includeSessions:args.includes("sessions")});
    print("Local preview · "+recalled.included+" selected · "+recalled.omitted+" excluded by byte budget"+
      (recalled.truncated?" · bounded recall":"")+"\nNothing was sent to any provider. Inspect before explicitly attaching.\n\n"+recalled.text);
  }else usage();
  return 0;
}
