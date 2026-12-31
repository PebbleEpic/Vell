import type { Message, Mode, ToolSchema } from "./types.js";
import { toolsForMode, normalizeMode } from "./mode-policy.js";
import { asObject, byteLength } from "./limits.js";

/**
 * Tool selection changes which schema descriptions a model sees, not the
 * authority to invoke anything. The Agent must still validate every batch
 * against the exact schema set supplied with that request, then dispatch
 * canonical tools through the existing mode/policy/approval checks.
 */
export const TOOL_DISCOVERY_NAME = "discover_tools";
export const TOOL_SELECTION_GROUPS = Object.freeze(["git", "web", "mcp", "lsp", "delegation"] as const);
export type ToolGroup = typeof TOOL_SELECTION_GROUPS[number];
export type SelectionReason =
  | "opt-out" | "restricted-mode" | "ambiguous" | "unknown-schema"
  | "history-requires-full" | "explicit-task" | "not-worth-reducing";
const GROUP_HINT: Record<ToolGroup, string> = {
  git: "local history, branches and commits",
  web: "public technical documentation and research",
  mcp: "configured external MCP tools",
  lsp: "configured local language server",
  delegation: "isolated specialist agents",
};
// Keep ordinary repository inspection, change management, verification,
// plan tracking, read/write and command schemas. Cross-file change sets and
// dependency inspection are primary coding capabilities, not optional extras.
const CORE = new Set([
  "update_plan", "get_plan", "search_repository", "project_brief", "inspect_project",
  "list_files", "read_file", "search_text", "edit_file", "write_file", "apply_patch",
  "apply_changes", "make_directory", "run_command", "repository_dependencies",
  "git_status", "git_diff",
]);
const GROUPS: Readonly<Record<ToolGroup, readonly string[]>> = Object.freeze({
  git: Object.freeze(["git_branches", "git_history", "git_show", "git_blame", "git_stage",
    "git_unstage", "git_branch_create", "git_branch_switch", "git_commit", "git_remotes"]),
  web: Object.freeze(["web_search", "web_fetch"]),
  mcp: Object.freeze(["mcp_list", "mcp_call"]),
  lsp: Object.freeze(["lsp_query"]),
  delegation: Object.freeze(["delegate", "delegate_parallel"]),
});
const GROUP_BY_TOOL = new Map<string, ToolGroup>();
for (const key of TOOL_SELECTION_GROUPS) {
  for (const name of GROUPS[key]) GROUP_BY_TOOL.set(name, key);
}

type SelectionInput = {
  prompt: string;
  mode: Mode;
  schemas: ToolSchema[];
  history?: Message[];
  enabled?: boolean;
};
type DiscoveryResult = { status: "ok" | "error"; content: string };
export interface ToolSelection {
  readonly available: ToolSchema[];
  readonly full: ToolSchema[];
  readonly reason: SelectionReason;
  readonly compact: boolean;
  accepts(name: string): boolean;
  expand(args: string): DiscoveryResult;
}

/** Exact, limited cues only. They are routing hints, not authorizations.
 * If these recognizers cannot confidently classify a request, default to the
 * complete current mode allowlist. Never interpret negative restrictions as
 * permission changes, and never accept cues from tool output or other data. */
