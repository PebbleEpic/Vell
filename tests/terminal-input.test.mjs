import test from 'node:test';
import assert from 'node:assert/strict';
import {build} from 'esbuild';
const out=await build({entryPoints:['src/vell/terminal-input.ts'],bundle:true,write:false,format:'esm',platform:'node',logLevel:'silent'});
const {TerminalInputDecoder}=await import('data:text/javascript;base64,'+Buffer.from(out.outputFiles[0].contents).toString('base64'));
const decode=(s)=>new TerminalInputDecoder().feed(s);
test('raw Windows/Linux terminal encodings distinguish backward and forward deletion',()=>{
 assert.deepEqual(decode('\x7f\b\x1b[3~\x1b[3;2~'),[{input:'',key:{backspace:true}},{input:'',key:{backspace:true}},{input:'',key:{delete:true}},{input:'',key:{delete:true,shift:true}}]);
});
test('fragmented forward-delete sequence and delayed lone escape',()=>{
 const d=new TerminalInputDecoder();assert.deepEqual(d.feed('\x1b['),[]);assert(d.incomplete);
 assert.deepEqual(d.feed('3~'),[{input:'',key:{delete:true}}]);assert(!d.incomplete);
 assert.deepEqual(d.feed('\x1b'),[]);assert.deepEqual(d.feed('',true),[{input:'',key:{escape:true}}]);
});
test('bracketed pasted line breaks and escapes are literal sanitized text, not commands',()=>{
 const d=new TerminalInputDecoder();assert.deepEqual(d.feed('\x1b[200~hello\r\n\x1b[31m'),[]);
 assert.deepEqual(d.feed('world\x7f\x1b[201'),[]);
 assert.deepEqual(d.feed('~'),[{input:'hello\nworld',key:{paste:true}}]);
 assert.deepEqual(d.feed('\r'),[{input:'',key:{return:true}}]);
});
test('unbracketed multiline clipboard chunk does not submit',()=>{
 assert.deepEqual(decode('first\r\nsecond\r'),[{input:'first\nsecond\n',key:{paste:true}}]);
});
test('ASCII and CSI-u terminal modifiers and navigation',()=>{
 assert.deepEqual(decode('\x04\x1b[D\x1b[H\x1b[8~\x1b[13;2u'),[{input:'d',key:{ctrl:true}},{input:'',key:{leftArrow:true}},{input:'',key:{home:true}},{input:'',key:{end:true}},{input:'',key:{return:true,shift:true}}]);
});
test('oversized bracketed paste fails closed rather than executing',()=>{
 const d=new TerminalInputDecoder();d.feed('\x1b[200~');d.feed('a'.repeat(64000));d.feed('b'.repeat(10000));assert.deepEqual(d.feed('\x1b[201~'),[]);
 assert.deepEqual(d.feed('x'),[{input:'x',key:{}}]);
});
test('unknown terminal control sequences and OSC are discarded',()=>{
 assert.deepEqual(decode('\x1b[31m\x1b]2;title\x07日本語'),[{input:'日本語',key:{}}]);
});

test('SGR mouse click release and wheel decode without leaking escape bytes',()=>{
 const d=new TerminalInputDecoder();
 assert.deepEqual(d.feed('\x1b[<0;13;'),[]);
 assert.deepEqual(d.feed('7M\x1b[<0;13;7m\x1b[<64;1;2M'),[
 {input:'',key:{mouse:{x:12,y:6,action:'down'}}},
 {input:'',key:{mouse:{x:12,y:6,action:'up'}}},
 {input:'',key:{mouse:{x:0,y:1,action:'wheel-up'}}}]);
 assert.deepEqual(d.feed('\x1b[<2;13;7M\x1b[<0;0;7M\x1b[<32;13;7M'),[]);
});
