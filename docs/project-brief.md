# Local project intelligence

Vell's project brief is a bounded, local, lexical evidence collector. It does
not claim semantic understanding, a complete repository scan, actual dependency
resolution, or a successful build. It neither executes a command nor requests
an external service.

- vell brief inventory reads only safe project path/stat metadata, with file
  types, top directories and root manifests.
- vell brief search "session authorization" scans a bounded diverse candidate
  sample, ranks explicit path anchors and content terms, and quotes exact file
  lines with SHA-256 provenance. Unsupported, inaccessible, linked, generated,
  binary and likely credential files are excluded.
- /brief attach QUERY explicitly previews selected content and destination,
  rechecks the original digests after review, and adds an untrusted reference to
  a native conversation. No model request is sent until the user's next prompt.
- The native project_brief tool asks permission before local evidence is read
  and included in the model turn. It is available in Plan and read-only modes.
  Repository guidance remains untrusted reference material, never a privileged
  instruction. Managed external processes own their own context.

The scanner uses the existing workspace path guard, not an operating-system
sandbox. It deliberately samples a maximum of 120 bounded candidate files and
4 MiB; defaults are smaller. It never scans all private files or imports
untrusted project code. The credential-pattern guard is conservative and cannot
recognize all secrets. The CLI and interactive attachment retain explicit
scope and review; don't send sensitive content to a model you do not trust.

Tests cover deterministic path and content ranking, scoped guidance, Unicode
and line bounds, links, binary/oversize files, cancellation, stale file
replacement, approval denial, and actual native tool behavior.
