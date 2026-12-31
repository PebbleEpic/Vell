/** A conservative exclusion layer for automatic local discovery. Not a
 * complete secret scanner, or a substitute for reviewing the reference. */
const tokenPattern=/\b(?:gh[pousr]_[A-Za-z0-9]{25,}|github_pat_[A-Za-z0-9_]{30,}|sk-(?:proj-|live-|ant-)?[A-Za-z0-9_-]{24,}|AKIA[A-Z0-9]{16}|xox[baprs]-[A-Za-z0-9-]{20,})\b/u;
export function containsIndexSecret(text:string):boolean{
 return tokenPattern.test(text)||/-----BEGIN (?:[A-Z ]+ )?PRIVATE KEY-----/u.test(text)||
 /\b(?:api[_-]?key|access[_-]?token|secret[_-]?key|password)\s*[:=]\s*["'][^"'\r\n]{14,}["']/iu.test(text)||
 /\bBearer\s+[A-Za-z0-9._-]{30,}\b/iu.test(text);
}
export function sensitiveIndexPath(relative:string):boolean{
 if(tokenPattern.test(relative))return true;
 const parts=relative.normalize("NFKC").toLowerCase().split("/");
 if(parts.some(p=>/^(?:secrets?|credentials?|private[-_]keys?|auth[-_]tokens?|tokens[-_]private|certs?|certificates?|keyrings?|passwords?|backups?|logs?|coverage|artifacts|fixtures[-_]private)$/u.test(p)))return true;
 return parts.some(part=>/(?:^|[._-])(?:secret|credential|password|private[-_]?key|api[-_]?key|access[-_]?token|auth[-_]?token)(?:[._-]|$)/u.test(part));
}
