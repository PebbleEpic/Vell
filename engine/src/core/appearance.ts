/** One cosmetic setting shared across workspaces; no project or provider data. */
import { randomUUID } from 'node:crypto';
import { constants, type BigIntStats } from 'node:fs';
import { lstat, mkdir, open, realpath, rename, unlink } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const names = new Set(['ember', 'fjord', 'iris', 'graphite']);
const filename = 'appearance.v1.json';
const limit = 256;
const absent = (e: unknown) => (e as NodeJS.ErrnoException | null)?.code === 'ENOENT';
const same = (a: BigIntStats, b: BigIntStats) => a.dev === b.dev && a.ino === b.ino;
const safeMode = (s: BigIntStats, mask: bigint) => process.platform === 'win32' ||
  (s.uid === BigInt(process.getuid!()) && (s.mode & mask) === 0n);
const unsafe = () => new Error('Unsafe appearance preference storage');
const corrupt = () => new Error('Invalid appearance preference file');
const within = (base: string, dir: string) => {
  const rel = path.relative(base, dir);
  return !path.isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + path.sep);
};

type Directory = { path: string; id: BigIntStats };
async function directory(create: boolean): Promise<Directory | undefined> {
  const input = process.env.VELL_STATE_DIR ?? path.join(os.homedir(), '.vell', 'state');
  // A relative override must not accidentally turn the current repo into the state store.
  if (!path.isAbsolute(input)) throw unsafe();
  const dir = path.resolve(input);
  // The OS may alias the home/temp root (e.g. /var on macOS). Resolve that root
  // once; never traverse a symlink or junction inside the actual preference path.
  const anchor = [os.homedir(), os.tmpdir()].filter(p => within(p, dir)).sort((a,b) => b.length-a.length)[0]
    ?? path.parse(dir).root;
  let cur = await realpath(anchor);
  const parts = path.relative(anchor, dir).split(path.sep).filter(Boolean);
  if (parts.length > 64) throw unsafe();
  for (const part of parts) {
    cur = path.join(cur, part);
    let stat;
    try { stat = await lstat(cur, { bigint: true }); } catch (e) {
      if (!absent(e)) throw e;
      if (!create) return undefined;
      try { await mkdir(cur, { mode: 0o700 }); } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
      }
      stat = await lstat(cur, { bigint: true });
    }
    if (!stat.isDirectory() || stat.isSymbolicLink()) throw unsafe();
  }
  const d = { path: cur, id: await lstat(cur, { bigint: true }) };
  await checkDirectory(d);
  return d;
}

async function checkDirectory(d: Directory): Promise<void> {
  const current = await lstat(d.path, { bigint: true });
  if (!current.isDirectory() || !same(d.id, current) || !safeMode(current, 0o022n) ||
      path.relative(d.path, await realpath(d.path)) !== '') throw unsafe();
}

function checkFile(stat: BigIntStats): void {
  if (!stat.isFile() || stat.nlink !== 1n || !safeMode(stat, 0o077n) || stat.size > BigInt(limit)) throw unsafe();
}

async function load(d: Directory): Promise<string | undefined> {
  const file = path.join(d.path, filename);
  await checkDirectory(d);
  let initial;
  try { initial = await lstat(file, { bigint: true }); } catch (e) { if (absent(e)) return undefined; throw e; }
  checkFile(initial);
  // O_NONBLOCK prevents a raced FIFO from hanging the terminal. On Windows
  // unsupported flags are omitted; verify the opened handle on every platform.
  const extraFlags = process.platform === 'win32' ? 0 : (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0);
  const fh = await open(file, constants.O_RDONLY | extraFlags);
  try {
    const before = await fh.stat({ bigint: true });
    checkFile(before);
    if (!same(initial, before)) throw unsafe();
    const data = Buffer.alloc(limit + 1);
    let n = 0;
    while (n < data.length) {
      const { bytesRead } = await fh.read(data, n, data.length - n, n);
      if (!bytesRead) break;
      n += bytesRead;
    }
    const after = await fh.stat({ bigint: true });
    checkFile(after);
    if (BigInt(n) !== before.size || before.mtimeNs !== after.mtimeNs || before.size !== after.size) throw unsafe();
    let obj;
    try { obj = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(data.subarray(0,n))); } catch { throw corrupt(); }
    if (!obj || typeof obj !== 'object' || Array.isArray(obj) || Object.keys(obj).length !== 2 ||
        !Object.hasOwn(obj, 'theme') || !Object.hasOwn(obj, 'version') || obj.version !== 1 || !names.has(obj.theme)) throw corrupt();
    return obj.theme;
  } finally { await fh.close(); }
}

export async function readThemePreference(save: boolean): Promise<string | undefined> {
  if (!save) return undefined;
  const d = await directory(false);
  return d && load(d);
}

export async function writeThemePreference(theme: string, save: boolean): Promise<void> {
  if (!names.has(theme)) throw new Error('Unknown Vell theme');
  if (!save) return;
  const d = await directory(true);
  if (!d) throw unsafe();
  const file = path.join(d.path, filename);
  if (await load(d) === theme) return;
  const tmp = path.join(d.path, `.appearance-${randomUUID()}.tmp`);
  const fh = await open(tmp, 'wx', 0o600);
  let published = false;
  try {
    try { await fh.writeFile(JSON.stringify({ version: 1, theme }) + '\n', 'utf8'); await fh.sync(); }
    finally { await fh.close(); }
    await checkDirectory(d);
    // Recheck before replacing; an unsafe/corrupt file is not silently repaired.
    await load(d);
    // Same-directory rename publishes all bytes together; the last successful
    // selection wins. Never delete the previous value to work around a file lock.
    await rename(tmp, file);
    published = true;
  } finally {
    if (!published) await checkDirectory(d).then(() => unlink(tmp)).catch(() => {});
  }
}
