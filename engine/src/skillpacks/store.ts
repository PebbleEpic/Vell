import { constants } from "node:fs";
import { lstat, mkdir, realpath, opendir, open, link, unlink } from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { createHash, randomBytes } from "node:crypto";
import { decodePack, serializePack, packKey, compareVersions, PACK_LIMITS, slugPattern, versionPattern, type SkillPack } from "./manifest.js";
import type { Workspace } from "../tools/workspace.js";

const missing = (e: unknown) => (e as NodeJS.ErrnoException).code === "ENOENT";
type Identity = { dev: bigint; ino: bigint; size: bigint; mtimeNs: bigint; ctimeNs: bigint };
const same = (a: Identity, b: Identity) => a.dev === b.dev && a.ino === b.ino && a.size === b.size && a.mtimeNs === b.mtimeNs && a.ctimeNs === b.ctimeNs;
type DirIdentity = { dev: bigint; ino: bigint };
const sameDirectory = (a: DirIdentity, b: DirIdentity) => a.dev === b.dev && a.ino === b.ino;
export type SkillMetadata = Pick<SkillPack, "manifest" | "digest" | "origin"> & { count: number };
const pathHash = (workspace: string) => createHash("sha256").update(workspace).digest("hex");
const filename = (selector: string) => selector.replace("@", "--") + ".json";
const filePattern = /^([a-z0-9][a-z0-9-]{0,63})--([0-9]+\.[0-9]+\.[0-9]+)\.json$/u;
function parseSelector(input: string): { name: string; version?: string } {
  const parts = input.split("@");
  if (parts.length > 2 || !slugPattern.test(parts[0] ?? "") || (parts.length === 2 && !versionPattern.test(parts[1]!)))
    throw Error("Use NAME or NAME@VERSION");
  return { name: parts[0]!, ...(parts.length === 2 ? { version: parts[1]! } : {}) };
}
interface StateSnapshot { pack: SkillPack; identity: Identity }
function metadata(pack: SkillPack): SkillMetadata {
  return { manifest: pack.manifest, digest: pack.digest, origin: pack.origin, count: pack.files.length };
}

