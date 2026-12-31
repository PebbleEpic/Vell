/** One sizing contract for chat, sidebar, and keyboard-only navigation. */
export function chatLayout(columns:number,rows:number,sidebarEnabled:boolean,approval:boolean){
 const total=Math.max(0,Math.floor(columns));
 const outer=total>65?2:0;
 const inner=Math.max(0,total-outer);
 const sidebar=sidebarEnabled&&!approval&&rows>=27&&inner>=114?Math.min(36,Math.max(30,Math.floor(inner*.25))):0;
 const gap=sidebar?2:0;
 return {outer,inner,sidebar,gap,main:inner-sidebar-gap};
}
export type LeaderAction="toggle-sidebar"|"theme"|"commands"|"sessions"|"new-draft"|"files"|"context"|"tools";
const LEADER_ACTIONS:Readonly<Record<string,LeaderAction>>=Object.freeze({
 b:"toggle-sidebar",t:"theme",p:"commands",l:"sessions",n:"new-draft",f:"files",k:"context",o:"tools"
});
export function leaderAction(input:string):LeaderAction|undefined{
 return /^[a-zA-Z]$/u.test(input)?LEADER_ACTIONS[input.toLowerCase()]:undefined;
}
export const LEADER_HINT="Ctrl+X · B sidebar · P commands · T theme · L sessions · N new";
