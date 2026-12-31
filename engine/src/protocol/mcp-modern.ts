import {asObject} from "../core/limits.js";

export const MCP_MODERN = "2026-07-28";
const PREFIX = "io.modelcontextprotocol/";

/** No extensions: in particular no elicitation, sampling, tasks or UI. */
export function requestMeta() {
  return {
    [PREFIX+"protocolVersion"]: MCP_MODERN,
    [PREFIX+"clientCapabilities"]: {},
    // This describes the protocol component, not the application release.
    [PREFIX+"clientInfo"]: {name:"vell-mcp", version:"2"},
  };
}

export function modernComplete(value: unknown, cacheable: boolean): Record<string,unknown> {
  const r = asObject(value);
  if (r.resultType !== "complete") {
    if (r.resultType === "input_required")
      throw Error("MCP tool requires additional interaction; no input supplied or call retried");
    throw Error("MCP unsupported or missing result type; no call retried");
  }
  if (cacheable && (!Number.isSafeInteger(r.ttlMs) || (r.ttlMs as number)<0 ||
      (r.cacheScope!=="public" && r.cacheScope!=="private"))) throw Error("MCP invalid cache metadata");
  return r;
}

export function modernDiscover(value: unknown): boolean {
  const r = modernComplete(value, true);
  if (!Array.isArray(r.supportedVersions) || !r.supportedVersions.length ||
      r.supportedVersions.length > 64 || r.supportedVersions.some(x=>typeof x!=="string" || x.length>128) ||
      !r.supportedVersions.includes(MCP_MODERN)) throw Error("Unsupported MCP protocol version; no legacy downgrade");
  const caps = asObject(r.capabilities);
  if (!Object.hasOwn(caps,"tools")) return false;
  asObject(caps.tools);
  return true;
}

export const modernError = (code:number):boolean => [-32020,-32021,-32022].includes(code);
