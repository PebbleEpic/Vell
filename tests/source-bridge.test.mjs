import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Bundle the precise bridge and real original TS imports under the same Node
// target as Vell's release. No original entrypoint or services are executed.
const root=fileURLToPath(new URL('../',import.meta.url));
const result=await build({entryPoints:[path.join(root,'src/vell/source-bridge.ts')],bundle:true,platform:'node',format:'esm',target:'node22',write:false,metafile:true,logLevel:'silent'});
const bridge=await import('data:text/javascript;base64,'+Buffer.from(result.outputFiles[0].contents).toString('base64'));
const {parseLocalSlash,createPromptHistory,displayPath,displayLabel,toolSummary}=bridge;

test('UI helpers bundle only Vell-owned source and public dependencies',()=>{
 const inputs=Object.keys(result.metafile.inputs).map(p=>p.replaceAll('\\','/'));
 assert(inputs.every(p=>p.startsWith('src/vell/')||p.startsWith('node_modules/')));
 assert(inputs.includes('src/vell/source-bridge.ts'));
});
test('local slash dispatch parses explicit names and preserves interior argument spaces',()=>{
 assert.deepEqual(parseLocalSlash('  /context project dir/my  file.ts  '),{cmd:'/context',arg:'project dir/my  file.ts'});
 assert.deepEqual(parseLocalSlash('/help'),{cmd:'/help',arg:''});
 assert.deepEqual(parseLocalSlash('/model my-model'),{cmd:'/model',arg:'my-model'});
 assert.deepEqual(parseLocalSlash('/not-registered'),{cmd:'/not-registered',arg:''}); // host dispatch still rejects unknown names
});
test('local slash dispatch rejects invalid names and upstream MCP command convention',()=>{
 for(const value of ['','normal prompt','/','/ name','/../x','/hello\tworld','/hello\nworld','/mcp:tool (MCP) arg','/help (MCP) arg','/\x1b[31mhelp','/help?','/모델','/model hidden\u202eid','/model first\nsecond','/model \x1b[31mhidden']) assert.equal(parseLocalSlash(value),null,value);
});
test('bounded ring history evicts oldest and supports indexed recall',()=>{
 const history=createPromptHistory(3);
 assert.equal(history.length,0);assert.equal(history.atOffset(0),'');
 for(const prompt of ['first','second','third','fourth','fifth']) history.add(prompt);
 assert.equal(history.length,3);assert.equal(history.atOffset(0),'fifth');
 assert.equal(history.atOffset(1),'fourth');assert.equal(history.atOffset(2),'third');
 for(const offset of [-1,3,NaN,1.5,Infinity]) assert.equal(history.atOffset(offset),'');
});
test('ring capacity validation avoids invalid allocations',()=>{
 for(const n of [0,-1,1001,NaN,Infinity,1.5]) assert.throws(()=>createPromptHistory(n),RangeError);
 const history=createPromptHistory(1);history.add('a');history.add('b');assert.equal(history.length,1);assert.equal(history.atOffset(0),'b');
});
test('terminal path display preserves basename and Windows separator without mutating source',()=>{
 const p='src/components/deep/child/MyComponent.tsx';
 const shown=displayPath(p,24);
 assert(shown.includes('…'));assert(shown.endsWith('/MyComponent.tsx'));assert(shown.length<=24);
 const win='C:\\users\\example\\projects\\A.ts';
 assert(displayPath(win,9).endsWith('\\A.ts'));
 assert.equal(p,'src/components/deep/child/MyComponent.tsx');
 assert.equal(displayPath('short',10),'short');
});
test('width-aware label truncation preserves graphemes and CJK widths',()=>{
 assert.equal(displayLabel('漢字龍',3),'漢…');
 assert.equal(displayLabel('👩‍💻abc',3),'👩‍💻…');
 assert.equal(displayLabel('a\u0301xyz',2),'a\u0301…');
 assert.equal(displayLabel('first\nsecond',30),'first');
 assert.equal(displayLabel('a\t\u202eb\x1bc',30),'a bc');
 for(const width of [0,-1,NaN,Infinity]) {
  assert.equal(displayLabel('hello',width),'');assert.equal(displayPath('a/b',width),'');assert.equal(toolSummary('a\nb',width),'');
 }
});
test('real tool output summary reports hidden lines, remains bounded and leaves expanded detail intact',()=>{
 const detail='first readable line\nsecond\nthird\n';
 assert.equal(toolSummary(detail,50),'first readable line · +3 lines');
 assert.equal(toolSummary('one\ntwo',20),'one · +1 line');
 assert.equal(toolSummary('one',50),'one');
 for(let width=1;width<30;width++) assert(toolSummary(detail,width).length<=width,width);
 assert.equal(detail,'first readable line\nsecond\nthird\n');
});
test('Vell filename index ranks nested fuzzy paths without file reads',async()=>{
 const inputs=Object.keys(result.metafile.inputs).map(p=>p.replaceAll('\\','/'));
 assert(!inputs.some(p=>p.startsWith('src/native-ts/')));
 const f=await bridge.createSourceFileFinder([{path:"src/deep/IdentityCheck.ts",bytes:12},{path:"src/Identity.ts",bytes:4},{path:"readme.md",bytes:2},{path:"src/Identity.ts",bytes:4}]);
 assert.equal(f.count,3);
 assert(f.search("IdCh").some(x=>x.path==="src/deep/IdentityCheck.ts"));
 assert(!f.search("").some(x=>x.path==="src"));
 assert.equal(f.search("x".repeat(90)).length,0);
 assert.equal(f.search("Id",1).length,1);
});
test('mention insertion preserves Unicode, draft suffix and quotes spaced paths; history is explicit recall',()=>{
 const text="Explain ☃ @ident then test",caret=Array.from("Explain ☃ @ident").length;
 const span=bridge.mentionAtCaret(text,caret);
 assert.equal(span.query,"ident");
 const inserted=bridge.insertFileMention(text,caret,"src/with spaces.ts",span);
 assert.equal(inserted.value,'Explain ☃ @"src/with spaces.ts" then test');
 assert.equal(bridge.mentionAtCaret("user@example.com",16),undefined);
 assert.deepEqual(bridge.recallPrompts(["fix error","fix error","read files","error test"],"error"),["fix error","error test"]);
});
