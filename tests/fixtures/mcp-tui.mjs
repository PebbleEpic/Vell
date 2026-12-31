import {appendFileSync} from "node:fs";
import {createInterface} from "node:readline";
const log=process.argv[2],version="2026-07-28",cache={resultType:"complete",cacheScope:"private",ttlMs:0};
appendFileSync(log,JSON.stringify({pid:process.pid})+"\n");
createInterface({input:process.stdin}).on("line",line=>{
 const x=JSON.parse(line);
 appendFileSync(log,JSON.stringify(x)+"\n");
 let result;
 if(x.method==="server/discover")result={...cache,supportedVersions:[version],capabilities:{tools:{}},_meta:{"io.modelcontextprotocol/serverInfo":{name:"fixture",version:"1"}}};
 else if(x.method==="tools/list")result={...cache,tools:[{name:"echo",inputSchema:{type:"object"}}]};
 else if(x.method==="tools/call")result={resultType:"complete",content:[{type:"text",text:"mcp fixture result "+x.params.arguments.value}]};
 else return;
 process.stdout.write(JSON.stringify({jsonrpc:"2.0",id:x.id,result})+"\n");
});
