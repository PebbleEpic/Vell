import {CredentialStreamRedactor} from "../providers/completion-privacy.js";
import {safeTerminal} from "../core/limits.js";

/** Snapshot only known environment credential types. Do not consult auth files
 * or private provider stores. Unknown/private repository strings are not screened. */
export function externalCredentials(env:NodeJS.ProcessEnv):string[]{
 const values=new Set<string>();
 for(const [name,value] of Object.entries(env)){
  if(value&&value.length>=8&&value.length<=8192&&/^(HF_TOKEN|LM_API_TOKEN|GH_TOKEN|GITHUB_TOKEN|GITLAB_TOKEN|NPM_TOKEN|AWS_SECRET_ACCESS_KEY|[A-Z0-9_]+_API_KEY|[A-Z0-9_]+_(?:ACCESS|REFRESH|AUTH|OAUTH)_TOKEN)$/u.test(name))values.add(value);
 }
 return [...values].sort((a,b)=>b.length-a.length);
}

/** Screen one continuous visible text channel. Longest credentials are
 * checked first; tails stay private until resolved or the turn completes. */
export class ExternalPublicText {
 private readonly stages:CredentialStreamRedactor[];
 constructor(keys:readonly string[]){this.stages=keys.map(key=>new CredentialStreamRedactor(key));}
 push(text:string):string{
   let safe=safeTerminal(text);
   for(const stage of this.stages)safe=stage.push(safe);
   return safe;
 }
 finish(success:boolean):string{
   let tail="";
   for(const stage of this.stages)tail=stage.push(tail)+stage.finish(success);
   return tail;
 }
}
