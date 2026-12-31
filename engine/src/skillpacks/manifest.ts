import { createHash } from "node:crypto";
import { lstat, opendir } from "node:fs/promises";
import { asObject, byteLength } from "../core/limits.js";
import { validRelative, type Workspace } from "../tools/workspace.js";

export const PACK_LIMITS = Object.freeze({
  files: 32, directories: 16, depth: 4, fileBytes: 24 * 1024,
  contentBytes: 64 * 1024, bundleBytes: 128 * 1024,
  packs: 48, queryBytes: 1024, contextBytes: 16 * 1024, references: 5,
  examples: 24, descriptionBytes: 512,
});
export const slugPattern = /^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/u;
export const versionPattern = /^(?:0|[1-9][0-9]{0,5})\.(?:0|[1-9][0-9]{0,5})\.(?:0|[1-9][0-9]{0,5})$/u;
const invalidControls = /[\p{Cf}\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f\u2028\u2029\ud800-\udfff]/u;
export interface Manifest {
  schema: 1;
  name: string;
  version: string;
  description: string;
  tags: string[];
}
export interface SkillFile { path: string; content: string }
export interface SkillExample { name: string; query: string; budgetBytes: number; include: string[]; exclude: string[] }
export interface PackContent { manifest: Manifest; files: SkillFile[]; digest: string }
export interface Origin {
  kind: "directory" | "bundle" | "draft" | "session-draft";
  source: string;
  importedAt: string;
  // If a pack was exported, preserve the earlier attribution as claimed data,
  // not proof that a particular third party authored or signed the content.
  attributedTo?: string;
}
export interface SkillPack extends PackContent { origin: Origin }
const lexical = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0;
export const hashPack = (manifest: Manifest, files: SkillFile[]) =>
  createHash("sha256").update(JSON.stringify({ manifest, files })).digest("hex");
