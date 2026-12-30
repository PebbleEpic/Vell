#!/usr/bin/env node
// Deterministic fixture implementing the documented JSONL event shape. Never use
// this as real model evidence or claim that a subscription was authenticated.
import fs from "node:fs";
import path from "node:path";
import {fileURLToPath} from "node:url";
const args=process.argv.slice(2),record=path.join(path.dirname(fileURLToPath(import.meta.url)),"fixture-prompts.jsonl");
if(args[0]==="--version"){console.log("codex-cli 0.170.0");process.exit(0);}
if(args[0]==="login"&&args[1]==="status"){console.log("fixture-auth-secret-sentinel");process.exit(0);}
if(args[0]!=="exec"||!args.includes("--json")||!args.includes("read-only")||args.at(-1)!=="-")process.exit(5);
const prompt=fs.readFileSync(0,"utf8");fs.appendFileSync(record,JSON.stringify({prompt,args})+"\n");
const event=o=>console.log(JSON.stringify(o));
event({type:"thread.started",thread_id:"fixture-thread"});
event({type:"turn.started"});
await new Promise(r=>setTimeout(r,80));
event({type:"item.completed",item:{id:"answer1",type:"agent_message",phase:"final_answer",text:"Managed fixture result: inspected request."}});
event({type:"turn.completed",usage:{input_tokens:18,output_tokens:7,cached_input_tokens:0}});
