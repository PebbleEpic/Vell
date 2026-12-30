/** First-party terminal input decoder. Ink's public input event conflates
 * raw DEL (the common Backspace encoding) and CSI 3~ (forward Delete). Decode
 * raw TTY data instead, with bounded handling of fragmented sequences/paste. */
export type TerminalMouse={x:number;y:number;action:"down"|"up"|"wheel-up"|"wheel-down"};
export type TerminalKey={mouse?:TerminalMouse;upArrow?:boolean;downArrow?:boolean;leftArrow?:boolean;rightArrow?:boolean;pageDown?:boolean;pageUp?:boolean;home?:boolean;end?:boolean;return?:boolean;escape?:boolean;ctrl?:boolean;shift?:boolean;tab?:boolean;backspace?:boolean;delete?:boolean;meta?:boolean;paste?:boolean};
export type InputEvent={input:string;key:TerminalKey};
const ESC="\x1b",PASTE_START="\x1b[200~",PASTE_END="\x1b[201~",CAP=64*1024;
const evt=(key:TerminalKey,input=""):InputEvent=>({input,key});
const text=(input:string,paste=false):InputEvent=>evt(paste?{paste:true}:{},input);
const sanitizePaste=(s:string)=>s.replace(/\r\n?/gu,"\n").replace(/\x1b\[[0-?]*[ -/]*[@-~]/gu,"").replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/gu,"");
const arrow:Record<string,TerminalKey>={A:{upArrow:true},B:{downArrow:true},C:{rightArrow:true},D:{leftArrow:true},H:{home:true},F:{end:true},Z:{tab:true,shift:true}};
const tilde:Record<string,TerminalKey>={"1":{home:true},"3":{delete:true},"4":{end:true},"5":{pageUp:true},"6":{pageDown:true},"7":{home:true},"8":{end:true}};
function modified(base:TerminalKey,n:number):TerminalKey{const flags=Math.max(0,n-1);return {...base,...(flags&1?{shift:true}:{}),...(flags&2?{meta:true}:{}),...(flags&4?{ctrl:true}:{})};}
function sequence(body:string):InputEvent|undefined{
 const last=body.at(-1)??"",params=body.slice(0,-1),p=params.split(";"),mod=Number(p[1]??1);
 const mouse=/^<(\d{1,3});(\d{1,4});(\d{1,4})([Mm])$/u.exec(body);
 if(mouse){const button=Number(mouse[1]),x=Number(mouse[2])-1,y=Number(mouse[3])-1;if(x<0||y<0)return;
  const action=button===0?(last==="M"?"down":"up"):last==="M"&&button===64?"wheel-up":last==="M"&&button===65?"wheel-down":undefined;
  if(action)return evt({mouse:{x,y,action}});
  return;
 }
 if(last==="~"&&tilde[p[0]!])return evt(modified(tilde[p[0]!]!,mod));
 if(arrow[last]&&(!params||/^\d+(;\d+)?$/u.test(params)))return evt(modified(arrow[last]!,mod));
 if(last==="u"&&/^\d+(;\d+)?$/u.test(params)){
  const n=Number(p[0]),base:TerminalKey|undefined=n===13?{return:true}:n===127||n===8?{backspace:true}:n===9?{tab:true}:n===27?{escape:true}:undefined;
  if(base)return evt(modified(base,mod));
  if(n>=97&&n<=122&&((mod-1)&4))return evt(modified({},mod),String.fromCharCode(n));
 }
 return undefined;
}
export class TerminalInputDecoder{
 private pending="";private paste:string|null=null;private overflow=false;
 get incomplete(){return this.pending.length>0&&this.paste===null;}
 feed(chunk:string,flush=false):InputEvent[]{
  const out:InputEvent[]=[];
  // An ordinary unbracketed multiline paste arrives as one data chunk on
  // terminals that lack bracketed paste; keep it as draft, never submit it.
  if(!this.pending&&this.paste===null&&chunk.length>1&&/[\r\n]/u.test(chunk)&&!/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/u.test(chunk)&&!chunk.includes(ESC)){return [text(sanitizePaste(chunk.slice(0,CAP)),true)];}
  this.pending+=chunk;
  if(this.pending.length>CAP*2){this.pending="";this.paste=null;this.overflow=false;return out;}
  while(this.pending.length){
   if(this.paste!==null){
    const end=this.pending.indexOf(PASTE_END);
    if(end<0){const keep=Math.min(PASTE_END.length-1,this.pending.length),part=this.pending.slice(0,this.pending.length-keep);this.appendPaste(part);this.pending=this.pending.slice(-keep);break;}
    this.appendPaste(this.pending.slice(0,end));if(!this.overflow)out.push(text(sanitizePaste(this.paste),true));this.pending=this.pending.slice(end+PASTE_END.length);this.paste=null;this.overflow=false;continue;
   }
   const s=this.pending;
   if(s.startsWith(PASTE_START)){this.pending=s.slice(PASTE_START.length);this.paste="";this.overflow=false;continue;}
   if(s[0]===ESC){
    if(s.length===1){if(!flush)break;out.push(evt({escape:true}));this.pending="";continue;}
    if(s[1]==="["){
     const end=s.slice(2).search(/[@-~]/u);
     if(end<0){if(!flush&&s.length<64)break;this.pending="";continue;}
     const event=sequence(s.slice(2,end+3));if(event)out.push(event);this.pending=s.slice(end+3);continue;
    }
    if(s[1]==="]"||s[1]==="P"||s[1]==="^"||s[1]==="_"){const tail=s.slice(2),bell=tail.indexOf("\x07"),st=tail.indexOf(ESC+"\\"),end=bell<0?st:st<0?bell:Math.min(bell,st);if(end<0){if(!flush&&s.length<4096)break;this.pending="";continue;}this.pending=s.slice(end+2+(end===st?2:1));continue;}
    if(s[1]==="O") {if(s.length<3){if(!flush)break;this.pending="";continue;}const key=arrow[s[2]!];if(key)out.push(evt(key));this.pending=s.slice(3);continue;}
    // Drop unsupported escape sequences, including meta keys; never leak
    // an ANSI sequence's bytes into a prompt or secret field.
    this.pending=s.slice(2);continue;
   }
   const ch=s[0]!;
   if(ch==="\x7f"||ch==="\b"){out.push(evt({backspace:true}));this.pending=s.slice(1);continue;}
   if(ch==="\r"){out.push(evt({return:true}));this.pending=s.slice(1);continue;}
   if(ch==="\n"){out.push(evt({return:true,shift:true}));this.pending=s.slice(1);continue;}
   if(ch==="\t"){out.push(evt({tab:true}));this.pending=s.slice(1);continue;}
   const code=ch.charCodeAt(0);
   if(code>=1&&code<=26){out.push(evt({ctrl:true},String.fromCharCode(code+96)));this.pending=s.slice(1);continue;}
   if(code<32||code===127||(code>=128&&code<=159)){this.pending=s.slice(1);continue;}
   const match=s.match(/^[^\x00-\x1f\x7f-\x9f]+/u)?.[0]??ch;
   out.push(text(match));this.pending=s.slice(match.length);
  }
  return out;
 }
 private appendPaste(s:string){if(this.paste===null||this.overflow)return;if(this.paste.length+s.length>CAP){this.overflow=true;this.paste="";return;}this.paste+=s;}
}
