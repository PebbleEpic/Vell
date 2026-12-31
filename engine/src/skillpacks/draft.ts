import { normalizeContent, safeString, type ImportCandidate } from "./manifest.js";
import type { Session } from "../core/session.js";

/** Derive a bounded first draft from plan and journal, not raw messages,
 * command arguments, file contents, tool results, model reasoning or API keys.
 * A plan is agent-reported; even a completed plan is not proof of correctness.
 * Nothing is saved by this function. The caller presents the exact candidate
 * to the user, checks the source again and obtains approval before persisting. */
export function draftFromSession(session: Pick<Session, "id" | "interrupted" | "plan" | "journal">,
  name: string, description: string): ImportCandidate {
  const completed = session.plan.filter(item => item.status === "done");
  if (session.interrupted || !completed.length || session.plan.some(item => item.status !== "done"))
    throw Error("Capture requires a non-interrupted session with a complete recorded plan. Use a manual draft for unfinished work.");
  const title = safeString(description, 512, "draft description");
  // Do not infer that a successful command implies a successful objective. No
  // command, argument, result text, timestamps or IDs are retained in the body.
  const journal = session.journal;
  const ok = journal.filter(j => j.status === "ok").length;
  const error = journal.filter(j => j.status === "error").length;
  const denied = journal.filter(j => j.status === "denied").length;
  const cancelled = journal.filter(j => j.status === "cancelled").length;
  const tools = ok + error + denied + cancelled;
  const steps = completed.map(item => "- " + JSON.stringify(safeString(item.title, 240, "recorded plan item", true)));
  const markdown = [
    "# " + name, "", title, "",
    "Draft from one recorded session. This is a proposed reusable checklist, not a verified best practice.",
    "The prior plan was marked complete by the agent; completion is not independent evidence.",
    "",
    "## Candidate checklist (agent-reported plan)",
    ...steps, "",
    "## Historical execution summary",
    "The bounded local journal recorded " + tools + " completed tool outcomes (" +
      ok + " ok, " + error + " error, " + denied + " denied, " + cancelled + " cancelled).",
    "These counts do not establish correctness. No raw commands, tool output or conversations were retained.",
    "",
    "## Before reuse",
    "- Confirm this checklist applies to the current user objective and environment.",
    "- Inspect the current project and revise the plan when conditions differ.",
    "- Obtain required approvals for consequential actions; never replay denied tools.",
    "- Run suitable independent checks and report actual evidence and unresolved issues.",
    "- Review and revise this draft after evaluation with representative tasks.",
  ].join("\n");
  return {
    content: normalizeContent({schema:1,name,version:"0.0.0",description:title,tags:["draft"]},
      [{path:"SKILL.md",content:markdown}]),
    kind: "session-draft",
  };
}