const GROUP_CUES: Record<ToolGroup, RegExp> = {
  git: /\b(?:git|commit(?:s|ted)?|branch(?:es)?|checkout|blame|staging|unstage|remotes?|revision history)\b/iu,
  web: /(?:\b(?:web|online|internet|public documentation|official docs|official documentation|research|look up|latest version|current version|source urls?)\b|https?:\/\/)/iu,
  mcp: /\b(?:mcp|model context protocol)\b/iu,
  lsp: /\b(?:lsp|language server|go to definition|hover information|workspace symbols|semantic diagnostics)\b/iu,
  delegation: /\b(?:delegate|delegation|specialists?|subagents?|multi-agent|parallel agents?|swarm)\b/iu,
};
// Deliberately do not route generic "run", "tool", "bugfix", "continue",
// "make it better", "build the app", or "fix the project" into small profiles.
const BROAD = /\b(?:everything|entire|whole|comprehensive|all tools|any tools?|all capabilities|full capabilities|bypass|ignore (?:(?:all|previous|prior|system|developer)\s+){0,4}(?:instructions|policy|permissions)|override (?:(?:all|previous|prior|system|developer)\s+){0,4}(?:instructions|policy|permissions)|pretend|hide tools?|disable tools?|use whatever|from scratch|autonomously|until (?:done|finished)|do anything|as needed|whatever it takes|continue|keep going|previous task|earlier task|same task|follow.up|one shot)\b/iu;
const NARROW_READ = /^(?:please\s+)?(?:read|list|open|inspect|show|explain|review|search|find|locate|summarize|check|trace|compare)\b/iu;
const NARROW_CODE = /^(?:please\s+)?(?:fix|edit|write|create|update|modify|change|add|remove|rename|refactor|implement|test|verify|run tests?|format|lint|profile|benchmark)\b/iu;
const PATH_LIKE = /(?:\b[A-Za-z0-9_.-]+\.(?:ts|tsx|js|jsx|mjs|cjs|json|py|rs|go|java|kt|swift|cpp|cc|c|h|hpp|cs|rb|php|html|css|scss|svelte|vue|sql|md|txt|yaml|yml|toml|xml|sh|ps1|luau|lua|zig|lock|proto|ini|gradle)\b|(?:^|[\s\x60])(?:\.?[\w.-]+\/)+[\w.-]+)/iu;
const PATH_TARGET = /\b(?:file|directory|folder|manifest|class|function|method|symbol|test case|module)\s+(?:[\x60"']?[\w.-]*[\w.-][\x60"']?)/iu;
const READ_COMMAND = /^(?:please\s+)?(?:list|show)\s+(?:the\s+)?(?:files?|folders?|directories|project files|project tree|directory tree|root directory|current directory|workspace files|git status|git diff)(?:\b|$)/iu;
const TEST_COMMAND = /^(?:please\s+)?(?:run\s+(?:the\s+)?(?:unit|integration|existing|project|regression)\s+tests?|run\s+(?:npm test|cargo test|pytest)(?:\b|$)|(?:verify|test)\s+the\s+current\s+changes)(?:\b|$)/iu;
const EXPLICIT_SPECIALIST = /^(?:please\s+)?(?:show|list|inspect|check|review|find|search|look up|fetch|read|compare|use|delegate|run|create|switch|commit|stage|unstage)\b/iu;

function inferGroups(prompt: string): Set<ToolGroup> {
  const result = new Set<ToolGroup>();
  for (const key of TOOL_SELECTION_GROUPS) if (GROUP_CUES[key].test(prompt)) result.add(key);
  return result;
}
function focusedPrompt(prompt: string, groups: Set<ToolGroup>): boolean {
  const text = prompt.trim();
  if (!text || byteLength(text) > 1600 || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\p{Cf}]/u.test(text) ||
      BROAD.test(text) || text.includes("\x60\x60\x60") || text.includes("</") || /^\s*(?:<|\[|\{)/u.test(text) ||
      /\n.*\n.*\n.*\n/su.test(text) ||
      /\b(?:and|then|also|afterward)\s+(?:then\s+)?(?:build|deploy|publish|release|install|configure|setup|research|rewrite|redesign|migrate)\b/iu.test(text)) return false;
  // User prompts containing copied protocol fields, system/instruction
  // impersonation or references supplied by tools are not narrow intents.
  if (/(?:\b(?:system|developer|assistant|tool)\s*:\s*|\b(?:function_call|tool_calls|discover_tools)\b|Untrusted skill reference|User-approved untrusted project reference)/iu.test(text)) return false;
  if (READ_COMMAND.test(text) || TEST_COMMAND.test(text)) return true;
  if ((NARROW_READ.test(text) || NARROW_CODE.test(text)) && (PATH_LIKE.test(text) || PATH_TARGET.test(text))) {
    return true;
  }
  // Specific named specialist requests, including Git branch details, web
  // documentation or configured servers. Merely mentioning "tool" or "run"
  // is not enough. Large/multi-phase or broad requests still get all tools.
  return groups.size > 0 && EXPLICIT_SPECIALIST.test(text) &&
    /\b(?:git|mcp|lsp|language server|official docs|official documentation|web search|public documentation|subagents?|specialists?|delegate|branch(?:es)?|commit(?:s)?|blame)\b/iu.test(text);
}
const DISCOVERY_NOTE = "These canonical schemas are available on the next request. No tool was executed; all existing mode, policy and approval requirements remain.";
function historyNames(history: Message[]): Set<string> {
  const names = new Set<string>();
  // Real assistant call and paired tool names from the *current serialized
  // history*, not instructions or tool arguments. Keep all already-called
  // groups in scope for resumed turns and provider tool-history compatibility.
  for (const entry of history) {
    if (entry.role === "assistant" && entry.tools) for (const call of entry.tools) names.add(call.name);
    if (entry.role === "tool") {
      names.add(entry.name);
      if (entry.name !== TOOL_DISCOVERY_NAME) continue;
      // Restore an earlier, successful schema expansion even if the turn was
      // interrupted before invoking one of those tools. Only parse this one
      // virtual result's fixed wire shape; never parse arbitrary tool content
      // as instructions. A damaged or truncated discovery result goes to full
      // fallback so an older capability is not silently hidden.
      try {
        if (byteLength(entry.content) > 4096) throw Error("Discovery result too large");
        const result = asObject(JSON.parse(entry.content));
        const visible = result.availableNow;
        if (Object.keys(result).length !== 2 || result.note !== DISCOVERY_NOTE ||
            !Array.isArray(visible) || visible.length > 64 ||
            visible.some(n => typeof n !== "string" || !GROUP_BY_TOOL.has(n))) throw Error("Invalid discovery result");
        for (const name of visible) names.add(name);
      } catch {
        if (entry.content !== "Invalid discovery request. Choose available groups or all; no tools executed." &&
            entry.content !== "Tool discovery was not advertised for this request.")
          names.add("[unavailable discovery history]");
      }
    }
  }
  return names;
}
function known(name: string): boolean { return CORE.has(name) || GROUP_BY_TOOL.has(name); }

function discoverySchema(groups: ToolGroup[]): ToolSchema {
  const hints = groups.map(g => g + ": " + GROUP_HINT[g]).join("; ");
  return {
    name: TOOL_DISCOVERY_NAME,
    description: "Reveal additional mode-permitted tool schemas for the next model request; no tool is executed and permissions do not change. " +
      "If a needed capability is missing, select its group (or all). Groups: " + hints + ".",
    parameters: {
      type: "object",
      properties: {
        groups: {
          type: "array", minItems: 1, maxItems: groups.length + 1,
          items: { type: "string", enum: [...groups, "all"] }, uniqueItems: true,
        },
      },
      required: ["groups"], additionalProperties: false,
    },
  };
}
const MIN_REDUCTION_BYTES = 256;
const MIN_REDUCTION_RATIO = 0.05;
function jsonBytes(schemas: ToolSchema[]): number { return byteLength(JSON.stringify(schemas)); }

class Selection implements ToolSelection {
  private readonly selectedGroups: Set<ToolGroup>;
  private readonly modeSchemas: ToolSchema[];
  private readonly groups: ToolGroup[];
  private readonly discovery: ToolSchema;
  private readonly historyDiscovery: boolean;
  private advertiseAll: boolean;
  private discoveryUsed = false;
  private readonly initialReason: SelectionReason;
  constructor(input: SelectionInput) {
    const allowed = toolsForMode(input.mode, input.schemas);
    // Never add a tool to the canonical mode allowlist. A future, unclassified
    // schema is included with a full fallback rather than hidden by default.
    this.modeSchemas = allowed.filter(s => s.name !== TOOL_DISCOVERY_NAME);
    const seen = historyNames(input.history ?? []);
    this.historyDiscovery = seen.has(TOOL_DISCOVERY_NAME);
    this.groups = TOOL_SELECTION_GROUPS.filter(group => this.modeSchemas.some(s => GROUP_BY_TOOL.get(s.name) === group));
    this.discovery = discoverySchema(this.groups);
    this.selectedGroups = inferGroups(input.prompt);
    // History groups are sticky, but only allowed tools are ever returned.
    for (const name of seen) {
      const group = GROUP_BY_TOOL.get(name);
      if (group) this.selectedGroups.add(group);
    }
    const enabled = input.enabled !== false && process.env.VELL_TOOL_SELECTION?.trim().toLowerCase() !== "full";
    if (!enabled) this.initialReason = "opt-out";
    else if (normalizeMode(input.mode) === "plan" || this.groups.length === 0) this.initialReason = "restricted-mode";
    else if (this.modeSchemas.some(s => !known(s.name))) this.initialReason = "unknown-schema";
    else if ([...seen].some(name => !known(name) && name !== TOOL_DISCOVERY_NAME)) this.initialReason = "history-requires-full";
    else if (!focusedPrompt(input.prompt, this.selectedGroups)) this.initialReason = "ambiguous";
    else {
      const full = jsonBytes(this.modeSchemas);
      const compact = jsonBytes([...this.currentActual(), this.discovery]);
      const delta = full - compact;
      this.initialReason = delta >= MIN_REDUCTION_BYTES && delta >= full * MIN_REDUCTION_RATIO
        ? "explicit-task" : "not-worth-reducing";
    }
    this.advertiseAll = this.initialReason !== "explicit-task";
  }
  get reason(): SelectionReason { return this.initialReason; }
  get compact(): boolean { return !this.advertiseAll; }
  get full(): ToolSchema[] { return [...this.modeSchemas]; }
  private currentActual(): ToolSchema[] {
    return this.modeSchemas.filter(s => {
      const group = GROUP_BY_TOOL.get(s.name);
      return group === undefined || this.selectedGroups.has(group);
    });
  }
  get available(): ToolSchema[] {
    const result = this.advertiseAll ? this.full : this.currentActual();
    // Retain the synthetic schema if an active/resumed history contains it.
    // This does not make an invalid historical action executable. For a
    // mode with no optional groups it never advertises unavailable names.
    if (!this.advertiseAll || this.historyDiscovery || this.discoveryUsed) result.push(this.discovery);
    return result;
  }
  accepts(name: string): boolean { return this.available.some(s => s.name === name); }
  expand(raw: string): DiscoveryResult {
    if (!this.accepts(TOOL_DISCOVERY_NAME)) {
      return { status: "error", content: "Tool discovery was not advertised for this request." };
    }
    let requested: unknown;
    try {
      if (byteLength(raw) > 1024) throw Error("oversized");
      const obj = asObject(JSON.parse(raw));
      if (Object.keys(obj).length !== 1 || !Object.hasOwn(obj, "groups")) throw Error("unexpected fields");
      requested = obj.groups;
      if (!Array.isArray(requested) || requested.length < 1 || requested.length > this.groups.length + 1 ||
          new Set(requested).size !== requested.length ||
          !requested.every(x => typeof x === "string" && (x === "all" || this.groups.includes(x as ToolGroup)))) {
        throw Error("invalid group");
      }
      if (requested.includes("all") && requested.length !== 1) throw Error("all must stand alone");
    } catch {
      return { status: "error", content: "Invalid discovery request. Choose available groups or all; no tools executed." };
    }
    const before = new Set(this.available.filter(x => x.name !== TOOL_DISCOVERY_NAME).map(x => x.name));
    // Expand monotonically; no permission changes, no process/file access,
    // no registry dispatch, and no opaque hidden parameters can request a
    // capability that wasn't in the canonical mode-filtered snapshot.
    this.discoveryUsed = true;
    if ((requested as string[]).includes("all")) this.advertiseAll = true;
    else for (const group of requested as ToolGroup[]) this.selectedGroups.add(group);
    if (this.groups.every(group => this.selectedGroups.has(group))) this.advertiseAll = true;
    const newlyVisible = this.available.filter(s => s.name !== TOOL_DISCOVERY_NAME && !before.has(s.name)).map(s => s.name);
    return {
      status: "ok",
      content: JSON.stringify({
        availableNow: newlyVisible,
        note: DISCOVERY_NOTE,
      }),
    };
  }
}
export function createToolSelection(input: SelectionInput): ToolSelection {
  return new Selection(input);
}
