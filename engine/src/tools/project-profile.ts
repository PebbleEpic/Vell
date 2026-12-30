import {Workspace} from "./workspace.js";
import {byteLength,asObject} from "../core/limits.js";
const manifests=["package.json","package-lock.json","pnpm-lock.yaml","yarn.lock","bun.lock","Cargo.toml","Cargo.lock","pyproject.toml","requirements.txt","go.mod","CMakeLists.txt","Makefile","tsconfig.json","vite.config.ts","next.config.js","next.config.mjs","next.config.ts","README.md","AGENTS.md"] as const;
export type ProjectProfile={files:string[];languages:string[];packageManagers:string[];declaredDependencies:{name:string;range:string;source:string}[];verificationCandidates:{name:string;argv:string[];evidence:string;notExecuted:true}[];notes:string[]};
function safeName(name:string){return /^[a-zA-Z0-9@._/-]{1,120}$/u.test(name)&&!name.startsWith("-");}
function range(value:unknown):value is string{return typeof value==="string"&&value.length<=160&&!/[\p{Cc}\p{Cf}]/u.test(value);}
/** Read only explicitly approved bounded root manifests. No dependency install,
 * config execution, hidden file read, command evaluation or inferred runtime health. */
export async function inspectProject(workspace:Workspace,signal?:AbortSignal):Promise<ProjectProfile>{
  const active=()=>{if(signal?.aborted)throw Error("Project inspection cancelled");};active();
  const result:ProjectProfile={files:[],languages:[],packageManagers:[],declaredDependencies:[],verificationCandidates:[],notes:[]};
  for(const file of manifests){active();try{await workspace.checked(file,"read");result.files.push(file);}catch{active();/* absent/unsafe */}}
  const files=new Set(result.files),lang=(n:string)=>{if(!result.languages.includes(n))result.languages.push(n);};
  const add=(name:string,argv:string[],evidence:string)=>result.verificationCandidates.push({name,argv,evidence,notExecuted:true});
  if(files.has("package.json")){
    lang("JavaScript/TypeScript");
    const manager=files.has("pnpm-lock.yaml")?"pnpm":files.has("yarn.lock")?"yarn":files.has("bun.lock")?"bun":"npm";
    result.packageManagers.push(manager);
    try{
      const pkg=asObject(JSON.parse(await workspace.read("package.json",65536,signal)));
      const scripts=typeof pkg.scripts==="object"&&pkg.scripts!==null&&!Array.isArray(pkg.scripts)?asObject(pkg.scripts):{};
      for(const name of ["test","build","lint","typecheck","check","format:check"])if(typeof scripts[name]==="string"&&byteLength(scripts[name] as string)<=2048)add(name,[manager,"run",name],"package.json scripts."+name+" (declared, not executed)");
      for(const section of ["dependencies","devDependencies","peerDependencies"])if(typeof pkg[section]==="object"&&pkg[section]!==null&&!Array.isArray(pkg[section])){
        for(const [name,v] of Object.entries(asObject(pkg[section]))){
          if(result.declaredDependencies.length>=80)break;
          if(safeName(name)&&range(v)&&!/[\/?#]https?:\/\//iu.test(v)&&!v.includes("://")&&!v.includes("@git"))result.declaredDependencies.push({name,range:v,source:"package.json "+section});
        }
      }
    }catch{active();result.notes.push("package.json could not be safely parsed within the read cap.");}
  }
  if(files.has("Cargo.toml")){lang("Rust");result.packageManagers.push("cargo");add("check",["cargo","check"],"Cargo.toml detected");add("test",["cargo","test"],"Cargo.toml detected");}
  if(files.has("pyproject.toml")||files.has("requirements.txt")){lang("Python");result.packageManagers.push("Python tooling");result.notes.push("Python manifest found; verify the project test framework before running a command.");}
  if(files.has("go.mod")){lang("Go");result.packageManagers.push("go");add("test",["go","test","./..."],"go.mod detected");}
  if(files.has("CMakeLists.txt")||files.has("Makefile")){lang("C/C++ or native build");result.notes.push("Native build configuration found; inspect targets before running.");}
  result.notes.push("Dependency ranges are declarations, not verified installed versions. All commands are candidates requiring separate execution approval.");
  active();return result;
}
