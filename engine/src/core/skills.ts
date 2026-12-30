import type {Workspace} from "../tools/workspace.js";
export type SkillInfo={name:string;path:string;description:string};
export async function listSkills(workspace:Workspace):Promise<SkillInfo[]>{
  let entries:string[];
  try{entries=(await workspace.list("skills",100)).files;}catch{return [];}
  const out:SkillInfo[]=[];
  for(const entry of entries){
    if(!entry.endsWith("/"))continue;
    const name=entry.slice(0,-1);if(!/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/u.test(name))continue;
    const path="skills/"+name+"/SKILL.md";
    try{
      await workspace.checked(path,"read");
      // The list reveals only local skill names; content is read on explicit selection.
      out.push({name,path,description:"Local project skill"});
    }catch{/* absent or unsafe */}
  }
  return out;
}
export async function loadSkill(workspace:Workspace,name:string):Promise<string>{
  if(!/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/u.test(name))throw Error("Invalid skill name");
  return await workspace.read("skills/"+name+"/SKILL.md",32*1024);
}
