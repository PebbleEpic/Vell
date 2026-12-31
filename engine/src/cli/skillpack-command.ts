import type { Approve } from "../core/types.js";
import { safeTerminal, byteLength } from "../core/limits.js";
import { Sessions } from "../core/session.js";
import { draftFromSession } from "../skillpacks/draft.js";
import type { Workspace } from "../tools/workspace.js";
import {
  readLocalCandidate, packKey, warningsFor, examplesFor, normalizeContent,
  serializePack, PACK_LIMITS, type SkillPack, type PackContent, type ImportCandidate,
} from "../skillpacks/manifest.js";
import { SkillpackStore } from "../skillpacks/store.js";
import { searchSkillpacks, evaluatePack, selectSkillpackContext } from "../skillpacks/context.js";

export interface SkillpackUI {
  interactive: boolean;
  info(text: string): void;
  approve: Approve;
}
const HELP = [
  "vell skillpack list | search QUERY | show NAME[@VERSION] | validate PATH",
  "vell skillpack import PATH | evaluate NAME[@VERSION] | preview NAME[@VERSION] QUERY",
  "vell skillpack export NAME[@VERSION] NEW_JSON_PATH | uninstall NAME@VERSION",
  "vell skillpack draft NAME DESCRIPTION WORKFLOW_MD | capture NAME DESCRIPTION SESSION_UUID",
  "Local, reviewed, workspace-scoped Markdown snapshots. No scripts, network fetches or automatic instruction activation.",
  "NAME selects the latest version. Uninstall requires an exact version.",
  "Paths are project-relative. See /skillpack attach in chat for explicit reference use.",
].join("\n");
function describe(pack: PackContent): string {
  const warnings = warningsFor(pack);
  return safeTerminal([
    packKey(pack.manifest) + " · " + pack.manifest.description,
    "SHA-256: " + pack.digest,
    "Tags: " + (pack.manifest.tags.join(", ") || "none"),
    ...pack.files.map(f => "  " + f.path + " · " + byteLength(f.content) + " bytes"),
    "Deterministic examples: " + examplesFor(pack).length,
    warnings.length ? "Review signals (heuristic, not security clearance):\n" +
      warnings.map(w => "  " + w.path + " · " + w.label).join("\n") :
      "No configured review signals matched; content is still untrusted.",
  ].join("\n"));
}
function preview(pack: PackContent): string {
  return safeTerminal(describe(pack) + "\nExact snapshot contents (escaped JSON):\n" +
    pack.files.map(f => JSON.stringify(f)).join("\n"));
}
function mutation(ui: SkillpackUI, save: boolean) {
  if (!save) throw Error("Skillpack persistence is unavailable with --no-save");
  if (!ui.interactive) throw Error("This skillpack action requires an interactive approval terminal");
}
function makePack(candidate: ImportCandidate, relative: string): SkillPack {
  return {
    ...candidate.content,
    origin: { kind: candidate.kind, source: relative, importedAt: new Date().toISOString(),
      ...(candidate.claimedAttribution ? { attributedTo: candidate.claimedAttribution } : {}) },
  };
}
async function installReviewed(candidate: ImportCandidate, source: string, reread: () => Promise<ImportCandidate>,
  ui: SkillpackUI, store: SkillpackStore): Promise<number> {
  const pack = makePack(candidate, source);
  // Serialize before review to reject oversize or invalid bundles without
  // creating state or engaging the user in an unfinishable approval.
  serializePack(pack);
  if (!await ui.approve({
    title: "Save local skillpack " + packKey(pack.manifest),
    detail: "Source: " + source + "\n" +
      (candidate.claimedAttribution ? "Claimed attribution: " + candidate.claimedAttribution + "\n" : "") +
      preview(pack) + "\nSaving does not execute or authorize instructions. Each future attachment requires separate review.",
    risk: "write",
  })) return 1;
  const confirmed = await reread();
  if (confirmed.content.digest !== candidate.content.digest ||
      confirmed.kind !== candidate.kind || confirmed.claimedAttribution !== candidate.claimedAttribution)
    throw Error("Skill source changed while awaiting approval; review a fresh snapshot");
  const outcome = await store.install(pack);
  ui.info((outcome === "installed" ? "Saved " : "Already installed ") + packKey(pack.manifest) +
    " · " + pack.digest.slice(0, 12) + " · reference only");
  return 0;
}
export async function runSkillpackCommand(values: string[], ui: SkillpackUI, workspace: Workspace, save = true): Promise<number> {
  const [action, ...args] = values;
  const count = (n: number) => { if (args.length !== n) throw Error(HELP); };
  const store = SkillpackStore.open(workspace);
  if (!action || action === "help") { count(0); ui.info(HELP); return 0; }
  if (action === "list") {
    count(0);
    const rows = await store.list();
    ui.info(safeTerminal(rows.length ? rows.map(p => packKey(p.manifest) + " · " + p.manifest.description +
      " · " + p.count + " files · local reference").join("\n") : "No saved skillpacks."));
    return 0;
  }
  if (action === "search") {
    if (!args.length) throw Error(HELP);
    const rows = searchSkillpacks(await store.list(), args.join(" "));
    ui.info(safeTerminal(rows.length ? rows.map(r => packKey(r.metadata.manifest) + " · " +
      r.metadata.manifest.description + " · relevance " + r.score).join("\n") : "No lexical matches."));
    return 0;
  }
  if (action === "validate") {
    count(1);
    const candidate = await readLocalCandidate(workspace, args[0]!);
    ui.info(describe(candidate.content) + "\nStructure and digest validated. No skill installed or executed.");
    return 0;
  }
  if (action === "import") {
    count(1); mutation(ui, save);
    const read = () => readLocalCandidate(workspace, args[0]!);
    return installReviewed(await read(), args[0]!, read, ui, store);
  }
  if (action === "draft") {
    count(3); mutation(ui, save);
    const [name, description, source] = args as [string, string, string];
    // Draft creation is deliberately user-authored, not an implicit session
    // capture or claim that a workflow has been learned/validated.
    const read = async (): Promise<ImportCandidate> => ({ kind: "draft",
      content: normalizeContent({ schema: 1, name, version: "0.0.0", description, tags: [] },
        [{ path: "SKILL.md", content: await workspace.read(source, PACK_LIMITS.fileBytes) }]),
    });
    return installReviewed(await read(), source, read, ui, store);
  }
  if (action === "capture") {
    count(3); mutation(ui, save);
    const [name, description, sessionId] = args as [string, string, string];
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u.test(sessionId)) throw Error("Capture requires an exact saved session UUID");
    const sessions = await Sessions.open(workspace.root);
    const read = async () => draftFromSession(await sessions.load(sessionId), name, description);
    return installReviewed(await read(), "session/" + sessionId, read, ui, store);
  }
  if (action === "show") {
    count(1);
    const pack = await store.get(args[0]!);
    ui.info(preview(pack) + "\nOrigin: " + safeTerminal(JSON.stringify(pack.origin)));
    return 0;
  }
  if (action === "preview") {
    if (args.length < 2) throw Error(HELP);
    const selected = selectSkillpackContext(await store.get(args[0]!), args.slice(1).join(" "));
    ui.info(safeTerminal(selected.text) + "\nSelected " + selected.bytes + " bytes · " + selected.included.join(", ") +
      (selected.excluded.length ? "\nNot selected: " + selected.excluded.join(", ") : "") +
      "\nPreview only; no model request.");
    return 0;
  }
  if (action === "evaluate") {
    count(1);
    const cases = evaluatePack(await store.get(args[0]!));
    if (!cases.length) { ui.info("No deterministic evaluation fixtures; not evaluated."); return 1; }
    const passed = cases.filter(c => c.pass).length;
    ui.info(safeTerminal(cases.map(c => (c.pass ? "PASS" : "FAIL") + " · " + c.name + " · " +
      c.bytes + " bytes · " + c.included.join(", ") + (c.failures.length ? " · " + c.failures.join("; ") : "")).join("\n") +
      "\n" + passed + "/" + cases.length + " retrieval fixtures passed. Not a live-model quality score."));
    return passed === cases.length ? 0 : 1;
  }
  if (action === "export") {
    count(2); mutation(ui, save);
    const pack = await store.get(args[0]!);
    if (!args[1]!.endsWith(".json")) throw Error("Use a new workspace-relative .json output path");
    const body = serializePack(pack);
    const checked = await workspace.checked(args[1]!, "write");
    if (checked.exists) throw Error("Export target already exists");
    if (!await ui.approve({
      title: "Export " + packKey(pack.manifest),
      detail: "Write " + byteLength(body) + " UTF-8 bytes to " + args[1] +
        "\nDigest " + pack.digest + "\nPreserves complete Markdown content and immutable local origin. Does not execute content or overwrite files.",
      risk: "write",
    })) return 1;
    await workspace.atomicWrite(args[1]!, null, body);
    ui.info("Exported " + args[1] + " · " + pack.digest.slice(0, 12));
    return 0;
  }
  if (action === "uninstall") {
    count(1); mutation(ui, save);
    const pack = await store.get(args[0]!);
    if (packKey(pack.manifest) !== args[0]) throw Error("Uninstall requires exact NAME@VERSION");
    if (!await ui.approve({
      title: "Uninstall local skillpack",
      detail: packKey(pack.manifest) + "\nOrigin: " + pack.origin.source + "\nDigest: " + pack.digest +
        "\nOnly this saved version will be removed; project files and other versions remain.",
      risk: "write",
    })) return 1;
    await store.uninstall(args[0]!, pack.digest);
    ui.info("Uninstalled " + packKey(pack.manifest));
    return 0;
  }
  throw Error(HELP);
}
