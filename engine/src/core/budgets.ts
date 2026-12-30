import {LIMITS} from "./limits.js";
export type TurnBudget={maxSteps:number;maxCalls:number;maxReportedTokens:number;maxWallMs:number};
export function turnBudget(env:NodeJS.ProcessEnv=process.env):TurnBudget{
  function number(key:string,fallback:number,min:number,max:number){
    const raw=env[key];if(raw===undefined)return fallback;
    if(!/^\d+$/u.test(raw)||!Number.isSafeInteger(Number(raw))||Number(raw)<min||Number(raw)>max)throw Error("Invalid "+key+" (range "+min+"–"+max+")");
    return Number(raw);
  }
  return {maxSteps:number("VELL_MAX_STEPS",LIMITS.maxSteps,1,64),maxCalls:number("VELL_MAX_CALLS",48,1,256),
    maxReportedTokens:number("VELL_MAX_REPORTED_TOKENS",100000,1,2000000),maxWallMs:number("VELL_MAX_WALL_MS",300000,1000,3600000)};
}
export function canonicalArguments(value:unknown):string{
  if(Array.isArray(value))return "["+value.map(canonicalArguments).join(",")+"]";
  if(value&&typeof value==="object"){
    const v=value as Record<string,unknown>;return "{"+Object.keys(v).sort().map(k=>JSON.stringify(k)+":"+canonicalArguments(v[k])).join(",")+"}";
  }
  return JSON.stringify(value)??"null";
}
