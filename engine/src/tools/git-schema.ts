import type {ToolSchema} from "../core/types.js";

const scalar=(description:string)=>({type:"string",description});
const schema=(name:string,description:string,properties:Record<string,unknown>,required:string[]):ToolSchema=>({name,description,parameters:{type:"object",properties,required,additionalProperties:false}});
export const gitSchemas:ToolSchema[]=[
  schema("git_status","Show Git branch and bounded status of safe project paths.",{},[]),
  schema("git_branches","List local branches with commit IDs and current branch.",{},[]),
  schema("git_history","List bounded local commit history, newest first.",{limit:{type:"integer",minimum:1,maximum:60},path:scalar("Optional safe workspace-relative file")},[]),
  schema("git_show","Inspect one local commit's metadata and optionally a safe file's patch.",{commit:scalar("HEAD or a hexadecimal commit ID"),path:scalar("Optional safe workspace-relative file")},["commit"]),
  schema("git_blame","Show committed line origins and text for a safe file, max 40 lines.",{path:scalar("Workspace-relative file"),start:{type:"integer",minimum:1},end:{type:"integer",minimum:1}},["path"]),
  schema("git_diff","Show bounded staged or unstaged Git diff for safe project paths with approval.",{staged:{type:"boolean"},path:scalar("Optional workspace-relative file")},["staged"]),
  schema("git_stage","Stage exactly one approved regular file or tracked deletion; never stage a directory or all files.",{path:scalar("Exact workspace-relative file")},["path"]),
  schema("git_unstage","Unstage exactly one approved path without modifying its working copy.",{path:scalar("Exact workspace-relative file")},["path"]),
  schema("git_branch_create","Create an approved local branch at HEAD without switching or modifying files.",{name:scalar("Safe local branch name")},["name"]),
  schema("git_branch_switch","Switch to an existing local branch only with approval and clean, safe worktree.",{name:scalar("Exact local branch name")},["name"]),
  schema("git_commit","Commit the reviewed existing index using a user-approved message; never stage or publish automatically.",{message:scalar("Explicit local commit message")},["message"]),
  schema("git_remotes","List remote names and sanitized transport/host; credentials and repository paths are omitted.",{},[]),
];
export const gitReadTools=gitSchemas.map(s=>s.name).filter(n=>!["git_stage","git_unstage","git_branch_create","git_branch_switch","git_commit"].includes(n));
