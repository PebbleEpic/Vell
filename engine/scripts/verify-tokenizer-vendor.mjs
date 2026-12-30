// Obtain the explicit tarballs using npm pack js-tiktoken@1.0.21 --ignore-scripts
// and npm pack base64-js@1.5.1 --ignore-scripts.
import fs from "node:fs";
import {createHash} from "node:crypto";
import {spawnSync} from "node:child_process";
import {fileURLToPath} from "node:url";
import path from "node:path";
const [tokenizer,base64]=process.argv.slice(2);
if(!tokenizer||!base64)throw Error("Provide pinned js-tiktoken and base64-js tarballs");
const integrity=(file,expected)=>{
  const actual=createHash("sha512").update(fs.readFileSync(file)).digest("base64");
  if(actual!==expected)throw Error("Tarball integrity mismatch: "+path.basename(file));
};
integrity(tokenizer,"biOj/6M5qdgx5TKjDnFT1ymSpM5tbd3ylwDtrQvFQSu0Z7bBYko2dF+W/aUkXUPuk6IVpRxk/3Q2sHOzGlS36g==");
integrity(base64,"AKpaYlHn8t4SVbOHCy+b5+KKgvR4vrsD8vbvrbiQJps7fKDTkjkDry6ji0rUJjC0kzbNePLwzxq8iypo41qeWA==");
const vendor=fileURLToPath(new URL("../vendor/tokenizer/",import.meta.url));
const compare=(archive,member,target,transform=x=>x)=>{
  const extracted=spawnSync("tar",["-xOf",path.resolve(archive),member],{maxBuffer:8*1024*1024});
  if(extracted.error||extracted.status!==0)throw Error("Cannot read tar member "+member);
  const actual=fs.readFileSync(path.join(vendor,target));
  if(!actual.equals(transform(extracted.stdout)))throw Error("Vendored artifact mismatch "+target);
  console.log(createHash("sha256").update(actual).digest("hex")+"  "+target);
};
function adaptEncoder(value){
  let text=value.toString("utf8");
  const replace=(before,after)=>{if(!text.includes(before))throw Error("Expected upstream constructor not found");text=text.replace(before,after);};
  replace("require('base64-js')","require('./base64-js.cjs')");
  replace(String.raw`  constructor(ranks, extendedSpecialTokens) {
    this.patStr = ranks.pat_str;
    const uncompressed = ranks.bpe_ranks.split("\n").filter(Boolean).reduce((memo, x) => {`,
String.raw`  constructor(ranks, extendedSpecialTokens, encodeOnly = false) {
    this.patStr = ranks.pat_str;
    // Vell adaptation: measuring tokens never decodes. Build just the forward
    // map from individual compressed rows, avoiding the temporary expanded
    // object and per-token reverse Uint8Array storage of the original path.
    if (encodeOnly) {
      let start = 0;
      while (start < ranks.bpe_ranks.length) {
        const end = ranks.bpe_ranks.indexOf("\n", start);
        const row = ranks.bpe_ranks.slice(start, end === -1 ? ranks.bpe_ranks.length : end);
        start = end === -1 ? ranks.bpe_ranks.length : end + 1;
        if (!row) continue;
        const [_, offsetStr, ...tokens] = row.split(" ");
        const offset = Number.parseInt(offsetStr, 10);
        for (let i = 0; i < tokens.length; i++) {
          const bytes = base64__default.default.toByteArray(tokens[i]);
          this.rankMap.set(bytes.join(","), offset + i);
        }
      }
    } else {
    const uncompressed = ranks.bpe_ranks.split("\n").filter(Boolean).reduce((memo, x) => {`);
  replace(`      this.textMap.set(rank, bytes);
    }
    this.specialTokens =`,`      this.textMap.set(rank, bytes);
    }
    }
    this.specialTokens =`);
  return Buffer.from(text);
}
compare(tokenizer,"package/dist/lite.cjs","lite.cjs",adaptEncoder);
compare(tokenizer,"package/dist/ranks/cl100k_base.cjs","ranks/cl100k_base.cjs");
compare(tokenizer,"package/dist/ranks/o200k_base.cjs","ranks/o200k_base.cjs");
compare(base64,"package/index.js","base64-js.cjs");
compare(base64,"package/LICENSE","LICENSE-base64-js");
