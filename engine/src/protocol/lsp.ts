/**
 * Explicit, read-only LSP 3.17 stdio integration. Never reads executable
 * configuration from the workspace and never installs a language server.
 * A trusted server remains an ordinary OS process, not a sandboxed plugin.
 */
import { LspFrameReader } from "./lsp-framing.js";
import { spawn } from "node:child_process";
import type { ChildProcessWithoutNullStreams } from "node:child_process";
import { realpath, stat } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { byteLength, safeTerminal } from "../core/limits.js";
import { minimalEnvironment } from "../tools/process.js";
import { Workspace, validRelative } from "../tools/workspace.js";

const LIMIT = Object.freeze({
  header: 8 * 1024, frame: 1024 * 1024, wireBytes: 4 * 1024 * 1024,
  frames: 1024, stderr: 256 * 1024, resultBytes: 24 * 1024,
  items: 100, message: 4096, maxTimeout: 30_000,
});
export type LspConfig = Readonly<{ executable: string; args: readonly string[]; language?: string; timeoutMs: number }>;
export type Position = Readonly<{ line: number; character: number }>;
type Range = Readonly<{ start: Position; end: Position }>;
export type LspRequest =
  | Readonly<{ action: "inspect" }>
  | Readonly<{ action: "symbols" | "diagnostics"; path: string }>
  | Readonly<{ action: "workspace-symbols"; query: string; path?: string }>
  | Readonly<{ action: "references"; path: string; position: Position; includeDeclaration?: boolean }>
  | Readonly<{ action: "definition" | "type-definition" | "implementation" | "hover"; path: string; position: Position }>;
export type LspCapabilities = Readonly<{
  symbols: boolean; workspaceSymbols: boolean; references: boolean; implementation: boolean; typeDefinition: boolean; definition: boolean; hover: boolean; pullDiagnostics: boolean;
  documentSync: "none" | "open-close"; positionEncoding: "utf-16";
}>;
export type LspResult = {
  action: LspRequest["action"];
  capabilities: LspCapabilities;
  source: "language-server";
  result: unknown;
  truncated: boolean;
  shutdown: "graceful" | "terminated" | "unconfirmed";
};

type Obj = Record<string, unknown>;
type Pending = { resolve: (v: unknown) => void; reject: (error: Error) => void; timer: ReturnType<typeof setTimeout> };
type DiagnosticNotification = { diagnostics: unknown[]; version?: number; };
const object = (v: unknown): Obj | undefined =>
  typeof v === "object" && v !== null && !Array.isArray(v) ? v as Obj : undefined;
