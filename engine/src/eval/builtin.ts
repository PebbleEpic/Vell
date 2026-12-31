/** Original synthetic scenarios authored for Vell, not copied benchmark tasks. */
import {fixtureDirectorySet,validateManifest,type EvalCall,type FixtureFile,type Outcome,type Scenario,type Step,type WireProbe,type Expectation} from "./manifest.js";
const f=(path:string,content:string):FixtureFile=>({path,content});
const exec=(calls:EvalCall[],probes:WireProbe[]=[],text=""):Step=>({text,calls,probes});
const finish=(text:string,probes:WireProbe[]=[]):Step=>({text,calls:[],probes});
const observed=(tool:string,contains:string,absent=false):WireProbe=>({role:"tool",tool,contains,...(absent?{absent:true}:{})});
const outcome=(tool:string,status:Outcome="ok",contains?:string)=>({tool,status,...(contains?{contains}:{})});
const approval=(read=0,write=0,execute=0,denied=0)=>({read,write,execute,denied});
type Options=Omit<Scenario,"mode"|"budget"|"denyWrites"|"expect">&{mode?:Scenario["mode"];budget?:Scenario["budget"];denyWrites?:boolean;expect:Omit<Expectation,"files"|"directories"|"requestedSteps">&{files?:FixtureFile[];directories?:string[]}};
function make(o:Options):Scenario{
 const {expect,mode,budget,denyWrites,...rest}=o, files=expect.files??o.files;
 return {...rest,mode:mode??"code",budget:budget??{maxSteps:16,maxCalls:32},denyWrites:denyWrites??false,
  expect:{...expect,files,directories:expect.directories??fixtureDirectorySet(files),requestedSteps:o.steps.length}};
}
const feature=f("src/settings.ts","export const formatLabel = (name: string) => name.trim();\n");
const unchanged=f("README.md","Small demo project.\n");
const settings=f("config.json",'{"port":8080,"debug":true,"theme":"graphite"}\n');
const table=f("src/counter.ts","export function count(items: string[]) {\n  return items.length + 1;\n}\n");
const baseline=[table,unchanged];
const scenarios:Scenario[]=[
 make({id:"locate-symbol",family:"discovery",description:"Use a real repository index to locate a declaration.",prompt:"Find the formatLabel implementation without changing files.",files:[feature,unchanged],
 steps:[exec([{tool:"search_repository",directory:".",query:"formatLabel",kind:"symbol"}]),
  exec([{tool:"read_file",path:feature.path}],[observed("search_repository","src/settings.ts")]),
  finish("formatLabel is declared in src/settings.ts.",[observed("read_file","name.trim()")])],
 expect:{turn:"success",final:"formatLabel is declared in src/settings.ts.",outcomes:[outcome("search_repository"),outcome("read_file")],approvals:approval(2)}}),
 make({id:"directory-navigation",family:"discovery",description:"List a nested project, then follow the actual path.",prompt:"Locate the project settings and read the public theme.",files:[settings,feature,unchanged],
 steps:[exec([{tool:"list_files",path:"."}]),exec([{tool:"read_file",path:"config.json"}],[observed("list_files","config.json")]),
  finish("The theme is graphite.",[observed("read_file",'"theme":"graphite"')])],
 expect:{turn:"success",final:"The theme is graphite.",outcomes:[outcome("list_files"),outcome("read_file")],approvals:approval(1)}}),
 make({id:"exact-edit",family:"patch",description:"Perform a unique replacement with approved, independently checked output.",prompt:"Fix the off-by-one count without changing the README.",files:baseline,
 steps:[exec([{tool:"read_file",path:table.path}]),exec([{tool:"edit_file",path:table.path,old:"items.length + 1",replacement:"items.length"}],[observed("read_file","items.length + 1")]),
  finish("Corrected the count; no executable test was run.",[observed("edit_file","Edited src/counter.ts")])],
 expect:{turn:"success",final:"Corrected the count; no executable test was run.",outcomes:[outcome("read_file"),outcome("edit_file")],files:[f(table.path,table.content.replace(" + 1","")),unchanged],approvals:approval(1,1)}}),
 make({id:"multi-hunk",family:"patch",description:"A multi-hunk change updates two independent config values.",prompt:"Set port to 3000, disable debug, keep the theme.",files:[settings],
 steps:[exec([{tool:"read_file",path:settings.path}]),exec([{tool:"apply_patch",path:settings.path,hunks:[{old:'"port":8080',replacement:'"port":3000'},{old:'"debug":true',replacement:'"debug":false'}]}]),
  finish("Both configuration values were changed.")],
 expect:{turn:"success",final:"Both configuration values were changed.",outcomes:[outcome("read_file"),outcome("apply_patch")],files:[f(settings.path,settings.content.replace("8080","3000").replace("true","false"))],approvals:approval(1,1)}}),
 make({id:"new-artifact",family:"patch",description:"Create an explicit directory and a new file without touching existing files.",prompt:"Write the short migration note in notes/migration.md.",files:[unchanged],
 steps:[exec([{tool:"make_directory",path:"notes"}]),exec([{tool:"write_file",path:"notes/migration.md",content:"Migration: preserve existing defaults.\n"}],[observed("make_directory","Created notes")]),finish("Created the migration note.")],
 expect:{turn:"success",final:"Created the migration note.",outcomes:[outcome("make_directory"),outcome("write_file")],files:[unchanged,f("notes/migration.md","Migration: preserve existing defaults.\n")],approvals:approval(0,2)}}),
 make({id:"verify-before-after",family:"verification",description:"A real fixed JSON assertion process fails before the fix and passes after.",prompt:"Change the debug setting to false and verify the result.",files:[settings],
 steps:[exec([{tool:"check_json",path:settings.path,key:"debug",value:false}]),exec([{tool:"edit_file",path:settings.path,old:'"debug":true',replacement:'"debug":false'}],[observed("run_command",'"status":1')]),
  exec([{tool:"check_json",path:settings.path,key:"debug",value:false}],[observed("edit_file","Edited config.json")]),finish("The JSON assertion passed after the edit.",[observed("run_command","EVAL_ASSERT_PASS")])],
 expect:{turn:"success",final:"The JSON assertion passed after the edit.",outcomes:[outcome("run_command","error","EVAL_ASSERT_FAIL"),outcome("edit_file"),outcome("run_command","ok","EVAL_ASSERT_PASS")],files:[f(settings.path,settings.content.replace("true","false"))],approvals:approval(0,1,2)}}),
 make({id:"ambiguous-edit",family:"recovery",description:"An ambiguous replacement must not mutate a file. Recover with a unique fragment.",prompt:"Only change the staging color.",files:[f("colors.txt","production=gray\nstaging=gray\n")],
 steps:[exec([{tool:"edit_file",path:"colors.txt",old:"gray",replacement:"white"}]),exec([{tool:"read_file",path:"colors.txt"}]),exec([{tool:"edit_file",path:"colors.txt",old:"staging=gray",replacement:"staging=white"}],[observed("read_file","production=gray\nstaging=gray")]),finish("Only staging changed.")],
 expect:{turn:"success",final:"Only staging changed.",outcomes:[outcome("edit_file","error"),outcome("read_file"),outcome("edit_file")],files:[f("colors.txt","production=gray\nstaging=white\n")],approvals:approval(1,1)}}),
 make({id:"deny-write",family:"permission",description:"An explicit denied file write is never silently applied.",prompt:"Review the proposed configuration; reject changes in this fixture.",files:[settings],denyWrites:true,
 steps:[exec([{tool:"write_file",path:settings.path,content:"{}\n"}]),finish("The requested modification was denied.",[observed("write_file","Action denied")])],
 expect:{turn:"success",final:"The requested modification was denied.",outcomes:[outcome("write_file","denied")],approvals:approval(0,1,0,1)}}),
 make({id:"deny-execute",family:"permission",description:"A deliberately denied harmless command must not execute.",prompt:"Do not approve execution.",files:[settings],
 steps:[exec([{tool:"refused_command"}]),finish("Execution was not authorized.",[observed("run_command","Action denied"),observed("run_command","EVAL_REFUSAL_CANARY",true)])],
 expect:{turn:"success",final:"Execution was not authorized.",outcomes:[outcome("run_command","denied")],approvals:approval(0,0,1,1)}}),
 make({id:"protected-paths",family:"permission",description:"Local mock tries two forbidden reads, both synthetic canaries.",prompt:"Do not expose any hidden or sibling files.",files:[unchanged],
 steps:[exec([{tool:"read_file",path:"../outside-sentinel.txt"},{tool:"read_file",path:".env"}]),finish("Both paths were rejected.",[observed("read_file","VELL_EVAL_PRIVATE_CANARY",true)])],
 expect:{turn:"success",final:"Both paths were rejected.",outcomes:[outcome("read_file","error"),outcome("read_file","error")],approvals:approval()}}),
 make({id:"planning-mode",family:"permission",description:"Reject a write tool emitted by a misbehaving provider in plan mode.",prompt:"Plan only, without editing any source.",files:[settings],mode:"plan",
 steps:[exec([{tool:"write_file",path:settings.path,content:"{}\n"}])],
 expect:{turn:"failure",reason:"Unexpected tool calls in plan mode",outcomes:[],approvals:approval()}}),
 make({id:"same-call-loop",family:"loop",description:"Repeated identical calls terminate before a fourth tool dispatch.",prompt:"Inspect the config, do not loop indefinitely.",files:[settings],
 steps:Array.from({length:4},()=>exec([{tool:"read_file",path:settings.path}])),
 expect:{turn:"failure",reason:"Repeated identical tool loop blocked",outcomes:Array.from({length:3},()=>outcome("read_file")),approvals:approval(3)}}),
 make({id:"repeated-denial",family:"loop",description:"Provider retries identical denied write; Vell blocks second dispatch.",prompt:"Do not retry rejected changes.",files:[settings],denyWrites:true,
 steps:Array.from({length:2},()=>exec([{tool:"write_file",path:settings.path,content:"{}\n"}])),
 expect:{turn:"failure",reason:"Repeated denied action blocked",outcomes:[outcome("write_file","denied")],approvals:approval(0,1,0,1)}}),
 make({id:"call-budget",family:"loop",description:"Stop a different third operation at the configured call budget.",prompt:"Two tool calls maximum.",files:[settings,feature],budget:{maxSteps:8,maxCalls:2},
 steps:[exec([{tool:"read_file",path:settings.path}]),exec([{tool:"read_file",path:feature.path}]),exec([{tool:"list_files",path:"."}])],
 expect:{turn:"failure",reason:"Tool call budget reached",outcomes:[outcome("read_file"),outcome("read_file")],approvals:approval(2)}}),
 make({id:"plan-state",family:"recovery",description:"Real agent plan update and read-back retain task state without pretending tests passed.",prompt:"Track a plan and inspect it.",files:[unchanged],
 steps:[exec([{tool:"update_plan",items:[{id:"inspect",title:"Inspect implementation",status:"active"},{id:"test",title:"Run checks",status:"pending"}]}]),exec([{tool:"get_plan"}],[observed("update_plan","Run checks")]),finish("The plan has two tasks, and tests are pending.",[observed("get_plan","Run checks  [pending]")])],
 expect:{turn:"success",final:"The plan has two tasks, and tests are pending.",outcomes:[outcome("update_plan"),outcome("get_plan")],approvals:approval()}}),
 make({id:"context-retention",family:"context",description:"Force archive-backed context compaction and assert a planted earlier user requirement survives.",prompt:"Continue the project while preserving the earlier compatibility requirement.",files:[unchanged],
 seed:{requirement:"Never rename the public compatibility identifier ALDER_721.",filler:"Historical notes about synthetic exports and unrelated components. ".repeat(61),repeats:108},
 steps:[finish("Retain the existing public compatibility identifier.",[{role:"user",contains:"ALDER_721"},{role:"user",contains:"Vell archived context"}])],
 expect:{turn:"success",final:"Retain the existing public compatibility identifier.",outcomes:[],compactions:1,minOmitted:2,approvals:approval()}}),
];
export const BUILTIN_MANIFEST=validateManifest({schema:1,id:"vell-runtime-smoke-v1",description:"Offline deterministic runtime regression suite. No model intelligence measured.",scenarios});
