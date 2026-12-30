/**
 * Adapted from T3 Code's packages/provider-acp/src/server/stderr.ts.
 * Upstream: https://github.com/pingdotgg/t3code
 * Commit: 2962e95827b90a9ea7e0ecdd7ef1b43f7ccedd38
 * Copyright (c) 2026 T3 Tools Inc. (MIT)
 * Full permission/disclaimer text: engine/notices/T3CODE-LICENSE.txt
 *
 * Vell adaptations: explicit diagnostic-only boundary, truncation marker and
 * conservative first-line omission for clipped chunks, terminal-control filtering,
 * longest-home-first reduction. This is NOT complete secret detection. Raw stderr
 * remains suppressed by external adapters unless separately authorized/scoped.
 */
const ACP_STDERR_TAIL_MAX_CHARS = 4_096;
const CLIPPED = "[diagnostic truncated]\n";

const PAIRING_URL_PATTERN = /https?:\/\/[^\s]*\/pair#[^\s]*/gi;
const SIGN_IN_URL_PATTERN = /https?:\/\/accounts\.google\.com[^\s]*/gi;
const BEARER_TOKEN_PATTERN = /\bBearer\s+[A-Za-z0-9._\-+=/]+/gi;
const BASIC_AUTH_PATTERN = /\bAuthorization:\s*Basic\s+\S+/gi;
const API_KEY_HEADER_PATTERN = /\bx-api-key:\s*\S+/gi;
const SECRET_TOKEN_PATTERN =
  /\b(?:sk-[A-Za-z0-9][A-Za-z0-9_-]{7,}|ghp_[A-Za-z0-9]+|xox[a-zA-Z]-[A-Za-z0-9-]+)\b/g;

export const T3_DIAGNOSTIC_MAX_CHARS = ACP_STDERR_TAIL_MAX_CHARS;

/** Standalone bounded diagnostic tail, retaining the original tail strategy.
 * The marker survives multiple appends. Redact only the complete accumulated
 * diagnostic, never stream partial raw chunks to a person, model or transcript.
 */
export function appendT3DiagnosticTail(current: string, chunk: string): string {
  // If the incoming chunk alone exceeds the whole tail, avoid copying it.
  if (chunk.length >= ACP_STDERR_TAIL_MAX_CHARS) {
    if (chunk.length === ACP_STDERR_TAIL_MAX_CHARS && current.length === 0) return chunk;
    return CLIPPED + chunk.slice(-(ACP_STDERR_TAIL_MAX_CHARS - CLIPPED.length));
  }
  const alreadyClipped = current.startsWith(CLIPPED);
  const previous = alreadyClipped ? current.slice(CLIPPED.length) : current;
  // No need to create an unbounded temporary concatenated string.
  const maximum = ACP_STDERR_TAIL_MAX_CHARS - (alreadyClipped ? CLIPPED.length : 0);
  if (previous.length + chunk.length <= maximum) {
    return (alreadyClipped ? CLIPPED : "") + previous + chunk;
  }
  const room = ACP_STDERR_TAIL_MAX_CHARS - CLIPPED.length;
  if (chunk.length >= room) return CLIPPED + chunk.slice(-room);
  return CLIPPED + previous.slice(-(room - chunk.length)) + chunk;
}

/** Adapted T3 diagnostic sanitization. Call before presenting error messages;
 * use Vell's exact configured-credential redaction as an additional barrier.
 * Do not pass provider answers, file contents or argv through this transformation.
 */
export function sanitizeT3Diagnostic(
  text: string,
  homeDirectory: string,
  environment: NodeJS.ProcessEnv = process.env,
): string {
  // Regex work and display are bounded; ensure clipping does not expose the
  // remainder of a token whose sensitive prefix was discarded from the tail.
  const bounded = text.length > ACP_STDERR_TAIL_MAX_CHARS ? appendT3DiagnosticTail("", text) : text;
  const clipped = bounded.startsWith(CLIPPED);
  const raw = clipped ? bounded.slice(CLIPPED.length) : bounded;
  const newline = raw.search(/[\r\n]/u);
  let result = clipped ? (newline < 0 ? "" : raw.slice(newline + 1)) : raw;
  // Strip display-only controls before token matching: otherwise removing a
  // hidden character could reconstruct a sensitive-looking token after redaction.
  result = result.replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/gu, "");
  const homes = [environment.HOME, environment.USERPROFILE, homeDirectory].filter(
    (value): value is string => typeof value === "string" && value.length > 1,
  );
  for (const home of [...new Set(homes)].sort((a,b) => b.length-a.length)) {
    result = result.split(home).join("~");
  }
  result = result
    .replace(PAIRING_URL_PATTERN, "[pairing-url]")
    .replace(SIGN_IN_URL_PATTERN, "[sign-in-url]")
    .replace(BEARER_TOKEN_PATTERN, "Bearer [redacted]")
    .replace(BASIC_AUTH_PATTERN, "Authorization: Basic [redacted]")
    .replace(API_KEY_HEADER_PATTERN, "x-api-key: [redacted]")
    .replace(SECRET_TOKEN_PATTERN, "[redacted]")
    .trim();
  if (clipped) result = result ? CLIPPED + result : CLIPPED.trimEnd();
  // Redaction replacements may grow very short tokens, so cap again without
  // clipping a raw credential (only already-sanitized display text remains).
  return result.length <= ACP_STDERR_TAIL_MAX_CHARS ? result : result.slice(0, ACP_STDERR_TAIL_MAX_CHARS);
}
