import { readLspConfig, runLsp } from "../protocol/lsp.js";
import type { LspRequest, Position } from "../protocol/lsp.js";
import { Workspace } from "../tools/workspace.js";
import { access, constants, stat } from "node:fs/promises";

function coordinate(s: string | undefined): number {
  if (s === undefined || !/^\d{1,7}$/u.test(s)) throw Error("LSP coordinates must be zero-based decimal integers");
  const value = Number(s);
  if (value > 1_000_000) throw Error("LSP coordinate is too large");
  return value;
}
export async function runLspCommand(workspace: Workspace, values: string[], signal?: AbortSignal): Promise<unknown> {
  const command = values[0] ?? "list";
  const config = readLspConfig();
  if (command === "list") {
    if (values.length > 1) throw Error("Usage: vell lsp list");
    if (!config) return { configured: false, available: false, source: "VELL_LSP_SERVER", note: "No executable selected by user" };
    let available = false;
    try {
      await access(config.executable, constants.X_OK);
      available = (await stat(config.executable)).isFile();
    } catch { /* report unavailable without launching */ }
    return { configured: true, available, source: "VELL_LSP_SERVER", executable: config.executable,
      argumentCount: config.args.length, language: config.language ?? "infer-from-extension" };
  }
  if (!config) throw Error("Set VELL_LSP_SERVER to an explicitly trusted absolute executable and optionally VELL_LSP_ARGS to JSON argv");
  let request: LspRequest;
  switch (command) {
    case "inspect":
      if (values.length !== 1) throw Error("Usage: vell lsp inspect");
      request = { action: "inspect" }; break;
    case "symbols":
    case "diagnostics":
      if (values.length !== 2) throw Error("Usage: vell lsp " + command + " <workspace-relative-file>");
      request = { action: command, path: values[1]! }; break;
    case "workspace-symbols":
      if (values.length !== 2 && values.length !== 3) throw Error("Usage: vell lsp workspace-symbols <query> [workspace-relative-anchor-file]");
      request = { action: command, query: values[1]!, ...(values.length === 3 ? {path: values[2]!} : {}) }; break;
    case "references": {
      if (values.length !== 4 && !(values.length === 5 && values[4] === "--usages-only"))
        throw Error("Usage: vell lsp references <workspace-relative-file> <line0> <utf16character0> [--usages-only]");
      request = { action: command, path: values[1]!, position: {line: coordinate(values[2]),character: coordinate(values[3])}, includeDeclaration: values.length === 4 };
      break;
    }
    case "implementation":
    case "type-definition":
    case "definition":
    case "hover": {
      if (values.length !== 4) throw Error("Usage: vell lsp " + command + " <workspace-relative-file> <line0> <utf16character0>");
      const position: Position = { line: coordinate(values[2]), character: coordinate(values[3]) };
      request = { action: command, path: values[1]!, position };
      break;
    }
    default: throw Error("LSP actions: list, inspect, symbols, hover, definition, references, implementation, type-definition, workspace-symbols, diagnostics");
  }
  return runLsp(workspace, config, request, signal);
}
