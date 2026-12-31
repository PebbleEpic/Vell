import {stripVTControlCharacters} from "node:util";
import {safeTerminal} from "@vell/engine/core/limits";
import type {ContextSnapshot} from "@vell/engine/core/token-context";
import {toolLabel} from "@vell/engine/ui/tool-presentation";
import {displayLabel} from "./source-bridge.js";
import {compactNumber,gauge,safeNotice} from "./ui-model.js";

/** Deliberately no arguments, provider output, prompts, costs or storage IDs.
 * Only observed presentation metadata can flow into this projection. */
export interface SessionSidebarProps {
  width:number;
  height:number;
  title?:string;
  workspace:string;
  branch?:string|null;
  provider:string;
  model?:string;
  mode:string;
  managed?:boolean;
  snapshot?:ContextSnapshot|null;
  reportedUsage?:{input:number;output:number;scope?:"last"|"session"}|null;
  activity?:string|null;
  lines:readonly {kind:string;title?:string;name?:string;phase?:string;id?:string}[];
}

export type RailTone="heading"|"title"|"body"|"muted"|"warning"|"space";
export interface RailRow {key:string;text:string;tone:RailTone}
interface Item extends RailRow {priority:number}
interface Group {key:string;heading:string;items:Item[];selected:Set<Item>}
const item=(key:string,text:string,tone:RailTone,priority:number):Item=>({key,text,tone,priority});
const group=(key:string,heading:string,items:Item[]):Group=>({key,heading,items,selected:new Set()});
const validCount=(n:unknown):n is number=>typeof n==="number"&&Number.isSafeInteger(n)&&n>=0;
const dimension=(n:number,ceiling:number)=>Number.isFinite(n)?Math.min(ceiling,Math.max(0,Math.floor(n))):0;

function label(s:string|null|undefined):string{
  if(!s)return "";
  // Bound even an untrusted provider label before grapheme segmentation. Remove
  // complete escape sequences *before* stripping individual control characters.
  const raw=s.slice(0,1024);
  return safeNotice(safeTerminal(stripVTControlCharacters(raw)).split(/[\n\r\u2028\u2029]/u,1)[0]!)
    .replace(/\s+/gu," ").trim();
}

function workspaceLabel(root:string):string{
  const value=label(root);
  if(/^[A-Za-z]:[\\/]*$/u.test(value))return value.slice(0,2)+"\\";
  const stripped=value.replace(/[\\/]+$/u,"");
  if(!stripped)return value?"/":"";
  return stripped.split(/[\\/]/u).at(-1)??"";
}

const phaseNames:Readonly<Record<string,string>>={
  proposed:"queued",queued:"queued",running:"running",awaiting_approval:"awaiting approval",done:"done",
  completed:"done",ok:"done",historical:"saved result",denied:"denied",failed:"failed",error:"failed",
  cancelled:"cancelled",blocked:"blocked","timed-out":"timed out",
};
function phaseText(phase?:string):string{
  return phase&&Object.hasOwn(phaseNames,phase)?phaseNames[phase]!:"status unknown";
}
function workerLabel(title?:string):string{
  const name=label(title);
  const [role,job]=name.split(" · ",2);
  // Swarm UI already publishes these friendly numbered worker identifiers.
  // Do not print arbitrary internal IDs (including native call/session IDs).
  const worker=/^(claude|opencode|codex)-([1-9]\d?)$/iu.exec(job??"");
  if(worker){
    const names={claude:"Claude",opencode:"OpenCode",codex:"Codex"};
    return names[worker[1]!.toLowerCase() as keyof typeof names]+" "+worker[2];
  }
  return role&&!role.includes("[saved session]")?role.charAt(0).toUpperCase()+role.slice(1):"Worker";
}

function eventGroups(lines:SessionSidebarProps["lines"],activity:string):Group[]{
  const toolSeen=new Set<string>(),jobSeen=new Set<string>();
  let tools=0,lastTool="",lastToolPhase:string|undefined;
  const workers:{name:string;phase:string;live:boolean}[]=[];
  // Feed updates may revise the same row or append a new event with the same
  // ID. Latest occurrence wins; never count a worker update as a new worker.
  // The parent retains 200 rows, also cap the cost when embedded elsewhere.
  for(let i=lines.length-1;i>=Math.max(0,lines.length-200);i--){
    const row=lines[i]!;
    if(row.kind==="tool"){
      if(row.id&&toolSeen.has(row.id))continue;
      if(row.id)toolSeen.add(row.id);
      ++tools;
      if(!lastTool){
        lastTool=label(row.title)||(row.name?label(toolLabel(label(row.name))):"")||"Tool";
        lastToolPhase=row.phase;
      }
    }else if(row.kind==="job"){
      if(row.id&&jobSeen.has(row.id))continue;
      if(row.id)jobSeen.add(row.id);
      workers.push({name:workerLabel(row.title),phase:phaseText(row.phase),live:["running","queued"].includes(row.phase??"")});
    }
  }
  const groups=[group("activity","Activity",[
    item("state",activity||"Idle",activity?"body":"muted",activity?3:14),
    ...(lastTool?[item("last-tool",lastTool+" · "+phaseText(lastToolPhase),"body",18),
      item("tool-count",tools+" tool"+(tools===1?"":"s")+" in view","muted",26)]:[]),
  ])];
  if(workers.length){
    // Stable partition prioritizes live workers without implying unfinished
    // work passed. Others stay in reverse feed order. Never sum across sessions.
    const ordered=[...workers.filter(w=>w.live),...workers.filter(w=>!w.live)];
    const entries=ordered.slice(0,3).map((w,i)=>item("worker-"+i,w.name+" · "+w.phase,"body",i===0?(w.live?5:15):20+i));
    if(workers.length>3)entries.push(item("more-workers","+"+(workers.length-3)+" more in view","muted",27));
    groups.push(group("workers","Workers",entries));
  }
  return groups;
}

