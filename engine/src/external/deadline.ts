export const MANAGED_DEFAULT_MS=15*60_000;
export const MANAGED_MAX_MS=60*60_000;
/** Explicit per-request timeout takes precedence. Environment is the host
 * process configuration, not a repository file. No automatic extension/replay. */
export function managedGenerationLimit(explicit?:number,defaultMs=MANAGED_DEFAULT_MS):number{
 const raw=process.env.VELL_MANAGED_TIMEOUT_MS;
 if(explicit!==undefined){
  if(!Number.isSafeInteger(explicit)||explicit<1||explicit>MANAGED_MAX_MS)throw Error("Invalid managed turn timeout");
  return explicit;
 }
 if(raw!==undefined){
  if(!/^[0-9]{1,8}$/u.test(raw)||Number(raw)<1000||Number(raw)>MANAGED_MAX_MS)throw Error("VELL_MANAGED_TIMEOUT_MS must be 1000–3600000");
  return Number(raw);
 }
 if(!Number.isSafeInteger(defaultMs)||defaultMs<1000||defaultMs>MANAGED_MAX_MS)throw Error("Invalid managed default timeout");
 return defaultMs;
}
