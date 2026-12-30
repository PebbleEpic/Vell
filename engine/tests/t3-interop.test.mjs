import test from "node:test";
import assert from "node:assert/strict";
import {appendT3DiagnosticTail,sanitizeT3Diagnostic,T3_DIAGNOSTIC_MAX_CHARS} from "../dist/external/t3-interop.js";

test("T3-derived diagnostics redact homes, pairing/sign-in URLs and known auth formats",()=>{
 const text=[
  "failed in /home/example/config/foo",
  "https://example.test/pair#secret-pairing-code",
  "https://accounts.google.com/example?code=secret-signin-code",
  "Authorization: Bearer fake.bearer.token",
  "Authorization: Basic dGVzdDpwYXNz",
  "x-api-key: fake-api-key",
  "sk-fake123456789",
  "ghp_fake123456789",
  "xoxb-fake123456789"
 ].join("\n");
 const redacted=sanitizeT3Diagnostic(text,"/home/example",{HOME:"/home/example"});
 for (const value of ['/home/example','secret-pairing-code','secret-signin-code','fake.bearer.token','dGVzdDpwYXNz','fake-api-key','sk-fake123456789','ghp_fake123456789','xoxb-fake123456789']) assert(!redacted.includes(value),value);
 assert(redacted.includes('~/config/foo'));assert(redacted.includes('[pairing-url]'));assert(redacted.includes('[sign-in-url]'));
});
test("T3-derived tail bounds accumulated diagnostics and handles split credentials at final redaction",()=>{
 let raw=appendT3DiagnosticTail('failure: ','Authorization: Bear');
 raw=appendT3DiagnosticTail(raw,'er segment.secret.token');
 assert.equal(sanitizeT3Diagnostic(raw,'/none',{}),'failure: Authorization: Bearer [redacted]');
 let large=appendT3DiagnosticTail('a'.repeat(4096),'partialSecret'.repeat(1000)+'\nvisible last line');
 assert(large.length<=T3_DIAGNOSTIC_MAX_CHARS);
 assert(large.startsWith('[diagnostic truncated]\n'));
 assert.equal(sanitizeT3Diagnostic(large,'/none',{}),'[diagnostic truncated]\nvisible last line');
 large=appendT3DiagnosticTail(large,'\nnext line');
 assert.equal(sanitizeT3Diagnostic(large,'/none',{}),'[diagnostic truncated]\nvisible last line\nnext line');
});
test("truncation never displays a prefix-less clipped line; control removal is display only",()=>{
 const large='x'.repeat(12_000);
 assert.equal(sanitizeT3Diagnostic(large,'/none',{}),'[diagnostic truncated]');
 assert.equal(sanitizeT3Diagnostic('inside /home/example/project\0\x1b[31m\u202e', '/home/example',{HOME:'/home',USERPROFILE:'/home/example'}),'inside ~/project[31m');
 assert.equal(sanitizeT3Diagnostic('normal error','/none',{}),'normal error');
 assert.equal(sanitizeT3Diagnostic('Bea\u202erer hidden.bearer','/none',{}),'Bearer [redacted]');
});
test("diagnostic size is still bounded when redaction increases repeated token length",()=>{
 const text=('Bearer x ').repeat(400);
 assert(text.length<=4096);
 const result=sanitizeT3Diagnostic(text,'/none',{});
 assert(result.length<=4096);assert(!result.includes('Bearer x'));
});