function contextRows(p:SessionSidebarProps):Item[]{
  const rows:Item[]=[],s=p.snapshot;
  if(p.managed){
    rows.push(item("window","Managed by "+(label(p.provider)||"the app"),"body",6));
  }else if(s&&validCount(s.used)){
    const hasWindow=validCount(s.limit)&&s.limit>0;
    const indicator=hasWindow?gauge(s.utilization):null;
    const tokens="≈"+compactNumber(s.used)+(hasWindow?" / "+compactNumber(s.limit):" tokens");
    rows.push(item("window",tokens+(indicator?.bar?" · "+indicator.label:""),indicator?.warning?"warning":"body",6));
    rows.push(item("source",s.source==="tokenizer"?"Tokenizer + estimated framing":"Estimated token count","muted",9));
    if(!hasWindow)rows.push(item("unknown-window","Window not reported","muted",15));
  }else{
    rows.push(item("no-window","No active token estimate","muted",12));
  }
  // Estimate and provider-reported usage are different quantities. A managed
  // adapter's snapshot must never leak into either line on a provider switch.
  const receipt=p.reportedUsage??(!p.managed&&s?{input:s.reportedInput,output:s.reportedOutput,scope:"last"}:undefined);
  if(receipt){
    const values=[validCount(receipt.input)?compactNumber(receipt.input)+" in":"",
      validCount(receipt.output)?compactNumber(receipt.output)+" out":""].filter(Boolean);
    if(values.length)rows.push(item("receipt",(receipt.scope==="session"?"Session report: ":"Last report: ")+values.join(" · "),"muted",12));
  }
  return rows;
}

/** A rail is metadata, not another scroll region. Admit content by utility,
 * render it in stable reading order, and never strand a heading at the bottom. */
export function sessionSidebarRows(p:SessionSidebarProps):RailRow[]{
  const width=dimension(p.width,400)-4;
  const height=dimension(p.height,160);
  if(width<1||height<1)return [];
  const title=label(p.title)||"Untitled session";
  const providerMode=[label(p.provider),label(p.mode)].filter(Boolean).join(" · ");
  const model=label(p.model),project=workspaceLabel(p.workspace),branch=label(p.branch);
  const groups:Group[]=[
    group("session","Session",[item("title",title,"title",0),
      ...(providerMode?[item("provider-mode",providerMode,"body",1)]:[]),
      ...(model?[item("model",model,"muted",8)]:[])]),
    group("context","Context",contextRows(p)),
    ...eventGroups(p.lines,label(p.activity)),
    group("project","Workspace",[
      ...(project?[item("workspace",project,"body",4)]:[]),
      ...(branch?[item("branch","Branch · "+branch,"muted",13)]:[]),
    ]),
    group("keys","Shortcuts",[
      item("sessions-shortcut","Ctrl+S  sessions","muted",35),
      item("context-shortcut","Ctrl+K  context","muted",36),
    ]),
  ];
  if(height===1)return [{key:"title",text:displayLabel(title,width),tone:"title"}];
  const gap=height>=14?1:0;
  let left=height,groupCount=0;
  const queue=groups.flatMap(g=>g.items.map(candidate=>({g,candidate})))
    .sort((a,b)=>a.candidate.priority-b.candidate.priority);
  for(const {g,candidate} of queue){
    const first=!g.selected.size,cost=first?2+(groupCount?gap:0):1;
    if(cost>left)continue;
    g.selected.add(candidate);left-=cost;if(first)groupCount++;
  }
  const rows:RailRow[]=[];
  for(const g of groups){
    if(!g.selected.size)continue;
    if(rows.length&&gap)rows.push({key:g.key+"-space",text:"",tone:"space"});
    rows.push({key:g.key+"-head",text:displayLabel(g.heading,width),tone:"heading"});
    for(const r of g.items)if(g.selected.has(r))rows.push({key:r.key,text:displayLabel(r.text,width),tone:r.tone});
  }
  return rows;
}