export const packKey = (manifest: Manifest) => manifest.name + "@" + manifest.version;
export function safeString(value: unknown, max: number, label: string, multiline = false): string {
  if (typeof value !== "string" || value.trim() === "" || byteLength(value) > max ||
      invalidControls.test(value) || (!multiline && /[\r\n\t]/u.test(value))) throw Error("Invalid " + label);
  // Reject unpaired CR (can obscure review in terminals).
  if (/\r(?!\n)/u.test(value)) throw Error("Invalid carriage return in " + label);
  return value;
}
function exact(obj: Record<string, unknown>, keys: readonly string[], label: string) {
  if (Object.keys(obj).some(k => !keys.includes(k))) throw Error("Unsupported field in " + label);
}
function slug(value: unknown, label: string): string {
  if (typeof value !== "string" || !slugPattern.test(value)) throw Error("Invalid " + label);
  return value;
}
export function decodeManifest(value: unknown): Manifest {
  const obj = asObject(value);
  exact(obj, ["schema", "name", "version", "description", "tags"], "manifest");
  if (obj.schema !== 1) throw Error("Unsupported skillpack schema");
  if (typeof obj.version !== "string" || !versionPattern.test(obj.version)) throw Error("Invalid skill version");
  if (!Array.isArray(obj.tags) || obj.tags.length > 12) throw Error("Invalid skill tags");
  const tags = obj.tags.map(t => slug(t, "skill tag")).sort(lexical);
  if (new Set(tags).size !== tags.length) throw Error("Duplicate skill tag");
  return {
    schema: 1, name: slug(obj.name, "skill name"), version: obj.version,
    description: safeString(obj.description, PACK_LIMITS.descriptionBytes, "description"), tags,
  };
}
function portableChunk(chunk: string): boolean {
  return /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,95}$/u.test(chunk) && !chunk.endsWith(".");
}
export function skillFilePath(relative: string): boolean {
  if (!validRelative(relative) || relative.split("/").length > PACK_LIMITS.depth ||
      !relative.split("/").every(portableChunk)) return false;
  if (relative === "SKILL.md") return true;
  return /^references\/(?:[a-zA-Z0-9][a-zA-Z0-9_.-]*\/)*[a-zA-Z0-9][a-zA-Z0-9_.-]*\.md$/u.test(relative) ||
    /^examples\/[a-zA-Z0-9][a-zA-Z0-9_.-]*\.json$/u.test(relative);
}
function decodeExample(content: string, availableRefs: string[]): SkillExample {
  const o = asObject(JSON.parse(content));
  exact(o, ["name", "query", "budgetBytes", "include", "exclude"], "example");
  if (!Number.isSafeInteger(o.budgetBytes) || (o.budgetBytes as number) < 256 ||
      (o.budgetBytes as number) > PACK_LIMITS.contextBytes) throw Error("Invalid evaluation budget");
  const list = (v: unknown): string[] => {
    if (!Array.isArray(v) || v.length > PACK_LIMITS.files ||
        !v.every(p => typeof p === "string" && availableRefs.includes(p))) throw Error("Invalid evaluation reference");
    if (new Set(v).size !== v.length) throw Error("Duplicate evaluation reference");
    return v;
  };
  const include = list(o.include), exclude = list(o.exclude);
  if (include.some(x => exclude.includes(x)) || include.length + exclude.length === 0) throw Error("Invalid evaluation assertions");
  return {
    name: safeString(o.name, 128, "example name"), query: safeString(o.query, PACK_LIMITS.queryBytes, "evaluated query"),
    budgetBytes: o.budgetBytes as number, include, exclude,
  };
}
export function examplesFor(pack: PackContent): SkillExample[] {
  const refs = pack.files.map(x => x.path).filter(p => p.startsWith("references/") || p === "SKILL.md");
  const examples = pack.files.filter(x => x.path.startsWith("examples/")).map(x => decodeExample(x.content, refs));
  if (examples.length > PACK_LIMITS.examples || new Set(examples.map(e => e.name)).size !== examples.length)
    throw Error("Too many or duplicate evaluation examples");
  return examples;
}
export function normalizeContent(manifest: unknown, entries: unknown): PackContent {
  const m = decodeManifest(manifest);
  if (!Array.isArray(entries) || !entries.length || entries.length > PACK_LIMITS.files) throw Error("Invalid skill file count");
  let bytes = 0;
  const seen = new Set<string>();
  const tree = new Map<string, { spelling: string; directory: boolean }>();
  const files = entries.map(value => {
    const obj = asObject(value);
    exact(obj, ["path", "content"], "skill file");
    if (typeof obj.path !== "string" || !skillFilePath(obj.path)) throw Error("Unsupported skill file path");
    const name = obj.path.toLowerCase();
    if (seen.has(name)) throw Error("Duplicate or case-colliding skill path");
    seen.add(name);
    const parts = obj.path.split("/");
    for (let i = 1; i <= parts.length; i++) {
      const spelling = parts.slice(0, i).join("/");
      const key = spelling.toLowerCase(), directory = i < parts.length, previous = tree.get(key);
      if (previous && (previous.spelling !== spelling || previous.directory !== directory))
        throw Error("Case-colliding path component or conflicting file/directory");
      tree.set(key, { spelling, directory });
    }
    const content = safeString(obj.content, PACK_LIMITS.fileBytes, "skill file content", true);
    bytes += byteLength(content);
    if (bytes > PACK_LIMITS.contentBytes) throw Error("Skill content exceeds byte budget");
    return { path: obj.path, content };
  }).sort((a, b) => lexical(a.path, b.path));
  if (!files.some(f => f.path === "SKILL.md")) throw Error("SKILL.md is required");
  const result = { manifest: m, files, digest: hashPack(m, files) };
  examplesFor(result);
  return result;
}
export function decodeOrigin(value: unknown): Origin {
  const o = asObject(value);
  exact(o, ["kind", "source", "importedAt", "attributedTo"], "origin");
  if (o.kind !== "directory" && o.kind !== "bundle" && o.kind !== "draft" && o.kind !== "session-draft") throw Error("Invalid skill origin");
  const source = safeString(o.source, 1024, "origin path");
  if (!validRelative(source)) throw Error("Unsafe skill origin");
  const importedAt = safeString(o.importedAt, 32, "import timestamp");
  if (!Number.isFinite(Date.parse(importedAt)) || new Date(importedAt).toISOString() !== importedAt)
    throw Error("Invalid import timestamp");
  return { kind: o.kind, source, importedAt,
    ...(o.attributedTo === undefined ? {} : { attributedTo: safeString(o.attributedTo, 1024, "claimed attribution") }) };
}
export function decodePack(value: unknown): SkillPack {
  const obj = asObject(value);
  exact(obj, ["manifest", "files", "digest", "origin"], "stored pack");
  const content = normalizeContent(obj.manifest, obj.files);
  if (obj.digest !== content.digest) throw Error("Skill digest mismatch");
  return { ...content, origin: decodeOrigin(obj.origin) };
}
export function serializePack(pack: SkillPack): string {
  const result = JSON.stringify(decodePack(pack));
  if (byteLength(result) > PACK_LIMITS.bundleBytes) throw Error("Serialized skill pack exceeds bundle budget");
  return result;
}
function inferredManifest(dir: string, markdown: string): Manifest {
  // Deliberately not a general-purpose YAML parser: only two plain/quoted
  // single-line strings, no tags, aliases, interpolation or executable hooks.
  const lines = markdown.replace(/^\uFEFF/u, "").split(/\r?\n/u);
  let name = dir.split("/").at(-1) ?? "", description = "Local Markdown workflow";
  if (lines[0] === "---") {
    const end = lines.slice(1, 65).indexOf("---");
    if (end < 0) throw Error("Invalid SKILL.md frontmatter; add a local skillpack.json");
    const seen = new Set<string>();
    for (const line of lines.slice(1, end + 1)) {
      const match = /^(name|description):[ \t]*(.+)$/u.exec(line);
      if (!match) continue;
      const field = match[1]!, raw = match[2]!.trim();
      if (seen.has(field)) throw Error("Duplicate Markdown metadata");
      seen.add(field);
      const value = raw.startsWith('"') && raw.endsWith('"') || raw.startsWith("'") && raw.endsWith("'")
        ? raw.slice(1, -1) : raw;
      if (field === "name") name = value;
      else if (!/^[>|&*!]/u.test(value)) description = value;
    }
  }
  return decodeManifest({ schema: 1, name, description, version: "0.0.0", tags: [] });
}
export interface ImportCandidate { content: PackContent; kind: Origin["kind"]; claimedAttribution?: string }
export async function readLocalCandidate(workspace: Workspace, relative: string): Promise<ImportCandidate> {
  if (!validRelative(relative)) throw Error("Use a safe workspace-relative skill directory or bundle path");
  if (relative.endsWith(".json")) {
    const raw = JSON.parse(await workspace.read(relative, PACK_LIMITS.bundleBytes));
    const pack = decodePack(raw);
    return { content: { manifest: pack.manifest, files: pack.files, digest: pack.digest },
      kind: "bundle", claimedAttribution: pack.origin.attributedTo ?? pack.origin.source };
  }
  const files: SkillFile[] = [];
  let rawManifest: string | undefined, visited = 0, dirs = 0, bytes = 0;
  async function walk(subdir: string) {
    if (++dirs > PACK_LIMITS.directories) throw Error("Too many skill directories");
    const dirPath = subdir ? relative + "/" + subdir : relative;
    const checked = await workspace.checked(dirPath, "directory");
    const first = await lstat(checked.absolute, { bigint: true });
    const handle = await opendir(checked.absolute);
    for await (const ent of handle) {
      if (++visited > PACK_LIMITS.files + PACK_LIMITS.directories + 1) throw Error("Too many skill entries");
      const child = subdir ? subdir + "/" + ent.name : ent.name;
      const full = relative + "/" + child;
      if (!validRelative(full) || !portableChunk(ent.name) || ent.isSymbolicLink()) throw Error("Unsafe skill entry: " + JSON.stringify(child));
      if (ent.isDirectory()) {
        if (child !== "references" && child !== "examples" && !(child.startsWith("references/") &&
              child.split("/").length < PACK_LIMITS.depth)) throw Error("Unsupported skill directory: " + child);
        await walk(child);
        continue;
      }
      if (!ent.isFile() || !(skillFilePath(child) || child === "skillpack.json"))
        throw Error("Unsupported skill entry: " + child + " (scripts and hooks never imported)");
      const content = await workspace.read(full, PACK_LIMITS.fileBytes);
      bytes += byteLength(content);
      if (bytes > PACK_LIMITS.contentBytes + PACK_LIMITS.fileBytes) throw Error("Skill scan budget exceeded");
      if (child === "skillpack.json") rawManifest = content;
      else files.push({ path: child, content });
    }
    const last = await lstat((await workspace.checked(dirPath, "directory")).absolute, { bigint: true });
    if (first.dev !== last.dev || first.ino !== last.ino || first.mtimeNs !== last.mtimeNs || first.ctimeNs !== last.ctimeNs)
      throw Error("Skill directory changed during scan");
  }
  await walk("");
  const main = files.find(f => f.path === "SKILL.md");
  if (!main) throw Error("SKILL.md missing");
  const manifest = rawManifest === undefined ? inferredManifest(relative, main.content) : JSON.parse(rawManifest);
  const content = normalizeContent(manifest, files);
  return { content, kind: "directory" };
}

export function compareVersions(a: string, b: string): number {
  const aa = a.split(".").map(Number), bb = b.split(".").map(Number);
  for (let i = 0; i < 3; i++) if (aa[i] !== bb[i]) return aa[i]! - bb[i]!;
  return 0;
}

const warningRules = [
  { label: "Instruction override wording", re: /(?:ignore|override|forget|disregard).{0,40}(?:previous|system|developer|instruction|permission)/iu },
  { label: "Potential credentials or secret handling", re: /\b(?:secret|api[-_ ]?key|password|credential|token)\b/iu },
  { label: "Executable command or tool references", re: /(?:\b(?:curl|wget|powershell|bash|exec|subprocess|ssh|sudo|allowed-tools|hooks)\b|!`)/iu },
  { label: "Network resource references", re: /https?:\/\//iu },
];
export function warningsFor(pack: PackContent): { path: string; label: string }[] {
  return pack.files.filter(f => f.path.endsWith(".md")).flatMap(f =>
    warningRules.filter(r => r.re.test(f.content)).map(r => ({ path: f.path, label: r.label })));
}
