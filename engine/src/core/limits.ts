export const LIMITS = Object.freeze({
  promptBytes: 64 * 1024,
  contextBytes: 512 * 1024,
  contextMessages: 4096,
  responseBytes: 2 * 1024 * 1024,
  fileBytes: 128 * 1024,
  toolOutputBytes: 32 * 1024,
  maxToolCalls: 12,
  maxSteps: 16,
  searchFiles: 500,
  searchBytes: 8 * 1024 * 1024,
  walkEntries: 10_000,
  maxMatches: 100,
  commandMs: 30_000,
  networkMs: 90_000,
  sessionBytes: 2 * 1024 * 1024,
});
export function byteLength(s: string): number { return Buffer.byteLength(s, "utf8"); }
export function boundedText(s: string, limit: number): string {
  const b = Buffer.from(s);
  if (b.length <= limit) return s;
  return b.subarray(0, limit).toString("utf8") + "\n[output truncated]";
}
export function safeTerminal(s: string): string {
  // Preserve line breaks and tab; filter terminal controls and directional control characters.
  return s.replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/gu, "");
}
export function asObject(v: unknown): Record<string, unknown> {
  if (v === null || typeof v !== "object" || Array.isArray(v)) throw new Error("Expected JSON object");
  return v as Record<string, unknown>;
}
export function stringField(o: Record<string, unknown>, k: string, limit = LIMITS.promptBytes): string {
  const v = o[k]; if (typeof v !== "string" || byteLength(v) > limit) throw new Error("Invalid " + k); return v;
}
export function count(v: unknown): number { return typeof v === "number" && Number.isFinite(v) && v >= 0 ? Math.floor(v) : 0; }
