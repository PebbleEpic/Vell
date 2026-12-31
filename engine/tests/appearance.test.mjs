import test from 'node:test';
import assert from 'node:assert/strict';
import { chmod, link, lstat, mkdir, mkdtemp, open, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import os from 'node:os';
import path from 'node:path';
import { readThemePreference as read, writeThemePreference as write } from '../dist/core/appearance.js';

async function fixture(t) {
  const base = await mkdtemp(path.join(os.tmpdir(), 'vell-appearance-'));
  const previous = process.env.VELL_STATE_DIR;
  t.after(async () => {
    if (previous === undefined) delete process.env.VELL_STATE_DIR; else process.env.VELL_STATE_DIR = previous;
    await rm(base, { recursive: true, force: true });
  });
  const dir = path.join(base, 'private', 'state');
  process.env.VELL_STATE_DIR = dir;
  return { base, dir, file: path.join(dir, 'appearance.v1.json') };
}

test('reading an unset appearance does not create a state directory', async t => {
  const { base } = await fixture(t);
  assert.equal(await read(true), undefined);
  assert.deepEqual(await readdir(base), []);
});

test('no-save never touches state, including when it contains a bad record', async t => {
  const { base, dir, file } = await fixture(t);
  await write('iris', false); assert.equal(await read(false), undefined);
  assert.deepEqual(await readdir(base), []);
  await mkdir(dir, { recursive: true }); await writeFile(file, 'not-json');
  assert.equal(await read(false), undefined); await write('fjord', false);
  assert.equal(await readFile(file, 'utf8'), 'not-json');
});

test('all four exact themes round trip across calls and save only one private record', async t => {
  const { dir, file } = await fixture(t);
  for (const theme of ['ember', 'fjord', 'iris', 'graphite']) {
    await write(theme, true); assert.equal(await read(true), theme);
    assert.deepEqual(JSON.parse(await readFile(file, 'utf8')), { version: 1, theme });
    if (process.platform !== 'win32') assert.equal((await lstat(file)).mode & 0o077, 0);
  }
  assert.deepEqual(await readdir(dir), ['appearance.v1.json']);
});

test('the default is user-scoped, not workspace-scoped', async t => {
  const { base } = await fixture(t);
  const fakeHome = path.join(base, 'home'); const project = path.join(base, 'project');
  await mkdir(fakeHome); await mkdir(project);
  const env = { ...process.env, HOME: fakeHome, USERPROFILE: fakeHome }; delete env.VELL_STATE_DIR;
  const moduleUrl = new URL('../dist/core/appearance.js', import.meta.url).href;
  await promisify(execFile)(process.execPath, ['--input-type=module', '-e', `
    import os from 'node:os'; import assert from 'node:assert/strict';
    import {writeThemePreference,readThemePreference} from ${JSON.stringify(moduleUrl)};
    assert.equal(os.homedir(),process.env.HOME); await writeThemePreference('iris',true);
    assert.equal(await readThemePreference(true),'iris');
  `], { cwd: project, env });
  assert.deepEqual(await readdir(project), []);
  assert.deepEqual(JSON.parse(await readFile(path.join(fakeHome, '.vell/state/appearance.v1.json'), 'utf8')),
    { version: 1, theme: 'iris' });
});

test('a reader with the old file open sees a complete prior value instead of a truncated rewrite', async t => {
  const { file } = await fixture(t);
  await write('graphite', true);
  const old = await open(file, 'r');
  try {
    await write('ember', true);
    assert.equal(JSON.parse(await old.readFile('utf8')).theme, 'graphite');
    assert.equal(await read(true), 'ember');
  } finally { await old.close(); }
});

test('invalid values are not persisted or echoed and do not create directories', async t => {
  const { base } = await fixture(t);
  for (const bad of ['', 'Iris', 'iris\n', 'graphite ', '__proto__', '../../x', {}, null]) {
    await assert.rejects(write(bad, true), { message: 'Unknown Vell theme' });
  }
  assert.deepEqual(await readdir(base), []);
});

test('unchanged selection does not rewrite or touch the record', async t => {
  const { file } = await fixture(t);
  await write('fjord', true); const stat = await lstat(file, { bigint: true });
  await write('fjord', true); const now = await lstat(file, { bigint: true });
  assert.equal(stat.ino, now.ino); assert.equal(stat.mtimeNs, now.mtimeNs);
});

test('refuses malformed, non-UTF8, oversized, wrong-version or extra-field records without clobbering them', async t => {
  const { dir, file } = await fixture(t);
  await mkdir(dir, { recursive: true, mode: 0o700 });
  for (const record of [Buffer.from([0xff]), Buffer.alloc(257, 0x20), '{', '[]', '{}', 'null',
    '{"version":1,"theme":"unknown"}', '{"version":2,"theme":"iris"}', '{"version":1,"theme":"iris","extra":true}']) {
    await writeFile(file, record, { mode: 0o600 });
    await assert.rejects(read(true), /Invalid|Unsafe/);
    await assert.rejects(write('ember', true), /Invalid|Unsafe/);
    assert.deepEqual(await readFile(file), Buffer.from(record));
    assert.deepEqual(await readdir(dir), ['appearance.v1.json']);
  }
});

test('rejects a directory at the preference filename and relative state overrides', async t => {
  const { file } = await fixture(t);
  await mkdir(file, { recursive: true, mode: 0o700 });
  await assert.rejects(read(true), /Unsafe/); await assert.rejects(write('iris', true), /Unsafe/);
  assert.equal((await lstat(file)).isDirectory(), true);
  process.env.VELL_STATE_DIR = 'relative/state';
  await assert.rejects(read(true), /Unsafe/); await assert.rejects(write('fjord', true), /Unsafe/);
});

// Windows links can require administrator privileges; ordinary Windows saving,
// replacement and invalid input checks above must run on every platform.
test('refuses linked state directories, arbitrary intermediates and linked files', { skip: process.platform === 'win32' }, async t => {
  const { base, dir, file } = await fixture(t);
  const real = path.join(base, 'other'); await mkdir(real, { mode: 0o700 });
  const target = path.join(real, 'existing');
  await writeFile(target, 'untouched', { mode: 0o600 });
  await symlink(real, path.dirname(dir), 'dir');
  assert.equal(await read(false), undefined); await write('iris', false);
  await assert.rejects(read(true), /Unsafe/); await assert.rejects(write('iris', true), /Unsafe/);
  assert.deepEqual(await readdir(real), ['existing']);
  await rm(path.dirname(dir)); await mkdir(path.dirname(dir));
  await symlink(real, dir, 'dir');
  await assert.rejects(read(true), /Unsafe/); await assert.rejects(write('iris', true), /Unsafe/);
  await rm(dir); await mkdir(dir, { mode: 0o700 });
  await symlink(target, file);
  await assert.rejects(read(true), /Unsafe/); await assert.rejects(write('iris', true), /Unsafe/);
  await rm(file); await link(target, file);
  await assert.rejects(read(true), /Unsafe/); await assert.rejects(write('iris', true), /Unsafe/);
  assert.equal(await readFile(target, 'utf8'), 'untouched');
});

test('insecure POSIX file and directory permissions are rejected', { skip: process.platform === 'win32' }, async t => {
  const { dir, file } = await fixture(t);
  await write('ember', true); await chmod(file, 0o644);
  await assert.rejects(read(true), /Unsafe/); await assert.rejects(write('iris', true), /Unsafe/);
  await chmod(file, 0o600); await chmod(dir, 0o777);
  await assert.rejects(read(true), /Unsafe/); await assert.rejects(write('iris', true), /Unsafe/);
});
