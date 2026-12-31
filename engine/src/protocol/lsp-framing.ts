/** Incremental LSP Content-Length decoder. Input bytes are visited once; a
 * fragmented body is copied into its final allocation, never re-concatenated.
 * The caller separately bounds total traffic and message count. */
export class LspFrameReader {
  private readonly header: Buffer;
  private headerSize = 0;
  private expected = 0;
  private body: Buffer | undefined;
  private bodySize = 0;
  constructor(headerLimit: number, private readonly frameLimit: number) {
    this.header = Buffer.alloc(headerLimit + 4);
  }
  push(chunk: Buffer, onFrame: (body: Buffer) => void): void {
    let offset = 0;
    while (offset < chunk.length) {
      if (this.expected === 0) {
        if (this.headerSize === this.header.length) throw Error("LSP header limit");
        this.header[this.headerSize++] = chunk[offset++]!;
        const n = this.headerSize;
        if (n < 4 || this.header[n-1] !== 10 || this.header[n-2] !== 13 ||
            this.header[n-3] !== 10 || this.header[n-4] !== 13) continue;
        this.expected = decodeLength(this.header.toString("latin1", 0, n-4), this.frameLimit);
        this.headerSize = 0;
      } else {
        const take = Math.min(chunk.length-offset, this.expected-this.bodySize);
        if (!this.body && take === this.expected) {
          const view = chunk.subarray(offset, offset+take);
          this.expected = 0;
          offset += take;
          onFrame(view);
          continue;
        }
        this.body ??= Buffer.allocUnsafe(this.expected);
        chunk.copy(this.body, this.bodySize, offset, offset+take);
        this.bodySize += take;
        offset += take;
        if (this.bodySize === this.expected) {
          const complete = this.body;
          this.body = undefined; this.bodySize = 0; this.expected = 0;
          onFrame(complete);
        }
      }
    }
  }
}
function decodeLength(header: string, limit: number): number {
  let length: number | undefined, sawType = false;
  for (const line of header.split("\r\n")) {
    const match = /^([A-Za-z-]+):[ \t]*([\x20-\x7e\t]*)$/u.exec(line);
    if (!match) throw Error("Malformed LSP header");
    const name = match[1]!.toLowerCase(), value = match[2]!.trim();
    if (name === "content-length") {
      if (length !== undefined || !/^\d+$/u.test(value)) throw Error("Invalid Content-Length");
      length = Number(value);
    } else if (name === "content-type") {
      if (sawType) throw Error("Duplicate LSP Content-Type");
      sawType = true;
      const params = value.split(";").slice(1);
      let sawCharset = false;
      for (const param of params) {
        if (!/^\s*charset\b/iu.test(param)) continue;
        if (sawCharset || !/^\s*charset\s*=\s*(?:utf-?8|"utf-?8")\s*$/iu.test(param)) throw Error("Unsupported LSP charset");
        sawCharset = true;
      }
    }
  }
  if (length === undefined || !Number.isSafeInteger(length) || length < 1 || length > limit)
    throw Error("Invalid LSP frame length");
  return length;
}