const own = (v: Obj, key: string): boolean => Object.hasOwn(v, key);
const active = (s?: AbortSignal): void => { if (s?.aborted) throw Error("LSP cancelled"); };
const isInt = (x: unknown): x is number => typeof x === "number" && Number.isSafeInteger(x);
const actionSupported = (v: unknown) => v === true || object(v) !== undefined;
function safeText(v: unknown, max: number = LIMIT.message): string | undefined {
  if (typeof v !== "string") return undefined;
  return safeTerminal(v).slice(0, max);
}
function safeArg(v: unknown): v is string {
  return typeof v === "string" && byteLength(v) <= 16_384 && !/[\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/u.test(v);
}
function validateConfig(config: LspConfig): void {
  if (typeof config.executable !== "string" || !path.isAbsolute(config.executable) ||
      !safeArg(config.executable) || !Array.isArray(config.args) ||
      config.args.length > 32 || !config.args.every(safeArg) ||
      config.args.reduce((total, item) => total + byteLength(item), 0) > 32 * 1024 ||
      !isInt(config.timeoutMs) || config.timeoutMs < 500 || config.timeoutMs > LIMIT.maxTimeout ||
      (config.language !== undefined && !/^[A-Za-z][A-Za-z0-9_+.-]{0,63}$/u.test(config.language))) {
    throw Error("Invalid LSP configuration; an explicit absolute executable and bounded argv are required");
  }
}
export function readLspConfig(env: NodeJS.ProcessEnv = process.env): LspConfig | undefined {
  const executable = env.VELL_LSP_SERVER;
  if (!executable) return undefined;
  let args: unknown;
  try { args = JSON.parse(env.VELL_LSP_ARGS || "[]") as unknown; }
  catch { throw Error("VELL_LSP_ARGS must be a JSON array of arguments"); }
  if (!Array.isArray(args) || !args.every(safeArg)) throw Error("VELL_LSP_ARGS must be a bounded JSON array of strings");
  const timeoutMs = env.VELL_LSP_TIMEOUT_MS === undefined ? 15_000 : Number(env.VELL_LSP_TIMEOUT_MS);
  const config: LspConfig = {
    executable, args, timeoutMs, ...(env.VELL_LSP_LANGUAGE ? { language: env.VELL_LSP_LANGUAGE } : {}),
  };
  validateConfig(config);
  return config;
}
const LANGUAGES: Readonly<Record<string, string>> = {
  ".ts": "typescript", ".tsx": "typescriptreact", ".js": "javascript", ".jsx": "javascriptreact",
  ".mjs": "javascript", ".cjs": "javascript", ".mts": "typescript", ".cts": "typescript",
  ".py": "python", ".rs": "rust", ".go": "go", ".c": "c", ".h": "c",
  ".cc": "cpp", ".cpp": "cpp", ".cxx": "cpp", ".hpp": "cpp", ".hh": "cpp",
  ".java": "java", ".kt": "kotlin", ".kts": "kotlin", ".cs": "csharp", ".swift": "swift",
  ".lua": "lua", ".luau": "luau", ".sh": "shellscript", ".bash": "shellscript",
  ".ps1": "powershell", ".sql": "sql", ".json": "json", ".yaml": "yaml", ".yml": "yaml",
  ".toml": "toml", ".html": "html", ".css": "css", ".md": "markdown",
};
function checkedPosition(raw: unknown): Position | undefined {
  const p = object(raw);
  if (!p || !isInt(p.line) || !isInt(p.character) || p.line < 0 || p.character < 0 ||
      p.line > 1_000_000 || p.character > 1_000_000) return undefined;
  return { line: p.line, character: p.character };
}
function checkedRange(raw: unknown): Range | undefined {
  const r = object(raw);
  const start = checkedPosition(r?.start), end = checkedPosition(r?.end);
  if (!start || !end || end.line < start.line || (end.line === start.line && end.character < start.character)) return undefined;
  return { start, end };
}
function inDocumentPosition(raw: unknown, text: string): Position {
  const p = checkedPosition(raw);
  if (!p) throw Error("LSP position must be nonnegative zero-based line and UTF-16 character");
  const line = text.split(/\r\n|\r|\n/u)[p.line];
  if (line === undefined || p.character > line.length) throw Error("LSP position outside document");
  if (p.character > 0 && p.character < line.length &&
      /[\uD800-\uDBFF]/u.test(line[p.character - 1]!) && /[\uDC00-\uDFFF]/u.test(line[p.character]!)) {
    throw Error("LSP character splits a Unicode surrogate pair");
  }
  return p;
}
async function relativeUri(workspace: Workspace, value: unknown): Promise<string | undefined> {
  if (typeof value !== "string" || value.length > 8192) return undefined;
  try {
    const url = new URL(value);
    if (url.protocol !== "file:" || (url.hostname !== "" && url.hostname !== "localhost") ||
        url.username || url.password || url.search || url.hash) return undefined;
    const file = fileURLToPath(url);
    const rel = path.relative(workspace.root, file).split(path.sep).join("/");
    if (!validRelative(rel)) return undefined;
    await workspace.checked(rel, "read");
    return rel;
  } catch { return undefined; }
}

class Wire {
  private child: ChildProcessWithoutNullStreams;
  private reader = new LspFrameReader(LIMIT.header, LIMIT.frame);
  private nextId = 1;
  private pending = new Map<number, Pending>();
  private inputBytes = 0;
  private outputBytes = 0;
  private frames = 0;
  private stderrBytes = 0;
  private ended = false;
  private fault: Error | undefined;
  private closing = false;
  private diagnosticUri: string | undefined;
  private diagnostic: DiagnosticNotification | undefined;
  private diagnosticWake: (() => void) | undefined;
  private closeWake: (() => void) | undefined;
  private readonly rootUri: string;
  private readonly deadline: number;
  private readonly abort: () => void;
  private readonly timer: ReturnType<typeof setTimeout>;
  constructor(root: string, executable: string, args: readonly string[], timeoutMs: number, private readonly signal?: AbortSignal) {
    active(signal);
    this.rootUri = pathToFileURL(root).href;
    this.deadline = performance.now() + timeoutMs;
    this.child = spawn(executable, [...args], {
      cwd: root, shell: false, stdio: "pipe", windowsHide: true,
      detached: process.platform !== "win32", env: minimalEnvironment(),
    });
    this.abort = () => this.fail(Error("LSP cancelled"), true);
    this.timer = setTimeout(() => this.fail(Error("LSP timed out"), true), timeoutMs);
    this.child.on("error", () => this.fail(Error("Cannot start language server"), true));
    this.child.on("close", () => {
      this.ended = true;
      if (!this.closing) this.fail(Error("Language server exited unexpectedly"), false);
      else this.rejectPending(Error("Language server closed"));
      this.closeWake?.();
      this.diagnosticWake?.();
    });
    this.child.stdin.on("error", () => { if (!this.closing) this.fail(Error("Language server input closed"), true); });
    this.child.stdout.on("error", () => this.fail(Error("Language server output failed"), true));
    this.child.stderr.on("error", () => this.fail(Error("Language server error stream failed"), true));
    this.child.stderr.on("data", (data: Buffer) => {
      this.stderrBytes += data.length;
      if (this.stderrBytes > LIMIT.stderr) this.fail(Error("Language server stderr exceeded limit"), true);
    });
    this.child.stdout.on("data", (data: Buffer) => {
      try { this.consume(data); }
      catch { this.fail(Error("Invalid or oversized LSP framing"), true); }
    });
    signal?.addEventListener("abort", this.abort, { once: true });
    if (signal?.aborted) this.abort();
  }
  private consume(data: Buffer): void {
    if (this.fault) return;
    this.inputBytes += data.length;
    if (this.inputBytes > LIMIT.wireBytes) throw Error("LSP input limit");
    this.reader.push(data, body => {
      if (++this.frames > LIMIT.frames) throw Error("LSP frame count");
      const message = object(JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(body)));
      if (!message || message.jsonrpc !== "2.0") throw Error("LSP JSON-RPC");
      this.dispatch(message);
    });
  }
  private dispatch(m: Obj): void {
    if (typeof m.method === "string") {
      if (own(m, "id")) {
        if (!(typeof m.id === "string" && m.id.length <= 256) && !isInt(m.id)) throw Error("Bad request id");
        const p = object(m.params);
        const answer = (result: unknown) => this.send({ jsonrpc: "2.0", id: m.id, result });
        // No server request can trigger local writes, shell commands, settings or
        // filesystem reads. Configuration requests receive null, not source data.
        switch (m.method) {
          case "workspace/configuration":
            if (Array.isArray(p?.items) && p.items.length <= 100) answer(p.items.map(() => null));
            else this.send({ jsonrpc: "2.0", id: m.id, error: { code: -32602, message: "Invalid params" } });
            break;
          case "workspace/workspaceFolders": answer([{ uri: this.rootUri, name: "workspace" }]); break;
          case "workspace/applyEdit": answer({ applied: false, failureReason: "Vell LSP commands are read-only" }); break;
          case "window/showMessageRequest": answer(null); break;
          case "window/workDoneProgress/create": answer(null); break;
          default: this.send({ jsonrpc: "2.0", id: m.id, error: { code: -32601, message: "Unsupported client method" } });
        }
        return;
      }
      if (m.method === "textDocument/publishDiagnostics") {
        const p = object(m.params);
        if (this.diagnosticUri && p?.uri === this.diagnosticUri && Array.isArray(p.diagnostics) &&
            (p.version === undefined || p.version === 1)) {
          this.diagnostic = { diagnostics: p.diagnostics, ...(p.version === 1 ? { version: 1 } : {}) };
          this.diagnosticWake?.();
        }
      }
      return;
    }
    if (!isInt(m.id)) return; // Client-issued IDs are always numeric.
    const pending = this.pending.get(m.id);
    if (!pending) return;
    this.pending.delete(m.id);
    clearTimeout(pending.timer);
    if (own(m, "error") && !own(m, "result")) {
      const error = object(m.error);
      // Arbitrary server error text can contain unrelated paths/credentials.
      pending.reject(Error("Language server returned JSON-RPC error" +
        (isInt(error?.code) ? " " + error.code : "")));
    } else if (own(m, "result") && !own(m, "error")) pending.resolve(m.result);
    else pending.reject(Error("Malformed language server response"));
  }
  private send(message: Obj): void {
    if (this.fault || this.ended || this.child.stdin.destroyed) throw this.fault ?? Error("Language server closed");
    const body = Buffer.from(JSON.stringify(message), "utf8");
    const header = Buffer.from("Content-Length: " + body.length + "\r\n\r\n", "ascii");
    this.outputBytes += header.length + body.length;
    if (body.length > LIMIT.frame || this.outputBytes > LIMIT.wireBytes) throw Error("LSP output limit");
    this.child.stdin.write(Buffer.concat([header, body]));
  }
  request(method: string, params: unknown, maxWait?: number): Promise<unknown> {
    if (this.fault || this.ended || this.signal?.aborted) return Promise.reject(this.fault ?? Error("Language server closed"));
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const ms = Math.min(Math.max(1, this.deadline - performance.now()), maxWait ?? LIMIT.maxTimeout);
      const timer = setTimeout(() => {
        this.pending.delete(id);
        try { this.notify("$/cancelRequest", { id }); } catch { /* process already closed */ }
        reject(Error("LSP request timed out: " + method));
      }, ms);
      this.pending.set(id, { timer, resolve, reject });
      try { this.send({ jsonrpc: "2.0", id, method, ...(params === undefined ? {} : {params}) }); }
      catch (e) {
        this.pending.delete(id);
        clearTimeout(timer);
        reject(e instanceof Error ? e : Error("Cannot send LSP request"));
      }
    });
  }
  notify(method: string, params?: unknown): void {
    this.send({ jsonrpc: "2.0", method, ...(params === undefined ? {} : { params }) });
  }
  check(): void {
    active(this.signal);
    if (this.fault || this.ended) throw this.fault ?? Error("Language server closed");
    if (performance.now() >= this.deadline) throw Error("LSP timed out");
  }
  trackDiagnostics(uri: string): void { this.diagnosticUri = uri; }
  async awaitDiagnostics(): Promise<DiagnosticNotification | undefined> {
    if (this.fault) throw this.fault;
    if (this.diagnostic) return this.diagnostic;
    // Distinguish an empty published diagnostic array from no report. Leave
    // a brief reserve for orderly shutdown when possible.
    const ms = Math.min(2500, Math.max(1, this.deadline - performance.now() - 750));
    await new Promise<void>(resolve => {
      const wake = () => { clearTimeout(timer); this.diagnosticWake = undefined; resolve(); };
      const timer = setTimeout(wake, ms);
      this.diagnosticWake = wake;
    });
    if (this.fault) throw this.fault;
    return this.diagnostic;
  }
  private rejectPending(error: Error): void {
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer);
      pending.reject(error);
    }
    this.pending.clear();
  }
  private fail(error: Error, kill: boolean): void {
    if (!this.fault) {
      if (this.signal?.aborted || error.message === "LSP timed out") {
        for (const id of this.pending.keys()) {
          try { this.notify("$/cancelRequest", { id }); } catch { break; }
        }
      }
      this.fault = error;
      this.rejectPending(error);
      this.diagnosticWake?.();
    }
    if (kill) this.terminate();
  }
  private terminate(): void {
    // Kill a detached process group on POSIX. Windows descendant processes
    // are not guaranteed stopped by ordinary child termination.
    try {
      if (!this.ended && this.child.exitCode === null && this.child.signalCode === null) {
        if (process.platform !== "win32" && this.child.pid) process.kill(-this.child.pid, "SIGKILL");
        else this.child.kill("SIGKILL");
      }
    } catch { /* may have exited */ }
    this.child.stdin.destroy();
    this.child.stdout.destroy();
    this.child.stderr.destroy();
  }
  private waitClose(ms: number): Promise<void> {
    return new Promise(resolve => {
      if (this.ended) { resolve(); return; }
      const wake = () => { clearTimeout(timer); this.closeWake = undefined; resolve(); };
      const timer = setTimeout(wake, ms);
      this.closeWake = wake;
    });
  }
  async close(initialized: boolean, openedUri?: string): Promise<LspResult["shutdown"]> {
    this.closing = true;
    let graceful = false;
    try {
      if (!this.fault && !this.ended && initialized) {
        if (openedUri !== undefined) this.notify("textDocument/didClose", { textDocument: { uri: openedUri } });
        const result = await this.request("shutdown", undefined, 750);
        if (result !== null) throw Error("Invalid shutdown result");
        this.notify("exit");
        this.child.stdin.end();
        await this.waitClose(750);
        graceful = this.ended && this.child.exitCode === 0 && !this.fault;
      }
    } catch { /* killed below instead of claiming graceful shutdown */ }
    finally {
      clearTimeout(this.timer);
      this.signal?.removeEventListener("abort", this.abort);
      if (!graceful) {
        this.terminate();
        await this.waitClose(250);
      }
      this.rejectPending(Error("Language server closed"));
    }
    return graceful ? "graceful" : this.ended ? "terminated" : "unconfirmed";
  }
}

