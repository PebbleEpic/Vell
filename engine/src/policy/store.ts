import {randomUUID} from "node:crypto";
import type {Workspace} from "../tools/workspace.js";
import {PolicyFiles,policyBase,type PolicyFile} from "./files.js";
import {POLICY_LIMITS,blankProfile,emptyAudit,validateProfile,validateAudit,validateAuditRecord,
  envelope,unseal,digest,type Profile,type PolicyBinding,type AuditLog,type AuditRecord,type PolicyDecision,type Outcome} from "./schema.js";

export class PolicyStore{
  private constructor(readonly files:PolicyFiles){}
  static async open(workspace:Workspace,base=policyBase(),create=false):Promise<PolicyStore|undefined>{
    const files=await PolicyFiles.open(workspace,base,create);
    return files?new PolicyStore(files):undefined;
  }
  get binding():PolicyBinding{return {...this.files.binding};}
  get directory(){return this.files.directory;}
  private async profileState(){
    const raw=await this.files.read("profile",POLICY_LIMITS.profileBytes);
    return raw?{data:unseal(raw.bytes,"vell-policy-v1",this.binding,validateProfile,POLICY_LIMITS.profileBytes),stamp:raw.stamp}:
      {data:null,stamp:null};
  }
  async profile():Promise<Profile|null>{return (await this.profileState()).data;}
  private async auditState(){
    const raw=await this.files.read("audit",POLICY_LIMITS.auditBytes);
    return raw?{data:unseal(raw.bytes,"vell-policy-audit-v1",this.binding,validateAudit,POLICY_LIMITS.auditBytes),stamp:raw.stamp}:
      {data:emptyAudit(this.binding),stamp:null};
  }
  async audit():Promise<AuditLog>{return (await this.auditState()).data;}
  async replace(next:Profile|null,expected:Profile|null,signal?:AbortSignal):Promise<Profile|null>{
    const expectedRevision=expected?.revision??0;
    if(expected)validateProfile(expected,this.binding);
    if(next&&expectedRevision===Number.MAX_SAFE_INTEGER)throw Error("Policy revision exhausted");
    return this.files.transaction("profile",async()=>{
      const old=await this.profileState();
      if(profileFingerprint(old.data)!==profileFingerprint(expected))throw Error("Policy changed since approval; inspect and approve the latest profile");
      if(!next){
        if(!old.data)throw Error("No policy profile to remove");
        await this.files.remove("profile",old.stamp,POLICY_LIMITS.profileBytes);
        return null;
      }
      if(next.revision!==expectedRevision+1)throw Error("Proposed policy has wrong revision");
      const profile=validateProfile(next,this.binding);
      if(signal?.aborted)throw Error("Policy edit cancelled before publication");
      await this.files.publish("profile",envelope("vell-policy-v1",profile,POLICY_LIMITS.profileBytes),old.stamp,POLICY_LIMITS.profileBytes);
      return profile;
    },signal);
  }
  proposeInitial():Profile{return blankProfile(this.binding);}
  async appendAudit(tool:string,decision:PolicyDecision,outcome:Outcome):Promise<boolean>{
    const event=validateAuditRecord({version:1,id:randomUUID(),at:new Date().toISOString(),tool,
      action:decision.action,reason:decision.reason,revision:decision.profileRevision,outcome});
    try{
      return await this.files.transaction("audit",async()=>{
        const old=await this.auditState();
        // Don't manufacture a dropped count for a failed earlier append. Only
        // records actually rotated out of the published log increment it.
        const updated:AuditLog={...old.data,records:[...old.data.records,event]};
        while(updated.records.length>POLICY_LIMITS.auditRecords){
          updated.records.shift();
          if(updated.dropped===Number.MAX_SAFE_INTEGER)throw Error("Audit omission count exhausted");
          updated.dropped++;
        }
        const serialized=envelope("vell-policy-audit-v1",validateAudit(updated,this.binding),POLICY_LIMITS.auditBytes);
        // Current bounded fields comfortably fit byte cap at 1000 records; this
        // check protects against future schema additions.
        if(serialized.length>POLICY_LIMITS.auditBytes)throw Error("Policy audit byte limit");
        await this.files.publish("audit",serialized,old.stamp,POLICY_LIMITS.auditBytes);
        return true;
      });
    }catch{return false;} // Audit availability never turns a denial into execution.
  }
  async clearAudit(expectedDigest:string):Promise<void>{
    await this.files.transaction("audit",async()=>{
      const old=await this.auditState();
      if(auditFingerprint(old.data)!==expectedDigest)throw Error("Audit log changed since approval; inspect again");
      await this.files.remove("audit",old.stamp,POLICY_LIMITS.auditBytes);
    });
  }
  async lockStatus(kind:PolicyFile){return this.files.lockStatus(kind);}
  async recover(kind:PolicyFile,token:string){return this.files.recover(kind,token);}
}
export const profileFingerprint=(profile:Profile|null)=>digest(JSON.stringify(profile));
export const auditFingerprint=(log:AuditLog)=>digest(JSON.stringify(log));
