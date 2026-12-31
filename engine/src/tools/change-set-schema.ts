import type {ToolSchema} from "../core/types.js";

/** Lightweight discovery schema; the executor independently validates these
 * same bounds before constructing or reviewing a change. */
export const changeSetSchema:ToolSchema={
  name:"apply_changes",
  description:"Review exact hunks across 2–8 existing files before writes. Durable local journal. Roll back confirmed edits on failure only when exact state still matches; not a filesystem transaction.",
  parameters:{type:"object",additionalProperties:false,required:["files"],properties:{
    files:{type:"array",minItems:2,maxItems:8,items:{type:"object",additionalProperties:false,required:["path","hunks"],properties:{
      path:{type:"string",description:"Existing safe project-relative text file"},
      hunks:{type:"array",minItems:1,maxItems:16,items:{type:"object",additionalProperties:false,required:["old","new"],properties:{
        old:{type:"string",description:"Unique nonempty exact original text"},
        new:{type:"string",description:"Exact replacement text"}
      }}}
    }}}
  }}
};