function capabilities(raw: unknown): LspCapabilities {
  const caps = object(object(raw)?.capabilities);
  if (!caps) throw Error("Language server returned no initialize capabilities");
  if (caps.positionEncoding !== undefined && caps.positionEncoding !== "utf-16") {
    throw Error("Language server did not negotiate UTF-16 position encoding");
  }
  const sync = caps.textDocumentSync;
  // Numeric nonzero modes imply legacy open/close sync. Object openClose
  // must explicitly be true, otherwise queries use the on-disk document.
  const openClose = sync === 1 || sync === 2 || object(sync)?.openClose === true;
  return {
    symbols: actionSupported(caps.documentSymbolProvider),
    definition: actionSupported(caps.definitionProvider),
    references: actionSupported(caps.referencesProvider),
    workspaceSymbols: actionSupported(caps.workspaceSymbolProvider),
    implementation: actionSupported(caps.implementationProvider),
    typeDefinition: actionSupported(caps.typeDefinitionProvider),
    hover: actionSupported(caps.hoverProvider),
    pullDiagnostics: actionSupported(caps.diagnosticProvider),
    documentSync: openClose ? "open-close" : "none",
    positionEncoding: "utf-16",
  };
}

class BoundedResults {
  readonly items: Obj[] = [];
  truncated = false;
  private bytes = 0;
  add(item: Obj): boolean {
    const n = byteLength(JSON.stringify(item)) + 1;
    if (this.items.length >= LIMIT.items || this.bytes + n > LIMIT.resultBytes) { this.truncated = true; return false; }
    this.items.push(item);
    this.bytes += n;
    return true;
  }
}
async function normalizeSymbols(raw: unknown, workspace: Workspace, document: string, check: () => void): Promise<BoundedResults> {
  const out = new BoundedResults();
  if (raw === null) return out;
  if (!Array.isArray(raw)) throw Error("Malformed document symbol response");
  const queue: { raw: unknown; depth: number; parent?: string }[] = [];
  for (const item of raw.slice(0, 500)) queue.push({ raw: item, depth: 0 });
  if (raw.length > 500) out.truncated = true;
  for (let i = 0; i < queue.length; i++) {
    check();
    const entry = queue[i]!;
    const symbol = object(entry.raw);
    const name = safeText(symbol?.name, 256);
    if (typeof symbol?.name === "string" && symbol.name.length > 256) out.truncated = true;
    const kind = symbol?.kind;
    const location = object(symbol?.location);
    const target = location ? await relativeUri(workspace, location.uri) : document;
    const range = checkedRange(location?.range ?? symbol?.range);
    const selection = checkedRange(symbol?.selectionRange) ?? range;
    if (!symbol || !name || !isInt(kind) || kind < 1 || kind > 26 || target !== document || !range || !selection) {
      out.truncated = true; continue;
    }
    if (!out.add({ name, kind, path: target, range, selectionRange: selection, ...(entry.parent ? { parent: entry.parent } : {}) })) break;
    if (Array.isArray(symbol.children)) {
      if (entry.depth >= 16) out.truncated ||= symbol.children.length > 0;
      else for (const item of symbol.children) {
        if (queue.length >= 500) { out.truncated = true; break; }
        queue.push({ raw: item, depth: entry.depth + 1, parent: name });
      }
    }
  }
  return out;
}
async function normalizeDefinitions(raw: unknown, workspace: Workspace, check: () => void, references = false): Promise<BoundedResults> {
  const out = new BoundedResults();
  if (raw === null) return out;
  if (references && !Array.isArray(raw)) throw Error("Malformed references response");
  const values = Array.isArray(raw) ? raw : [raw];
  if (values.length > 500) out.truncated = true;
  for (const item of values.slice(0, 500)) {
    check();
    const obj = object(item);
    if (!obj || (references && own(obj, "targetUri"))) { out.truncated = true; continue; }
    const target = await relativeUri(workspace, obj.targetUri ?? obj.uri);
    const range = checkedRange(obj.targetSelectionRange ?? obj.range);
    if (!target || !range) { out.truncated = true; continue; }
    if (!out.add({ path: target, range })) break;
  }
  return out;
}
async function workspaceSymbols(raw: unknown, workspace: Workspace, check: () => void): Promise<BoundedResults> {
  const out = new BoundedResults();
  if (raw === null) return out;
  if (!Array.isArray(raw)) throw Error("Malformed workspace symbols response");
  if (raw.length > 500) out.truncated = true;
  for (const item of raw.slice(0, 500)) {
    check();
    const sym = object(item), loc = object(sym?.location), kind = sym?.kind;
    const name = safeText(sym?.name, 256), range = checkedRange(loc?.range);
    if (!name || !range || !isInt(kind) || kind < 1 || kind > 26) { out.truncated = true; continue; }
    const target = await relativeUri(workspace, loc?.uri);
    if (!target) { out.truncated = true; continue; }
    const container = safeText(sym?.containerName, 256);
    if ((typeof sym?.name === "string" && sym.name.length>256) ||
        (typeof sym?.containerName === "string" && sym.containerName.length>256)) out.truncated=true;
    if (!out.add({ name, kind, path: target, range, ...(container ? {container} : {}) })) break;
  }
  return out;
}
function normalizeDiagnostics(raw: unknown): BoundedResults {
  const out = new BoundedResults();
  if (!Array.isArray(raw)) throw Error("Malformed diagnostic response");
  for (const item of raw.slice(0, 500)) {
    const obj = object(item);
    const range = checkedRange(obj?.range), message = safeText(obj?.message);
    if (!obj || !range || message === undefined) { out.truncated = true; continue; }
    const severity = isInt(obj.severity) && obj.severity >= 1 && obj.severity <= 4 ? obj.severity : undefined;
    const source = safeText(obj.source, 128);
    const code = isInt(obj.code) ? obj.code : safeText(obj.code, 128);
    if (typeof obj.message === "string" && obj.message.length > LIMIT.message) out.truncated = true;
    if (!out.add({ range, message, ...(severity !== undefined ? { severity } : {}),
      ...(source !== undefined ? { source } : {}), ...(code !== undefined ? { code } : {}) })) break;
  }
  if (raw.length > 500) out.truncated = true;
  return out;
}
function normalizeHover(raw: unknown): { result: unknown; truncated: boolean } {
  if (raw === null) return { result: null, truncated: false };
  const hover = object(raw);
  if (!hover) throw Error("Malformed hover response");
  const values = Array.isArray(hover.contents) ? hover.contents : [hover.contents];
  let truncated = values.length > 32;
  const contents: { text: string; kind: string }[] = [];
  let bytes = 0;
  for (const item of values.slice(0, 32)) {
    const obj = object(item);
    const original = typeof item === "string" ? item : obj?.value;
    const text = safeText(original, LIMIT.message);
    if (text === undefined) { truncated = true; continue; }
    if (typeof original === "string" && original.length > LIMIT.message) truncated = true;
    const value = { text, kind: obj?.kind === "markdown" || typeof obj?.language === "string" ? "markdown" : "plaintext" };
    const size = byteLength(JSON.stringify(value)) + 1;
    if (bytes + size > LIMIT.resultBytes) { truncated = true; break; }
    contents.push(value); bytes += size;
  }
  const range = checkedRange(hover.range);
  return { result: { contents, ...(range ? { range } : {}) }, truncated };
}

