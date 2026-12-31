import {createInterface, type Interface} from "node:readline/promises";
import type {Approve,Event,Mode} from "../core/types.js";
import {streamActivityLabel} from "../core/stream-activity.js";
import {safeTerminal,boundedText} from "../core/limits.js";
export class Terminal {
  private rl:Interface|undefined;
  private openText=false;
  private currentStep=0;private currentAbort:AbortController|undefined;
  readonly interactive:boolean;
  readonly styled:boolean;
  constructor(private readonly json=false){
    this.interactive=!json&&!!process.stdin.isTTY&&!!process.stdout.isTTY;
    this.styled=this.interactive&&!process.env.NO_COLOR&&process.env.TERM!=="dumb";
  }
  private color(code:string,s:string){return this.styled?"\x1b["+code+"m"+s+"\x1b[0m":s;}
  private write(s:string){process.stdout.write(s);}
  private line(s=""){this.write(s+"\n");}
  private breakText(){if(this.openText){this.write("\n");this.openText=false;}}
  private clean(s:string){return safeTerminal(s);}
  banner(provider:string,model:string,mode:Mode,root:string){
    if(this.json)return;
    this.line();
    this.line(this.color("1","  V E L L")+"  "+this.color("2","0.1.0 / local coding agent"));
    this.line(this.color("2","  ──────────────────────────────────────────────────────"));
    this.line("  "+this.clean(root));
    this.line("  "+this.color("1",this.clean(provider+" / "+model))+"  ·  "+this.color("2",mode));
    this.line(this.color("2","  /help  ·  /pick  ·  /mode  ·  /sessions  ·  /exit"));
    this.line();
  }
  info(text:string){this.breakText();if(this.json)this.line(JSON.stringify({type:"info",text}));else this.line(this.clean(text));}
  event=(e:Event)=>{
    if(this.json){this.line(JSON.stringify(e));return;}
    if(e.type==="text"){this.write(this.clean(e.text));this.openText=true;return;}
    if(e.type==="stream"){if(this.interactive){process.stderr.write(this.color("2","  · "+streamActivityLabel(e))+"\n");}return;}
    this.breakText();
    if(e.type==="request"){this.currentStep=e.step;this.line();this.line(this.color("2","  "+String(e.step).padStart(2,"0")+"  ·  "+this.clean(e.provider+" / "+e.model)));this.line();}
    else if(e.type==="tool"){const label=e.phase==="done"?"✓":e.phase==="denied"||e.phase==="error"||e.phase==="cancelled"?"×":"→";this.line("  "+this.color("1",label+" "+this.clean(e.name))+"  "+this.color("2",e.phase+(e.durationMs===undefined?"":" · "+e.durationMs+"ms")));if(e.phase!=="proposed")this.line("    "+this.clean(boundedText(e.detail,600)).replace(/\n/gu,"\n    "));}
    else if(e.type==="job")this.line("  "+this.clean(e.role+" / "+e.jobId)+" · "+e.status+(e.durationMs===undefined?"":" · "+e.durationMs+"ms"));
    else if(e.type==="usage")this.line(this.color("2","  tokens  "+e.usage.input+" in / "+e.usage.output+" out"));
    else if(e.type==="context"&&e.phase==="compacted"&&e.compaction){const c=e.compaction;this.line("  ✓ Context compacted · "+Math.max(0,c.before-c.after)+" "+(c.source==="estimate"?"estimated ":"local tokenizer ")+"tokens recovered");}
    else if(e.type==="warning")this.line("  ! "+this.clean(e.text));
  };
  setAbort(controller:AbortController|undefined){this.currentAbort=controller;}
  async ask(prompt:string,signal?:AbortSignal):Promise<string>{
    if(!this.interactive||this.json)throw Error("This action needs an interactive terminal");
    this.breakText();
    if(!this.rl){
      this.rl=createInterface({input:process.stdin,output:process.stdout,terminal:true,historySize:100,removeHistoryDuplicates:true});
      this.rl.on("SIGINT",()=>{if(this.currentAbort)this.currentAbort.abort();else this.rl?.close();});
    }
    const abort=signal&&this.currentAbort?AbortSignal.any([signal,this.currentAbort.signal]):signal??this.currentAbort?.signal;
    return await this.rl.question(this.clean(prompt),abort?{signal:abort}:{});
  }
  approve:Approve=async (req,signal)=>{
    if(!this.interactive||this.json)return false;
    this.breakText();this.line();this.line(this.color("1","  ┌─ APPROVAL  /  "+req.risk.toUpperCase()));
    this.line("  │  "+this.clean(req.title));
    // Show the complete proposed operation. Tools must bound previews before reaching UI.
    for(const line of this.clean(req.detail).split("\n"))this.line("  │  "+line);
    const answer=await this.ask("  └─ Allow once? [y/N] ",signal);
    return /^(y|yes)$/iu.test(answer.trim());
  };
  summary(result:{ok:boolean;steps:number;inputTokens:number;outputTokens:number;reason?:string;toolOutcomes?:{ok:number;denied:number;error:number;cancelled:number}}){
    this.breakText();
    const metrics=result.steps+" steps · "+result.inputTokens+" input / "+result.outputTokens+" output tokens (reported)"+(result.toolOutcomes?" · tools "+result.toolOutcomes.ok+" ok / "+result.toolOutcomes.denied+" denied / "+(result.toolOutcomes.error+result.toolOutcomes.cancelled)+" failed or cancelled":"");
    // Keep the existing machine-readable info text for CLI consumers. In the
    // human terminal, successful turns need only measured metrics; failures
    // still have a clear status and (when available) the real stop reason.
    this.info("  "+(this.json?(result.ok?"Response complete":"Stopped")+"  ·  ":result.ok?"":"Stopped"+(result.reason?" · "+this.clean(result.reason):"")+" · ")+metrics);
  }
  close(){this.breakText();this.rl?.close();this.rl=undefined;}
}
