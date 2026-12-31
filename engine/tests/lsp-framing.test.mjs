import test from "node:test";
import assert from "node:assert/strict";
import {LspFrameReader} from "../dist/protocol/lsp-framing.js";
const encode=text=>{const body=Buffer.from(text);return Buffer.concat([Buffer.from("Content-Length: "+body.length+"\r\n\r\n"),body]);};
test("LSP decoder produces identical bodies across every chunk width, including split UTF-8",()=>{
  const messages=["é😄","q".repeat(117),"日本語"];
  const wire=Buffer.concat(messages.map(encode));
  for(let size=1;size<=wire.length;size++){
    const got=[],reader=new LspFrameReader(128,1024);
    for(let off=0;off<wire.length;off+=size)reader.push(wire.subarray(off,off+size),b=>got.push(b.toString("utf8")));
    assert.deepEqual(got,messages);
  }
});
test("LSP decoder accepts exactly the header budget and refuses an overlong header",()=>{
  const prefix="Content-Length: 1\r\nX: ",budget=64;
  for(const extra of [0,1]){
    const b=Buffer.from(prefix+"a".repeat(budget-prefix.length+extra)+"\r\n\r\nb");
    const r=new LspFrameReader(budget,32),vals=[];
    const feed=()=>{for(let i=0;i<b.length;i++)r.push(b.subarray(i,i+1),v=>vals.push(v.toString()));};
    if(extra)assert.throws(feed);else{feed();assert.deepEqual(vals,["b"]);}
  }
});
test("LSP decoder rejects invalid lengths, duplicate headers and ambiguous charsets",()=>{
  for(const h of ["Content-Length: 0","Content-Length: -1","Content-Length: 1000",
    "Content-Length: 4\r\ncontent-length: 4","Content-Length: 1\r\nContent-Type: x; charset=latin1",
    "Content-Length: 1\r\nContent-Type: x; charset=utf-8; charset=latin1","X: a"]){
    const r=new LspFrameReader(128,128);
    assert.throws(()=>r.push(Buffer.from(h+"\r\n\r\na"),()=>assert.fail("invalid header was accepted")));
  }
});
