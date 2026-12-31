#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import {fileURLToPath} from "node:url";
const args=process.argv.slice(2),root=path.dirname(fileURLToPath(import.meta.url)),record=path.join(root,"continuity.jsonl");
if(args[0]==="--version"){console.log("codex-cli 0.170.0");process.exit(0);}
if(args[0]==="login"&&args[1]==="status")process.exit(0);
if(args[0]!=="exec"||!args.includes("--json")||!args.includes("read-only")||args.at(-1)!=="-")process.exit(5);
const old=fs.existsSync(record)?fs.readFileSync(record,"utf8").trim().split("\n").filter(Boolean).map(JSON.parse):[];
const prompt=fs.readFileSync(0,"utf8"),uuid="01234567-89ab-cdef-0123-"+String(old.length+1).padStart(12,"0"),resume=args.includes("resume");
const thread=resume?args.at(-2):uuid;
fs.appendFileSync(record,JSON.stringify({args,prompt,thread,resume})+"\n");
const e=obj=>console.log(JSON.stringify(obj));
e({type:"thread.started",thread_id:thread});e({type:"turn.started"});
if(prompt==="Trigger fixture failure"){e({type:"turn.failed"});process.exit(1);}
e({type:"item.completed",item:{id:"a1",type:"agent_message",phase:"final_answer",text:resume?"Continued exact Codex fixture thread.":"Started new Codex fixture thread."}});
e({type:"turn.completed",usage:{input_tokens:21,output_tokens:9}});
