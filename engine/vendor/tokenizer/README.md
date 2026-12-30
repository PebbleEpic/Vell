# Vell offline tokenizer assets

These files are a narrowly vendored subset of MIT-licensed **js-tiktoken 1.0.21** (JavaScript port of OpenAI tiktoken), npm distribution and source commit `4c8b748e07992c00386f3180af5c574b27b65139`. Its sole dependency is pinned **base64-js 1.5.1**, MIT. The original notices are adjacent.

- js-tiktoken: https://www.npmjs.com/package/js-tiktoken/v/1.0.21
- js-tiktoken source: https://github.com/dqbd/tiktoken/tree/4c8b748e07992c00386f3180af5c574b27b65139
- base64-js: https://www.npmjs.com/package/base64-js/v/1.5.1
- Upstream OpenAI tokenizer mapping: https://github.com/openai/tiktoken/blob/main/tiktoken/model.py

The npm distribution integrity and verified local tarballs:

| Package | Integrity (SHA-512/base64) |
|---|---|
| js-tiktoken 1.0.21 | `biOj/6M5qdgx5TKjDnFT1ymSpM5tbd3ylwDtrQvFQSu0Z7bBYko2dF+W/aUkXUPuk6IVpRxk/3Q2sHOzGlS36g==` |
| base64-js 1.5.1 | `AKpaYlHn8t4SVbOHCy+b5+KKgvR4vrsD8vbvrbiQJps7fKDTkjkDry6ji0rUJjC0kzbNePLwzxq8iypo41qeWA==` |

Only these upstream artifacts are distributed:
- `package/dist/lite.cjs` → `lite.cjs`, with the dependency path `require('base64-js')` rewritten to the bundled local `require('./base64-js.cjs')`, and a Vell-specific optional encode-only constructor path. It streams compressed rows into the original forward rank map without constructing the temporary expanded object or reverse decoding map. The original default constructor and encode algorithm remain unchanged. Vell selects encode-only and does not use decode; tests compare every forward rank and multilingual token sequences against the original constructor.
- `package/dist/ranks/cl100k_base.cjs` and `package/dist/ranks/o200k_base.cjs` → `ranks/`, byte-identical.
- base64-js `package/index.js` → `base64-js.cjs`, byte-identical.
- js-tiktoken source repository MIT license at the pinned commit → `LICENSE-tiktoken`; base64-js package license → `LICENSE-base64-js`.

No full upstream repository, node_modules, install hook, network fetch, WASM or native executable is part of runtime. Verification and reproduction from tarballs can be performed with `node engine/scripts/verify-tokenizer-vendor.mjs ./js-tiktoken-1.0.21.tgz ./base64-js-1.5.1.tgz` (optional; requires system tar). The script only reads named pinned archives and verifies the four shipped implementation files and the dependency notice.
