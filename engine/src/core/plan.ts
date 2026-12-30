import {asObject,byteLength} from "./limits.js";
export type PlanItem={id:string;title:string;status:"pending"|"active"|"done"|"blocked"};
export function parsePlan(value:unknown):PlanItem[]{
  if(!Array.isArray(value)||value.length>20)throw Error("Plan must have 0–20 items");
  const ids=new Set<string>();let active=0;
  return value.map(x=>{
    const v=asObject(x);
    if(typeof v.id!=="string"||!v.id||v.id.length>40||ids.has(v.id)||typeof v.title!=="string"||!v.title.trim()||byteLength(v.title)>240||!["pending","active","done","blocked"].includes(String(v.status)))throw Error("Invalid plan item");
    ids.add(v.id);if(v.status==="active"&&++active>1)throw Error("Only one task may be active");
    return {id:v.id,title:v.title,status:v.status as PlanItem["status"]};
  });
}
export function formatPlan(plan:PlanItem[]):string{
  if(!plan.length)return "No agent plan yet.";
  return "Agent-reported plan (not independent evidence):\n"+plan.map(p=>"  "+({pending:"○",active:"◐",done:"●",blocked:"×"}[p.status])+" "+p.title+"  ["+p.status+"]").join("\n");
}
