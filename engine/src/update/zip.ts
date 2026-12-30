/** Deliberately narrow ZIP reader for Vell's own setup archives. It accepts
 * only ordinary single-disk, non-ZIP64, non-encrypted stored/deflated files.
 * No symlinks, traversal, aliases, overlapping ranges, descriptors or extras. */
import {inflateRawSync} from "node:zlib";
import {mkdir,writeFile,readFile} from "node:fs/promises";
import {dirname,join} from "node:path";
import {createHash} from "node:crypto";

const MAX_ENTRY=32*1024*1024,MAX_TOTAL=512*1024*1024,MAX_COUNT=20_000;
const decoder=new TextDecoder("utf-8",{fatal:true});
const bad=(reason:string):never=>{throw Error("Unsafe setup ZIP: "+reason);};
const equal=(a:Buffer,b:Buffer)=>a.equals(b);
const crcTable=Uint32Array.from({length:256},(_,i)=>{let x=i;for(let k=0;k<8;k++)x=(x&1)?0xedb88320^(x>>>1):x>>>1;return x>>>0;});
function crc32(bytes:Buffer){let crc=0xffffffff;for(const v of bytes)crc=(crc>>>8)^crcTable[(crc^v)&255]!;return (crc^0xffffffff)>>>0;}
function pathName(name:string):string{
  if(!name||name.length>1024||name.split("/").some(p=>!p||p.length>255||p==="."||p===".."||/[\\:<>"|?*\u0000-\u001f\u007f]/u.test(p)||/[. ]$/u.test(p)||/^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\.|$)/iu.test(p)))bad("invalid member path");
  return name;
}
export type ZipEntry={name:string;offset:number;compressed:number;size:number;method:0|8;crc:number};
export function inspectSetupZip(bytes:Buffer):ZipEntry[]{
  const u16=(i:number)=>bytes.readUInt16LE(i),u32=(i:number)=>bytes.readUInt32LE(i);
  if(bytes.length<22)bad("missing end record");const e=bytes.length-22;
  if(u32(e)!==0x06054b50||u16(e+4)||u16(e+6)||u16(e+20)||u16(e+8)!==u16(e+10))bad("unsupported disk or end record");
  const count=u16(e+10),centralSize=u32(e+12),centralOffset=u32(e+16);
  if(!count||count>MAX_COUNT||centralOffset+centralSize!==e)bad("invalid central directory");
  const entries:ZipEntry[]=[],seen=new Set<string>();let total=0,c=centralOffset;
  const ranges:Array<[number,number]>=[];
  for(let n=0;n<count;n++){
    if(c+46>e||u32(c)!==0x02014b50)bad("invalid central member");
    const flags=u16(c+8),method=u16(c+10),crc=u32(c+16),compressed=u32(c+20),size=u32(c+24),nameLen=u16(c+28),extraLen=u16(c+30),commentLen=u16(c+32),disk=u16(c+34),mode=u32(c+38)>>>16,local=u32(c+42);
    const next=c+46+nameLen+extraLen+commentLen;
    if(next>e||!nameLen||extraLen||commentLen||disk||(flags&~0x800)!==0||(method!==0&&method!==8)||size>MAX_ENTRY||compressed>MAX_ENTRY||(mode&0xf000)!==0x8000)bad("unsupported member metadata");
    const raw=bytes.subarray(c+46,c+46+nameLen),name=pathName(decoder.decode(raw)),key=name.toLowerCase();
    if(seen.has(key))bad("duplicate or case-colliding member");seen.add(key);
    if(local+30>centralOffset||u32(local)!==0x04034b50||u16(local+6)!==flags||u16(local+8)!==method||
       u32(local+14)!==crc||u32(local+18)!==compressed||u32(local+22)!==size||u16(local+26)!==nameLen||u16(local+28)!==0)bad("local member metadata mismatch");
    const offset=local+30+nameLen,end=offset+compressed;
    if(end>centralOffset||!equal(raw,bytes.subarray(local+30,offset)))bad("local member path or bounds invalid");
    if(method===0&&size!==compressed)bad("stored member size mismatch");
    total+=size;if(total>MAX_TOTAL)bad("unpacked size exceeds limit");
    ranges.push([local,end]);entries.push({name,offset,compressed,size,method:method as 0|8,crc});c=next;
  }
  if(c!==e)bad("central directory length mismatch");
  ranges.sort((a,b)=>a[0]-b[0]);let end=0;
  for(const range of ranges){if(range[0]!==end)bad("overlapping or hidden member data");end=range[1];}
  if(end!==centralOffset)bad("hidden data before central directory");
  // Reject directory/file collisions, including case-insensitive parent aliases.
  const parents=new Map<string,string>();
  for(const x of entries){
    const pieces=x.name.split("/");
    for(let i=1;i<pieces.length;i++){
      const p=pieces.slice(0,i).join("/"),key=p.toLowerCase();
      if(seen.has(key)||(parents.has(key)&&parents.get(key)!==p))bad("file/directory or case collision");
      parents.set(key,p);
    }
  }
  if(!seen.has("install-vell.mjs")||!seen.has("runtime/sha256sums.txt")||!seen.has("runtime/engine/package.json"))bad("incomplete setup");
  return entries;
}
export async function extractSetupZip(bytes:Buffer,root:string,expectedVersion:string,signal?:AbortSignal):Promise<void>{
  const entries=inspectSetupZip(bytes);
  for(const entry of entries){
    signal?.throwIfAborted();
    const packed=bytes.subarray(entry.offset,entry.offset+entry.compressed);
    const raw=entry.method===0?packed:inflateRawSync(packed,{maxOutputLength:Math.max(1,entry.size)});
    if(raw.length!==entry.size||crc32(raw)!==entry.crc)bad("member checksum or size mismatch");
    const target=join(root,...entry.name.split("/"));
    await mkdir(dirname(target),{recursive:true});
    await writeFile(target,raw,{flag:"wx",mode:entry.name==="runtime/vell"||entry.name==="install-vell.sh"?0o700:0o600});
  }
  // Validate the inner runtime manifest independently before the downloaded
  // installer ever runs. Outer authenticated digest also covers its script.
  const runtimeEntries=entries.filter(x=>x.name.startsWith("runtime/")&&x.name!=="runtime/SHA256SUMS.txt");
  const all=new Map(runtimeEntries.map(x=>[x.name.slice(8),x]));
  const manifest=await readFile(join(root,"runtime","SHA256SUMS.txt"),"utf8");
  if(manifest.length>4*1024*1024)bad("runtime manifest too large");
  for(const line of manifest.trimEnd().split("\n")){
    const match=/^([a-f0-9]{64})  (.+)$/u.exec(line);
    if(!match)bad("malformed runtime manifest");
    const name=pathName(match![2]!),entry=all.get(name);
    if(!entry)bad("unexpected or duplicate runtime manifest member");
    const data=await readFile(join(root,"runtime",...name.split("/")));
    if(createHash("sha256").update(data).digest("hex")!==match![1])bad("runtime manifest hash mismatch");
    all.delete(name);
    signal?.throwIfAborted();
  }
  if(all.size)bad("runtime files missing from manifest");
  const pkg=JSON.parse(await readFile(join(root,"runtime","engine","package.json"),"utf8"));
  if(pkg.version!==expectedVersion)bad("runtime version differs from approved release");
}
