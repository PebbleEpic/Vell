import {StringDecoder} from "node:string_decoder";

export type ProcessStream="stdout"|"stderr";
export type StreamCounts={observedBytes:number;acceptedBytes:number;retainedUtf8Bytes:number};
export type OutputEvidence={
  limitBytes:number;
  stdout:StreamCounts;
  stderr:StreamCounts;
  rawLimitReached:boolean;
  decodedLimitReached:boolean;
  encoding:"utf8-with-replacement";
};
type State={decoder:StringDecoder;parts:string[];pending:string[];pendingBytes:number;counts:StreamCounts};
function item():State{return {decoder:new StringDecoder("utf8"),parts:[],pending:[],pendingBytes:0,counts:{observedBytes:0,acceptedBytes:0,retainedUtf8Bytes:0}};}
function boundedUtf8(text:string,bytes:number):string{
  if(bytes<=0)return "";
  const data=Buffer.from(text);
  if(data.length<=bytes)return text;
  let end=bytes;
  while(end>0&&(data[end]!&0xc0)===0x80)end--;
  return data.subarray(0,end).toString("utf8");
}
/**
 * One byte budget across streams, not one budget for each. Decoded strings
 * get their own shared cap because invalid UTF-8 can expand to U+FFFD.
 * Never retain incoming Buffer slabs; StringDecoder holds at most a partial
 * code point. Live output and retained output have the same complete prefix.
 */
export class ProcessOutput {
  private readonly streams={stdout:item(),stderr:item()};
  private rawUsed=0;
  private textUsed=0;
  private rawOverflow=false;
  private textOverflow=false;
  private ended=false;
  constructor(private readonly limit:number,private readonly emit?:(stream:ProcessStream,text:string)=>void){}
  private publish(stream:ProcessStream,text:string){
    if(!text)return;
    const remaining=Math.max(0,this.limit-this.textUsed);
    const rendered=boundedUtf8(text,remaining),bytes=Buffer.byteLength(rendered);
    if(bytes<Buffer.byteLength(text))this.textOverflow=true;
    if(!rendered)return;
    const s=this.streams[stream];s.pending.push(rendered);s.pendingBytes+=bytes;
    // A hostile stream of one-byte writes must not create millions of
    // long-lived per-chunk objects. Flatten bounded groups into blocks.
    if(s.pendingBytes>=16*1024||s.pending.length>=512)this.flush(s);
    this.textUsed+=bytes;s.counts.retainedUtf8Bytes+=bytes;
    // User display is not part of the command lifecycle or resource policy.
    try{this.emit?.(stream,rendered);}catch{/* ignored */}
  }
  private flush(s:State){
    if(s.pending.length){s.parts.push(s.pending.join(""));s.pending=[];s.pendingBytes=0;}
  }
  consume(stream:ProcessStream,data:Buffer):boolean{
    if(this.ended)return this.truncated;
    const s=this.streams[stream];
    s.counts.observedBytes+=data.length;
    const room=Math.max(0,this.limit-this.rawUsed),take=Math.min(room,data.length);
    if(data.length>take)this.rawOverflow=true;
    if(take){
      this.rawUsed+=take;s.counts.acceptedBytes+=take;
      this.publish(stream,s.decoder.write(data.subarray(0,take)));
    }
    return this.truncated;
  }
  end():void{
    if(this.ended)return;this.ended=true;
    this.publish("stdout",this.streams.stdout.decoder.end());
    this.publish("stderr",this.streams.stderr.decoder.end());
    this.flush(this.streams.stdout);this.flush(this.streams.stderr);
  }
  get truncated(){return this.rawOverflow||this.textOverflow;}
  get stdout(){this.flush(this.streams.stdout);return this.streams.stdout.parts.join("");}
  get stderr(){this.flush(this.streams.stderr);return this.streams.stderr.parts.join("");}
  evidence():OutputEvidence{
    return {limitBytes:this.limit,stdout:{...this.streams.stdout.counts},stderr:{...this.streams.stderr.counts},
      rawLimitReached:this.rawOverflow,decodedLimitReached:this.textOverflow,encoding:"utf8-with-replacement"};
  }
}
