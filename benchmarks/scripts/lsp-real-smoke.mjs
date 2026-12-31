// Opt-in, real local analyzer smoke. Never downloads software or uses model credentials.
// Pass an absolute path to a user-installed typescript-language-server/lib/cli.mjs.
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, rmSync, readFileSync, realpathSync } from 'node:fs';
import { createRequire } from 'node:module';

const argument = process.argv[2];
assert(argument && path.isAbsolute(argument), 'Pass the absolute path to the trusted typescript-language-server/lib/cli.mjs');
const server = realpathSync(argument);
const requireFromServer = createRequire(server);
const serverMeta = JSON.parse(readFileSync(path.resolve(path.dirname(server),'../package.json'),'utf8'));
assert.equal(serverMeta.name, 'typescript-language-server');
const tsMeta = requireFromServer('typescript/package.json');
const cli = fileURLToPath(new URL('../../engine/dist/cli/main.js',import.meta.url));
const root = mkdtempSync(path.join(os.tmpdir(),'vell-lsp-smoke-'));
const env = { ...process.env, VELL_LSP_SERVER:process.execPath, VELL_LSP_ARGS:JSON.stringify([server,'--stdio']), VELL_LSP_TIMEOUT_MS:'15000', VELL_LSP_LANGUAGE:'typescript' };
const cases = [
  {args:['references','main.ts','2','22','--usages-only'],expected:['main.ts',2,21,26]},
  {args:['type-definition','main.ts','1','7'],expected:['lib.ts',0,17,23]},
  {args:['implementation','lib.ts','0','18'],expected:['lib.ts',1,13,20]},
  {args:['workspace-symbols','Receipt','main.ts'],expected:['main.ts',0,17,24],name:'Receipt'}
];
try {
  writeFileSync(path.join(root,'tsconfig.json'),JSON.stringify({compilerOptions:{target:'ES2020',strict:true},include:['*.ts']}));
  writeFileSync(path.join(root,'lib.ts'),'export interface Ticket { id: number }\nexport class Receipt implements Ticket { id=1; }\nexport function price(item: Ticket): number { return item.id; }\n');
  writeFileSync(path.join(root,'main.ts'),'import { Ticket, Receipt, price } from "./lib";\nconst entry: Ticket = new Receipt();\nexport const value = price(entry);\n');
  const checked = cases.map(({args,expected,name})=>{
    const output = execFileSync(process.execPath,[cli,'--cwd',root,'lsp',...args],{env,encoding:'utf8',timeout:20000,maxBuffer:1024*1024});
    const report = JSON.parse(output);
    assert.equal(report.source,'language-server'); assert.equal(report.action,args[0]);
    assert.equal(report.shutdown,'graceful'); assert.equal(report.truncated,false);
    assert(Array.isArray(report.result));
    const [file,line,from,to] = expected;
    assert(report.result.some(x=>x.path===file && x.range.start.line===line && x.range.end.line===line &&
      x.range.start.character===from && x.range.end.character===to && (!name || name===x.name)), 'Missing expected semantic target: '+args.join(' '));
    return {args,expected,results:report.result,shutdown:report.shutdown};
  });
  console.log(JSON.stringify({platform:process.platform,arch:process.arch,node:process.version,server:serverMeta.name,
    serverVersion:serverMeta.version,typescript:tsMeta.version,scope:'Each query launches a new local server and validates a named source range; not a whole-project recall or speed benchmark.',cases:checked},null,2));
} finally { rmSync(root,{recursive:true,force:true}); }