export class SkillpackStore {
  readonly directory: string;
  private readonly base: string;
  private constructor(private readonly workspace: Workspace, base: string) {
    this.base = path.resolve(base);
    this.directory = path.join(this.base, pathHash(workspace.root));
  }
  static open(workspace: Workspace, base = process.env.VELL_SKILLPACK_DIR ??
    path.join(process.env.VELL_STATE_DIR ?? path.join(os.homedir(), ".vell", "state"), "skillpacks")): SkillpackStore {
    return new SkillpackStore(workspace, base);
  }
  private async inspectDirectory(create: boolean): Promise<{ absolute: string; identity: DirIdentity } | null> {
    await this.workspace.verifyRoot();
    // The configured state base is user-selected, not imported from a pack.
    // Don't create it for read-only operations. Reject symlinks at base and
    // the per-workspace leaf; state ancestors above base belong to host setup.
    if (create) await mkdir(this.base, { recursive: true, mode: 0o700 });
    let baseStat;
    try { baseStat = await lstat(this.base, { bigint: true }); }
    catch (e) { if (missing(e)) return null; throw e; }
    if (!baseStat.isDirectory() || baseStat.isSymbolicLink()) throw Error("Unsafe skillpack state base");
    const baseActual = await realpath(this.base);
    const baseFinal = await lstat(baseActual, { bigint: true });
    if (!sameDirectory(baseStat, baseFinal) || !baseFinal.isDirectory()) throw Error("Skillpack state base changed");
    const absolute = path.join(baseActual, path.basename(this.directory));
    if (create) {
      try { await mkdir(absolute, { mode: 0o700 }); }
      catch (e) { if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e; }
    }
    let dir;
    try { dir = await lstat(absolute, { bigint: true }); }
    catch (e) { if (missing(e)) return null; throw e; }
    const finalBase = await lstat(this.base, { bigint: true });
    if (!sameDirectory(baseStat, finalBase) || finalBase.isSymbolicLink()) throw Error("Skillpack base changed");
    if (!dir.isDirectory() || dir.isSymbolicLink() || await realpath(absolute) !== absolute) throw Error("Unsafe skillpack directory");
    return { absolute, identity: dir };
  }
  private async assertDirectory(dir: { absolute: string; identity: DirIdentity }) {
    const current = await this.inspectDirectory(false);
    if (!current || current.absolute !== dir.absolute || !sameDirectory(current.identity, dir.identity))
      throw Error("Skillpack directory changed");
  }
  private async readFile(dir: { absolute: string; identity: DirIdentity }, file: string): Promise<StateSnapshot | null> {
    await this.assertDirectory(dir);
    const full = path.join(dir.absolute, file);
    let before;
    try { before = await lstat(full, { bigint: true }); }
    catch (e) { if (missing(e)) return null; throw e; }
    if (!before.isFile() || before.isSymbolicLink() || before.nlink !== 1n ||
        before.size > BigInt(PACK_LIMITS.bundleBytes)) throw Error("Invalid skillpack state file");
    const fd = await open(full, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
    try {
      const initial = await fd.stat({ bigint: true });
      if (!same(before, initial) || !initial.isFile() || initial.nlink !== 1n) throw Error("Skillpack file changed during open");
      const buf = Buffer.alloc(Number(initial.size) + 1);
      let used = 0;
      while (used < buf.length) {
        const r = await fd.read(buf, used, buf.length - used, used);
        if (!r.bytesRead) break;
        used += r.bytesRead;
      }
      const final = await fd.stat({ bigint: true }), named = await lstat(full, { bigint: true });
      await this.assertDirectory(dir);
      if (!same(initial, final) || !same(final, named) || BigInt(used) !== final.size || named.nlink !== 1n)
        throw Error("Skillpack file changed during read");
      const pack = decodePack(JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(buf.subarray(0, used))));
      if (filename(packKey(pack.manifest)) !== file) throw Error("Skillpack filename does not match payload");
      return { pack, identity: named };
    } finally { await fd.close(); }
  }
  private async names(dir: { absolute: string; identity: DirIdentity }): Promise<string[]> {
    await this.assertDirectory(dir);
    const names: string[] = [];
    const handle = await opendir(dir.absolute);
    let scanned = 0;
    for await (const entry of handle) {
      if (++scanned > PACK_LIMITS.packs + 16) throw Error("Skillpack directory exceeds scan budget; review state directory");
      if (entry.name === ".mutation.lock" || /^\.pending-[0-9a-f]{24}$/u.test(entry.name)) continue;
      const match = filePattern.exec(entry.name);
      if (!match || !slugPattern.test(match[1]!) || !versionPattern.test(match[2]!) || !entry.isFile() || entry.isSymbolicLink())
        throw Error("Unexpected skillpack state entry: " + JSON.stringify(entry.name));
      names.push(entry.name);
    }
    if (names.length > PACK_LIMITS.packs) throw Error("Skillpack count limit exceeded");
    await this.assertDirectory(dir);
    return names.sort();
  }
  async list(): Promise<SkillMetadata[]> {
    const dir = await this.inspectDirectory(false);
    if (!dir) return [];
    const results: SkillMetadata[] = [];
    for (const file of await this.names(dir)) {
      const result = await this.readFile(dir, file);
      if (!result) throw Error("Skillpack removed during discovery; retry");
      results.push(metadata(result.pack));
    }
    return results.sort((a, b) => a.manifest.name.localeCompare(b.manifest.name, "en") ||
      compareVersions(b.manifest.version, a.manifest.version));
  }
  async get(selector: string): Promise<SkillPack> {
    const { name, version } = parseSelector(selector);
    const dir = await this.inspectDirectory(false);
    if (!dir) throw Error("Skill not found");
    let chosen = version;
    if (!chosen) {
      const options = (await this.names(dir)).flatMap(p => {
        const match = filePattern.exec(p);
        return match?.[1] === name ? [match[2]!] : [];
      }).sort((a, b) => compareVersions(b, a));
      chosen = options[0];
    }
    if (!chosen) throw Error("Skill not found");
    const snapshot = await this.readFile(dir, filename(name + "@" + chosen));
    if (!snapshot) throw Error("Skill not found");
    return snapshot.pack;
  }
  private async mutate<T>(fn: (dir: { absolute: string; identity: DirIdentity }) => Promise<T>): Promise<T> {
    const dir = await this.inspectDirectory(true);
    if (!dir) throw Error("Skillpack state unavailable");
    const lockPath = path.join(dir.absolute, ".mutation.lock");
    await this.assertDirectory(dir);
    let lock;
    try { lock = await open(lockPath, "wx", 0o600); }
    catch (e) {
      if ((e as NodeJS.ErrnoException).code === "EEXIST")
        throw Error("Skillpack mutation locked; another operation may be active. Inspect stale lock only after confirming it stopped.");
      throw e;
    }
    const original = await lock.stat({ bigint: true });
    try {
      await lock.writeFile(JSON.stringify({ pid: process.pid, at: new Date().toISOString() }));
      await lock.sync();
      await this.assertDirectory(dir);
      return await fn(dir);
    } finally {
      await lock.close();
      // Only clean up our own lock. Never break another writer's lock.
      await this.assertDirectory(dir);
      const current = await lstat(lockPath, { bigint: true });
      if (!sameDirectory(original, current) || !current.isFile() || current.nlink !== 1n)
        throw Error("Skillpack lock changed");
      await unlink(lockPath);
    }
  }
  async install(candidate: SkillPack): Promise<"installed" | "already-installed"> {
    const body = serializePack(candidate);
    return this.mutate(async dir => {
      const key = packKey(candidate.manifest), file = filename(key), names = await this.names(dir);
      const previous = await this.readFile(dir, file);
      if (previous) {
        if (previous.pack.digest !== candidate.digest) throw Error("Same skill version has different content; select a new version");
        return "already-installed";
      }
      if (names.length >= PACK_LIMITS.packs) throw Error("Skillpack storage full; uninstall an older pack first");
      const temp = path.join(dir.absolute, ".pending-" + randomBytes(12).toString("hex"));
      let created = false;
      try {
        const fd = await open(temp, "wx", 0o600);
        created = true;
        try { await fd.writeFile(body, "utf8"); await fd.sync(); }
        finally { await fd.close(); }
        await this.assertDirectory(dir);
        // Exclusive hard-link commit guarantees no replacement of a preexisting
        // path; a failed validation or write cannot modify existing versions.
        await link(temp, path.join(dir.absolute, file));
        return "installed";
      } finally {
        if (created) {
          await this.assertDirectory(dir);
          await unlink(temp);
        }
      }
    });
  }
  async uninstall(selector: string, expectedDigest: string): Promise<void> {
    const { name, version } = parseSelector(selector);
    if (!version) throw Error("Uninstall requires an exact NAME@VERSION");
    await this.mutate(async dir => {
      const file = filename(name + "@" + version), snapshot = await this.readFile(dir, file);
      if (!snapshot || snapshot.pack.digest !== expectedDigest) throw Error("Skillpack changed after review");
      const full = path.join(dir.absolute, file);
      await this.assertDirectory(dir);
      const named = await lstat(full, { bigint: true });
      if (!same(named, snapshot.identity) || named.nlink !== 1n) throw Error("Skillpack changed before removal");
      await unlink(full);
    });
  }
}
