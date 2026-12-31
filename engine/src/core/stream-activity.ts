import type {StreamActivity} from "./types.js";
/** Labels describe observed transport events, never a model's private thoughts. */
export function streamActivityLabel(event:StreamActivity):string{
 switch(event.phase){
  case "connected":return "Connected · waiting for visible response";
  case "buffered":return "Buffered response · no token stream";
  case "reasoning":return "Provider reported reasoning activity";
  case "tool_arguments":return "Receiving tool request"+(event.toolCount===undefined?"":event.toolCount===1?" (1)":" ("+event.toolCount+")");
  case "awaiting_finish":return "Response ending · waiting for provider confirmation";
 }
}
