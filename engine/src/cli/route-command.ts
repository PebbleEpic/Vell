import type {Approve,Emit} from "../core/types.js";
import type {Workspace} from "../tools/workspace.js";
import {safeTerminal} from "../core/limits.js";
import {RouteStore} from "../routes/store.js";
import {importRouteSet,parseRouteJson,selectRoute,routeName,ROUTE_CONFIG_BYTES,type RouteProfile} from "../routes/profiles.js";
import {runRoute,type RouteRunReport} from "../routes/runtime.js";

export interface RouteUI{interactive:boolean;info(text:string):void;approve:Approve;event:Emit;setAbort?(controller:AbortController|undefined):void}
export const ROUTE_HELP="vell route list | show PROFILE | import PROJECT_RELATIVE_JSON | remove PROFILE | run PROFILE OBJECTIVE\nExplicit native routes with independent reviewed turns. No automatic rules, fallback, handoff, or paid benchmark.";
function formatProfile(p:RouteProfile):string {
 return safeTerminal([
  p.name+" · "+p.role+" · "+p.mode,
  "Model: "+p.identity.provider+"/"+p.identity.model+" · effort "+p.effort,
  "Endpoint identity: "+p.identity.endpointIdentity.slice(0,16)+"… (resolved against live provider config when run)",
  "Budgets: "+JSON.stringify(p.budget),
  p.pricing?"Pricing: user-declared "+JSON.stringify(p.pricing):"Pricing unknown; no billing estimate."
 ].join("\n"));
}
export function formatRouteReport(r:RouteRunReport):string{
 return safeTerminal([
  "Route "+r.profile+" · "+(r.result.ok?"completed":"stopped")+" · "+r.provider+"/"+r.model,
  r.catalogueRequests+" exact catalogue check(s) · "+r.requests+" inference request(s) · "+r.elapsedMs+"ms",
  r.usageComplete?"Reported tokens: "+r.reportedInputTokens+" input / "+r.reportedOutputTokens+" output":"Partial usage only: "+r.reportedInputTokens+" input / "+r.reportedOutputTokens+" output from "+r.usageReports+"/"+r.requests+" requests",
  r.maxObservedContext?"Largest locally measured request context: "+r.maxObservedContext.tokens+" ("+r.maxObservedContext.source+")":"No inference request admitted",
  r.estimatedCostMicrousd===null?"Estimated cost unavailable":"User-declared cost estimate: "+r.estimatedCostMicrousd+" USD millionths; not a provider bill.",
  "Tool outcomes: "+JSON.stringify(r.result.toolOutcomes),
  ...(r.result.reason?[r.result.reason]:[]),
  "No automatic retry, provider or session handoff. Already-approved effects are not automatically undone."
 ].join("\n"));
}
export async function runRouteCommand(values:string[],ui:RouteUI,workspace:Workspace,save=true):Promise<number>{
 const [action,...args]=values;
 if(!action||action==="help"){if(args.length)throw Error(ROUTE_HELP);ui.info(ROUTE_HELP);return 0;}
 if(!["list","show","import","remove","run"].includes(action)||
    (action==="list"?args.length!==0:action==="run"?args.length<2:args.length!==1))throw Error(ROUTE_HELP);
 const store=await RouteStore.open(workspace.root);
 const snapshot=await store.read();
 if(action==="list"){
  ui.info(snapshot.set.profiles.length?snapshot.set.profiles.map(p=>p.name+" · "+p.role+" · "+p.mode+" · "+p.identity.provider+"/"+p.identity.model).join("\n"):"No configured routes. Use vell route import with a local declarative JSON profile set.");
  return 0;
 }
 if(action==="show"){ui.info(formatProfile(selectRoute(snapshot.set,args[0]!)));return 0;}
 if(!ui.interactive)throw Error("Route configuration or inference requires an interactive approval terminal");
 if(action==="import"||action==="remove"){
  if(!save)throw Error("Route configuration changes are unavailable with --no-save");
  const removed=action==="remove"?selectRoute(snapshot.set,routeName(args[0])):undefined;
  const next=removed?{version:1 as const,profiles:snapshot.set.profiles.filter(p=>p.name!==removed.name)}:
   importRouteSet(parseRouteJson(await workspace.read(args[0]!,ROUTE_CONFIG_BYTES)));
  const preview=action==="remove"?"Remove "+routeName(args[0])+" from this project.":next.profiles.map(formatProfile).join("\n\n");
  if(!await ui.approve({title:action==="import"?"Replace project routes":"Remove project route",detail:preview+"\nOnly local profile metadata changes. No provider requests are sent; credentials are not saved.",risk:"write"}))return 1;
  await store.replace(next,snapshot.revision);
  ui.info("Saved "+next.profiles.length+" route profile(s).");return 0;
 }
 const profile=selectRoute(snapshot.set,args[0]!);
 const controller=new AbortController(),cancel=()=>controller.abort();
 process.once("SIGINT",cancel);ui.setAbort?.(controller);
 try{
  const report=await runRoute({profile,workspace,objective:args.slice(1).join(" "),approve:ui.approve,emit:ui.event,signal:controller.signal});
  if(!report){ui.info("Route denied or cancelled before provider requests.");return 1;}
  ui.info(formatRouteReport(report));return report.result.ok?0:1;
 }finally{ui.setAbort?.(undefined);process.removeListener("SIGINT",cancel);}
}
