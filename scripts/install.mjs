#!/usr/bin/env node
/**
 * Explicit Windows per-user launcher installation. No package lifecycle hook,
 * administrator rights, PowerShell policy changes, or project data mutation.
 */
import fs from 'node:fs';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const MARK = 'rem Vell managed launcher v1';
const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

export function safeWindowsPath(value) {
  // CMD expands % even in quotes. Refuse rather than build an unsafe launcher.
  if (typeof value !== 'string' || !/^[a-z]:\\/i.test(value) ||
      /[%";\r\n\x00-\x1f]/.test(value) || /[. ]$/.test(value))
    throw new Error('Vell requires an ordinary local absolute path without percent, semicolon or control characters.');
  return path.win32.normalize(value);
}

export function pathKey(value) {
  return value.trim().replace(/^"(.*)"$/, '$1').replaceAll('/', '\\')
    .replace(/\\+$/, '').toLowerCase();
}

export function userPathWithLauncher(previous, bin, install) {
  const target = pathKey(bin);
  const entries = previous === '' ? [] : previous.split(';');
  const retained = entries.filter(entry => pathKey(entry) !== target);
  return (install ? [bin, ...retained] : retained).join(';');
}

export function launcherText(node, script) {
  // CMD's legacy code page cannot safely round-trip every Unicode filename.
  if (/[^\x20-\x7e]/.test(node + script)) throw new Error('The stable launcher requires ASCII Node and Vell locations. Portable .\\vell.cmd still works in Unicode directories.');
  return ['@echo off', MARK, 'setlocal DisableDelayedExpansion',
    `"${safeWindowsPath(node)}" "${safeWindowsPath(script)}" %*`,
    'exit /b %errorlevel%', ''].join('\r\n');
}

function protectedDir(dir) {
  const stat = fs.lstatSync(dir);
  if (!stat.isDirectory() || stat.isSymbolicLink() || pathKey(fs.realpathSync(dir)) !== pathKey(dir))
    throw new Error('Refusing a linked or redirected installation directory.');
}

function managedContents(file) {
  const stat = fs.lstatSync(file, { throwIfNoEntry: false });
  if (!stat) return null;
  if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1 || stat.size > 16384)
    throw new Error('Refusing to replace a non-regular Vell launcher.');
  const existing = fs.readFileSync(file, 'utf8');
  // Ownership marker must be the second line of the exact four-line wrapper.
  if (!/^@echo off\r?\nrem Vell managed launcher v1\r?\nsetlocal DisableDelayedExpansion\r?\n"[^"\r\n]+" "[^"\r\n]+" %\*\r?\nexit \/b %errorlevel%\r?\n$/.test(existing))
    throw new Error('A non-Vell launcher already exists. Move it manually before continuing.');
  return existing;
}

// Use a fixed PowerShell command, not interpolated input nor an unsigned .ps1.
// Base64 protects Unicode PATH values from native console code-page conversion.
function registryAdapter() {
  const ps = path.join(safeWindowsPath(process.env.SystemRoot), 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const prelude = "$ErrorActionPreference='Stop'; $k=[Microsoft.Win32.Registry]::CurrentUser.OpenSubKey('Environment', $true); if ($null -eq $k) {throw 'User environment unavailable'}; ";
  const read = "$v=$k.GetValue('Path',$null,[Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames); $t=if($null -eq $v){'ExpandString'}else{$k.GetValueKind('Path').ToString()}; if ($t -notin @('String','ExpandString')) {throw 'Unsupported PATH type'}; ";
  function call(command, moreEnv = {}) {
    const result = spawnSync(ps, ['-NoProfile','-NonInteractive','-Command', prelude + command],
      { shell: false, windowsHide: true, encoding: 'utf8', timeout: 15000, env: {...process.env, ...moreEnv} });
    if (result.error || result.status !== 0) throw new Error('Could not safely access the Windows user environment registry.');
    return result.stdout.trim();
  }
  function encode(value) { return Buffer.from(value, 'utf8').toString('base64'); }
  return {
    read() {
      const output = call(read + "[Console]::WriteLine($t + ':' + [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes([string]$v)))");
      const match = output.match(/^(String|ExpandString):([a-z0-9+/=]*)$/i);
      if (!match) throw new Error('Unsupported user PATH registry value.');
      return { kind: match[1], value: Buffer.from(match[2], 'base64').toString('utf8') };
    },
    write(value, kind, oldValue) {
      call(read + "$old=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($env:VELL_INSTALL_OLD)); if ([string]$v -cne $old -or $t -cne $env:VELL_INSTALL_KIND) {throw 'User PATH changed during installation'}; $next=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($env:VELL_INSTALL_NEXT)); $k.SetValue('Path',$next,[Microsoft.Win32.RegistryValueKind]$t); $k.Close();",
        { VELL_INSTALL_OLD: encode(oldValue), VELL_INSTALL_NEXT: encode(value), VELL_INSTALL_KIND: kind });
    },
  };
}

// Broadcast through the Windows API using built-in PowerShell's explicit
// command mode, not a script file or execution-policy override. This is best
// effort; constrained-language environments can require a fresh sign-in.
function broadcast() {
  const ps = path.join(safeWindowsPath(process.env.SystemRoot), 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const code = `$ErrorActionPreference='Stop'; Add-Type -TypeDefinition 'using System; using System.Runtime.InteropServices; public static class VellEnv { [DllImport("user32.dll", CharSet=CharSet.Unicode, SetLastError=true)] public static extern IntPtr SendMessageTimeout(IntPtr w, uint msg, UIntPtr p, string l, uint flags, uint timeout, out UIntPtr result); }'; $r=[UIntPtr]::Zero; if ([VellEnv]::SendMessageTimeout([IntPtr]65535,26,[UIntPtr]::Zero,'Environment',2,1000,[ref]$r) -eq [IntPtr]::Zero) { exit 1 }`;
  const result = spawnSync(ps, ['-NoProfile', '-NonInteractive', '-Command', code],
    { shell: false, windowsHide: true, stdio: 'ignore', timeout: 15000 });
  return result.status === 0;
}

export function changeInstallation({ file, bin, value, registry, install }) {
  const before = managedContents(file);
  const oldPath = registry.read();
  const next = userPathWithLauncher(oldPath.value, bin, install);
  if (next.length > 16000) throw new Error('User PATH is too long to update safely.');
  if (install && before !== value) {
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, value, { flag: 'wx' });
    try { fs.renameSync(tmp, file); } finally { fs.rmSync(tmp, { force: true }); }
  }
  try {
    if (next !== oldPath.value) registry.write(next, oldPath.kind, oldPath.value);
  } catch (error) {
    // Retain previous launcher if registry update fails.
    if (install && before !== value) {
      if (before === null) fs.unlinkSync(file);
      else fs.writeFileSync(file, before);
    }
    throw error;
  }
  if (!install && before !== null) fs.unlinkSync(file);
  return { changed: next !== oldPath.value, retained: next };
}

// An EXE installer may have registered a native launcher beside this shim.
// The same digest-bound ownership marker allows ZIP-based uninstall to remove
// only that launcher; the stable EXE follows the current CMD on upgrades.
export function ownedNativeLauncher(bin) {
  const file = path.join(bin, 'vell.exe'), owner = path.join(bin, 'vell.exe.vell-owner');
  const a = fs.lstatSync(file, { throwIfNoEntry: false });
  const b = fs.lstatSync(owner, { throwIfNoEntry: false });
  if (!a && !b) return null;
  if (!a || !b || !a.isFile() || !b.isFile() || a.isSymbolicLink() || b.isSymbolicLink() ||
      a.nlink !== 1 || b.nlink !== 1 || a.size > 4 * 1024 * 1024 || b.size > 256)
    throw new Error('Refusing to remove an unowned or linked native Vell launcher.');
  const bytes = fs.readFileSync(file);
  if (bytes[0] !== 77 || bytes[1] !== 90 || fs.readFileSync(owner, 'utf8') !==
      'Vell managed native launcher v1\n' + createHash('sha256').update(bytes).digest('hex') + '\n')
    throw new Error('Refusing to remove an altered native Vell launcher.');
  return { file, owner };
}

function main() {
  const args = process.argv.slice(2);
  if (args.includes('--help') || args.includes('-h')) {
    console.log('node scripts/install.mjs [--uninstall]  (Windows user launcher, no admin)');
    return;
  }
  if (args.length > 1 || (args.length === 1 && args[0] !== '--uninstall')) throw new Error('Unknown installation option; use --help.');
  if (process.platform !== 'win32') throw new Error('Windows only. On Linux/macOS, use ./vell from the extracted directory.');
  const install = !args.includes('--uninstall');
  const local = safeWindowsPath(process.env.LOCALAPPDATA);
  protectedDir(local);
  const home = path.join(local, 'Vell');
  const bin = path.join(home, 'bin');
  // Verify installation source already built, and never move/delete its files.
  let value;
  if (install) {
    const root = safeWindowsPath(fs.realpathSync(ROOT));
    const script = path.join(root, 'launch.mjs');
    if (!fs.existsSync(path.join(root, 'engine', 'dist', 'cli', 'args.js')) ||
        !fs.existsSync(path.join(root, 'dist', 'vell.mjs')))
      throw new Error('Vell is not compiled. Extract the Runtime ZIP, or follow README build instructions.');
    value = launcherText(safeWindowsPath(fs.realpathSync(process.execPath)), script);
  }
  for (const dir of [home, bin]) {
    if (install && !fs.existsSync(dir)) fs.mkdirSync(dir);
    if (fs.existsSync(dir)) protectedDir(dir);
  }
  const native = install ? null : ownedNativeLauncher(bin);
  const result = changeInstallation({ file: path.join(bin, 'vell.cmd'), bin, value, registry: registryAdapter(), install });
  if (native) { fs.unlinkSync(native.file); fs.unlinkSync(native.owner); }
  const refreshed = result.changed && broadcast();
  console.log(install ? 'Installed Vell user launcher.' : 'Removed Vell user launcher. Saved state and extracted files were not removed.');
  if (install) {
    console.log(`Launcher: ${path.join(bin, 'vell.cmd')}\nKeep this extracted Vell directory in place: ${ROOT}`);
    console.log('Open a new terminal and run: vell doctor');
    console.log('If an older vell.ps1 or command wins, use Get-Command vell -All or where.exe vell; use vell.cmd explicitly. Existing PATH entries were preserved.');
    console.log('For the current PowerShell session only: $env:Path = "$env:LOCALAPPDATA\\Vell\\bin;$env:Path"');
  }
  if (result.changed && !refreshed) console.log('Environment notification unavailable. Sign out and in to refresh newly launched terminals.');
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { main(); } catch (error) { console.error(`Vell install: ${error.message}`); process.exitCode = 1; }
}
