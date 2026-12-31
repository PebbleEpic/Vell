import {byteLength, LIMITS} from "./limits.js";
import type {ToolSchema} from "./types.js";

type JsonObject = {[key: string]: Json};
type Json = null | boolean | string | number | JsonObject | Json[];
type Rule = Record<string, unknown>;

// These bound work on open MCP payloads as well as on declared properties.
// The root is one value node; object keys are paired with counted values.
const MAX_DEPTH = 32;
const MAX_NODES = 8192;
const INVALID = Symbol("invalid tool arguments");
function reject(): never { throw INVALID; }
function unsafeKey(key: string): boolean {
  return key === "__proto__" || key === "constructor" || key === "prototype";
}
function record(value: unknown): value is Rule {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

// A decimal so close to an integer that JS rounds it into one must not
// silently pass an integer boundary (including nonzero underflow to zero).
function integralSpelling(token: string): boolean {
  const e = token.search(/[Ee]/);
  const mantissa = e < 0 ? token : token.slice(0, e);
  const dot = mantissa.indexOf(".");
  let digits = (dot < 0 ? 0 : mantissa.length - dot - 1)
    - (e < 0 ? 0 : Number(token.slice(e + 1)));
  for (let i = mantissa.length - 1; digits > 0 && i >= 0; i--) {
    const ch = mantissa[i];
    if (ch === "." || ch === "-") continue;
    if (ch !== "0") return false;
    digits--;
  }
  return true;
}

// Do not parse an object with plain JSON.parse first: V8 silently accepts
// duplicate keys, so an earlier value disappears before review. Delegate
// string decoding to its JSON implementation (including all escape forms).
class ArgumentReader {
  private at = 0;
  private nodes = 0;
  private readonly atom = /true|false|null|-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/y;
  constructor(private readonly source: string) {}

  read(): Json {
    const result = this.value(0);
    this.space();
    if (this.at !== this.source.length) reject();
    return result;
  }
  private space(): void {
    while (this.at < this.source.length) {
      const c = this.source.charCodeAt(this.at);
      if (c !== 32 && c !== 9 && c !== 10 && c !== 13) break;
      this.at++;
    }
  }
  private take(ch: string): boolean {
    if (this.source[this.at] !== ch) return false;
    this.at++;
    return true;
  }
  private string(): string {
    const start = this.at++;
    while (this.at < this.source.length) {
      const code = this.source.charCodeAt(this.at++);
      if (code === 92) this.at++; // JSON.parse checks the skipped escape.
      else if (code === 34) return JSON.parse(this.source.slice(start, this.at)) as string;
    }
    return reject();
  }
  private value(depth: number): Json {
    if (++this.nodes > MAX_NODES) reject();
    this.space();
    const ch = this.source[this.at];
    if (ch === '"') return this.string();
    if (ch === "{" || ch === "[") {
      if (depth >= MAX_DEPTH) reject();
      this.at++;
      this.space();
      if (ch === "{") {
        const result: JsonObject = {};
        if (this.take("}")) return result;
        for (;;) {
          if (this.source[this.at] !== '"') reject();
          const key = this.string();
          if (unsafeKey(key) || Object.hasOwn(result, key)) reject();
          this.space();
          if (!this.take(":")) reject();
          const value = this.value(depth + 1);
          // Mirrors JSON.parse's CreateDataProperty even for Object.prototype names.
          Object.defineProperty(result, key, {value, writable: true, enumerable: true, configurable: true});
          this.space();
          if (this.take("}")) return result;
          if (!this.take(",")) reject();
          this.space();
        }
      }
      const result: Json[] = [];
      if (this.take("]")) return result;
      for (;;) {
        result.push(this.value(depth + 1));
        this.space();
        if (this.take("]")) return result;
        if (!this.take(",")) reject();
      }
    }

    this.atom.lastIndex = this.at;
    const match = this.atom.exec(this.source);
    if (!match) reject();
    this.at = this.atom.lastIndex;
    const token = match[0];
    if (token === "true") return true;
    if (token === "false") return false;
    if (token === "null") return null;
    const number = Number(token);
    if (!Number.isFinite(number) ||
        (Number.isSafeInteger(number) && /[.Ee]/.test(token) && !integralSpelling(token))) reject();
    return number;
  }
}

// The dialect is intentionally limited to Vell's own advertised tool schemas.
// New constraint keywords must gain an implementation before accepting input.
const KEYWORDS = new Set([
  "type", "description", "properties", "required", "additionalProperties", "items", "uniqueItems",
  "minItems", "maxItems", "minLength", "maxLength", "minimum", "maximum", "enum",
]);
function bounds(n: number, lo: unknown, hi: unknown): void {
  if (lo !== undefined && (typeof lo !== "number" || !Number.isFinite(lo) || n < lo)) reject();
  if (hi !== undefined && (typeof hi !== "number" || !Number.isFinite(hi) || n > hi)) reject();
}
function canonical(value: Json): string {
  if (Array.isArray(value)) return "[" + value.map(canonical).join(",") + "]";
  if (value !== null && typeof value === "object") {
    return "{" + Object.keys(value).sort().map(k => JSON.stringify(k) + ":" + canonical(value[k]!)).join(",") + "}";
  }
  return JSON.stringify(value);
}
function matchRule(value: Json, rule: unknown): void {
  if (!record(rule) || Object.keys(rule).some(k => !KEYWORDS.has(k))) reject();
  if (rule.enum !== undefined && (!Array.isArray(rule.enum) || !rule.enum.includes(value))) reject();
  switch (rule.type) {
    case "object": {
      if (!record(value)) reject();
      const props = rule.properties, extra = rule.additionalProperties;
      if (props !== undefined && !record(props)) reject();
      if (extra !== undefined && typeof extra !== "boolean" && !record(extra)) reject();
      if (rule.required !== undefined && (!Array.isArray(rule.required) ||
          !rule.required.every(k => typeof k === "string" && Object.hasOwn(value, k)))) reject();
      for (const [key, child] of Object.entries(value)) {
        if (props !== undefined && Object.hasOwn(props, key)) matchRule(child, props[key]);
        else if (extra === false) reject();
        else if (record(extra)) matchRule(child, extra);
      }
      break;
    }
    case "array": {
      if (!Array.isArray(value)) reject();
      bounds(value.length, rule.minItems, rule.maxItems);
      if (rule.items !== undefined) for (const child of value) matchRule(child, rule.items);
      if (rule.uniqueItems !== undefined && typeof rule.uniqueItems !== "boolean") reject();
      if (rule.uniqueItems && new Set(value.map(canonical)).size !== value.length) reject();
      break;
    }
    case "string": {
      if (typeof value !== "string") reject();
      if (rule.minLength !== undefined || rule.maxLength !== undefined) {
        let length = 0;
        for (const _ of value) length++; // JSON Schema lengths count Unicode code points.
        bounds(length, rule.minLength, rule.maxLength);
      }
      break;
    }
    case "integer":
    case "number":
      if (typeof value !== "number" || (rule.type === "integer" && !Number.isSafeInteger(value))) reject();
      bounds(value, rule.minimum, rule.maximum);
      break;
    case "boolean": if (typeof value !== "boolean") reject(); break;
    case "null": if (value !== null) reject(); break;
    default: reject();
  }
}

/** Validate one wire call against the trusted schema advertised for it.
 * This is not an executor, a workspace policy, or a replacement for approval.
 * Ordinary records preserve compatibility with the existing tool handlers. */
export function validateToolArguments(raw: string, schema: ToolSchema): Record<string, unknown> {
  try {
    if (typeof raw !== "string" || raw.length > LIMITS.promptBytes || byteLength(raw) > LIMITS.promptBytes) reject();
    const args = new ArgumentReader(raw).read();
    if (!record(args) || schema.parameters.type !== "object") reject();
    matchRule(args, schema.parameters);
    return args;
  } catch {
    // JSON SyntaxErrors can include input excerpts. Never propagate those,
    // path names, IDs or property values from a proposed tool call.
    throw new Error("Invalid tool argument JSON or schema shape");
  }
}
