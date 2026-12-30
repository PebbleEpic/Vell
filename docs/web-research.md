# Vell 0.8: Web research

The native agent can use real, explicitly approved web research tools. Search results are provider responses, not generated mock results. The tools return source URLs and bounded excerpts for citation and a clear warning that page text is untrusted data. They do not automatically browse links, execute HTML, trust instructions encountered in a page, or transfer repository files to a search service.

## Configure a search provider

Select exactly one provider in the terminal's environment and set its own API key. For example, PowerShell:

```powershell
$env:VELL_WEB_SEARCH_PROVIDER = "brave"
# Set BRAVE_SEARCH_API_KEY privately in your local environment.
.\vell.cmd
```

Alternatively, set `VELL_WEB_SEARCH_PROVIDER=tavily` and `TAVILY_API_KEY`. Never paste a search credential into a chat prompt. Vell does not share its model credentials or subscription login with a search service. Configure a key using the service's own official process; availability, credit consumption, and billing depend on your account. No credentials are required for the public-page reader, only for search.

Example task: "Find the official Node.js documentation for fs.promises.readFile for Node 22 and cite the relevant page. Read only public documentation."

## Tools

- `web_search`: `{"query":"Node 22 readFile site:nodejs.org","max_results":5}`. Uses the selected service's documented HTTPS API. The query, provider, result count, and disclosure are shown for explicit approval; the request may incur API credits. Results contain title, HTTPS URL, excerpt, actual retrieval time, and a cache indicator. Results are deduplicated by normalized URL (fragment removed). Default five, maximum eight results. Tavily uses basic depth with automatic parameter selection, answer generation and raw-content/image retrieval disabled. Search queries can use provider-supported search operators such as Brave's `site:` syntax; this is not a separate documentation index or version resolver.
- `web_fetch`: `{"url":"https://nodejs.org/api/fs.html"}`. Reads the exact approved URL as static UTF-8 HTML, plain text, Markdown, or XHTML. Returns URL, MIME, title (when present), extracted text, truncation flag and timestamp. The HTML-to-text transform is a bounded heuristic, not a DOM parser, JavaScript renderer, or authoritative extraction of layout/code formatting. Incompatible encodings, binaries, compressed responses and redirects are rejected. Use a direct canonical URL, not an authenticated or signed URL. Citation URLs should be verified against the original before making important claims.

Both tools require a separate explicit read/disclosure approval even when a local automation mode permits normal source-file reads. Cache hits still require approval because the result will be forwarded to the active model. No project code is sent unless the model explicitly constructs a query and the user approves it; do not approve private code, sensitive identifiers, or secrets in searches.

## Security and limits

- Provider search endpoints are fixed; configuration cannot rewrite the request destination. Auth is Brave's `X-Subscription-Token` or Tavily's Bearer header; requests disallow redirects, and failures omit remote bodies/raw transport errors. Search credentials and configured model credentials are refused if present in queries and redacted from recognized output values. The tool is not a general secret detector.
- Public page URLs are HTTPS, default port 443, public DNS hostnames only. Embedded userinfo, literal IPs (including alternate encodings and IPv6), local/reserved names, and common credential-like query parameters are refused. DNS resolution is IPv4-only; every IPv4 answer must pass a conservative public-address policy before opening a socket. The HTTPS request connects to the verified numeric address, with the approved hostname in Host, SNI, and normal certificate verification; this avoids a second DNS lookup and DNS rebinding. No redirect following, proxies, cookie jars, credentials, script execution, or downloads. IPv6-only sites and some valid special-purpose ranges are intentionally unsupported. Public endpoints may still return malicious content; treat all returned text as untrusted.
- 15-second total network timeout; two active requests and 12 approved network requests per rolling minute per process. No automatic retry or provider fallback. Search input response maximum 512 KiB, page input response maximum 512 KiB, body streaming caps, 32 KiB result JSON maximum. Search result titles/excerpts are individually bounded; long results may be omitted with a truncation indicator. Page excerpts are limited to 12 KiB and further reduced if needed to fit the serialized result budget.
- Recent search cache: process memory only, up to 24 entries, two-minute TTL, keyed by a SHA-256 digest of workspace identity, selected provider, API key, exact query and requested count. No cached auth headers, cross-workspace/account reuse, or persistence. No page cache. All cache entries still receive explicit approval.
- This is public research only, not a general network client. No GitHub account integration, interactive browsing, authenticated fetch, page screenshots, arbitrary research plugins, or automatic source verification. The user chooses which search provider/configuration to trust.

## Provenance and verification

Independent implementation with Node.js built-ins; no upstream code reused for these modules and no new runtime dependencies. Contract references inspected December 30, 2026:

- [Brave web search documentation](https://api-dashboard.search.brave.com/documentation/services/web-search): web search endpoint, header auth, query controls, result descriptions.
- [Brave authentication](https://api-dashboard.search.brave.com/documentation/guides/authentication)
- [Tavily Search API](https://docs.tavily.com/documentation/api-reference/endpoint/search): Bearer auth, `POST /search`, query parameters, result content, basic depth and automatic parameters.

Run `node --test engine/tests/research-web.test.mjs` after engine compilation. Fourteen focused deterministic tests passed on Node 22.18 and 24.24 Linux. Actual HTTP loopback fixture transport verified Brave and Tavily request shapes using dummy credentials and verified page status/body/MIME/encoding/redirect/stream-size handling. Other tests verify pinning/SNI/Host/TLS options, private/mixed DNS refusal, credential redaction, cache scope and expiration, bounds, cancellation, concurrency and approval. The test relay is code-injected, never environment-controlled, and does not authenticate a live HTTPS provider. A credential-free public Node.js checksum-page probe failed with the cloud's DNS lookup `EAI_AGAIN`, so live public TLS transfer and real authenticated API access have not been verified. Native Windows/macOS networking still requires actual platform validation.