export async function runLsp(workspace: Workspace, config: LspConfig, request: LspRequest, signal?: AbortSignal): Promise<LspResult> {
  active(signal);
  validateConfig(config);
  if (!["inspect", "symbols", "definition", "references", "type-definition", "implementation", "workspace-symbols", "hover", "diagnostics"].includes(request.action)) throw Error("Invalid LSP action");
  let document: { uri: string; relative: string; text: string; language: string; position?: Position } | undefined;
  if (request.action === "workspace-symbols") {
    if (typeof request.query !== "string" || !request.query.trim() || !safeArg(request.query) || byteLength(request.query) > 512)
      throw Error("LSP workspace symbol query must be 1 to 512 bytes of nonempty text without controls");
  }
  if (request.action !== "inspect" && (request.action !== "workspace-symbols" || request.path !== undefined)) {
    if (request.action === "references" && request.includeDeclaration !== undefined && typeof request.includeDeclaration !== "boolean")
      throw Error("LSP includeDeclaration must be a boolean");
    if (typeof request.path !== "string") throw Error("LSP requires a workspace-relative path");
    const checked = await workspace.checked(request.path, "read");
    const text = await workspace.read(request.path);
    const language = config.language ?? LANGUAGES[path.extname(request.path).toLowerCase()];
    if (!language) throw Error("Unknown LSP language; configure VELL_LSP_LANGUAGE explicitly");
    const position = "position" in request ? inDocumentPosition(request.position, text) : undefined;
    if ((["references", "definition", "implementation", "type-definition", "hover"].includes(request.action)) && !position) throw Error("LSP action requires position");
    document = { uri: pathToFileURL(checked.absolute).href, relative: request.path, text, language, ...(position ? {position} : {}) };
  }
  let executable: string;
  try {
    executable = await realpath(config.executable);
    if (!(await stat(executable)).isFile()) throw Error("Not a file");
  } catch { throw Error("Explicit language server executable does not exist or is inaccessible"); }
  active(signal);
  const wire = new Wire(workspace.root, executable, config.args, config.timeoutMs, signal);
  let initialized = false, opened: string | undefined;
  let caps: LspCapabilities | undefined, result: unknown;
  let truncated = false, shutdown: LspResult["shutdown"] = "terminated";
  try {
    const root = pathToFileURL(workspace.root).href;
    const response = await wire.request("initialize", {
      processId: process.pid, clientInfo: { name: "Vell" }, rootUri: root,
      workspaceFolders: [{ uri: root, name: "workspace" }],
      capabilities: {
        general: { positionEncodings: ["utf-16"] },
        workspace: { applyEdit: false, configuration: false, workspaceFolders: true, symbol: { dynamicRegistration: false } },
        textDocument: {
          synchronization: { dynamicRegistration: false, willSave: false, didSave: false },
          documentSymbol: { dynamicRegistration: false, hierarchicalDocumentSymbolSupport: true },
          references: { dynamicRegistration: false },
          implementation: { dynamicRegistration: false, linkSupport: true },
          typeDefinition: { dynamicRegistration: false, linkSupport: true },
          definition: { dynamicRegistration: false, linkSupport: true },
          hover: { dynamicRegistration: false, contentFormat: ["plaintext", "markdown"] },
          publishDiagnostics: { relatedInformation: false, versionSupport: true },
          diagnostic: { dynamicRegistration: false, relatedDocumentSupport: false },
        },
      },
      trace: "off",
    });
    caps = capabilities(response);
    wire.notify("initialized", {});
    initialized = true;
    if (request.action === "inspect") result = { configured: true, readOnly: true };
    else if (request.action === "workspace-symbols") {
      if (!caps.workspaceSymbols) throw Error("Language server does not advertise workspace symbols");
      // Some servers index only projects containing an open document. Open
      // exactly the optional user-selected anchor; never guess which files to send.
      if (document && caps.documentSync === "open-close") {
        wire.notify("textDocument/didOpen", {textDocument:{uri:document.uri,languageId:document.language,version:1,text:document.text}});
        opened = document.uri;
      }
      const raw = await wire.request("workspace/symbol", {query: request.query});
      const out = await workspaceSymbols(raw, workspace, () => wire.check());
      result = out.items; truncated = out.truncated;
    } else {
      if (!document) throw Error("Document not prepared");
      if ((request.action === "symbols" && !caps.symbols) ||
          (request.action === "definition" && !caps.definition) ||
          (request.action === "references" && !caps.references) ||
          (request.action === "type-definition" && !caps.typeDefinition) ||
          (request.action === "implementation" && !caps.implementation) ||
          (request.action === "hover" && !caps.hover)) throw Error("Language server does not advertise this capability");
      const textDocument = { uri: document.uri };
      wire.trackDiagnostics(document.uri);
      if (caps.documentSync === "open-close") {
        wire.notify("textDocument/didOpen", { textDocument: {
          uri: document.uri, languageId: document.language, version: 1, text: document.text,
        } });
        opened = document.uri;
      }
      switch (request.action) {
        case "symbols": {
          const raw = await wire.request("textDocument/documentSymbol", { textDocument });
          const out = await normalizeSymbols(raw, workspace, document.relative, () => wire.check());
          result = out.items; truncated = out.truncated; break;
        }
        case "references":
        case "type-definition":
        case "implementation":
        case "definition": {
          const method = request.action === "type-definition" ? "typeDefinition" : request.action;
          const context = request.action === "references" ? {context:{includeDeclaration:request.includeDeclaration ?? true}} : {};
          const raw = await wire.request("textDocument/" + method, { textDocument, position: document.position, ...context });
          const out = await normalizeDefinitions(raw, workspace, () => wire.check(), request.action === "references");
          result = out.items; truncated = out.truncated; break;
        }
        case "hover": {
          const out = normalizeHover(await wire.request("textDocument/hover", { textDocument, position: document.position }));
          result = out.result; truncated = out.truncated; break;
        }
        case "diagnostics": {
          if (caps.pullDiagnostics) {
            const response = object(await wire.request("textDocument/diagnostic", { textDocument }));
            if (response?.kind !== "full") throw Error("Language server did not return a full diagnostic report");
            const out = normalizeDiagnostics(response.items);
            result = { status: "reported", transport: "pull", items: out.items };
            truncated = out.truncated || object(response.relatedDocuments) !== undefined;
          } else {
            const report = await wire.awaitDiagnostics();
            if (!report) result = { status: "not-reported", transport: "push", items: [] };
            else {
              const out = normalizeDiagnostics(report.diagnostics);
              result = { status: "reported", transport: "push", items: out.items };
              truncated = out.truncated;
            }
          }
          break;
        }
      }
    }
    wire.check();
  } finally {
    shutdown = await wire.close(initialized, opened);
  }
  active(signal);
  if (!caps) throw Error("Language server did not initialize");
  return { action: request.action, capabilities: caps, source: "language-server", result, truncated, shutdown };
}
