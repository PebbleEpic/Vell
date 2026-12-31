/** Bounded newline framing for MCP stdio. Scan only new bytes; retained data
 * grows geometrically, not by repeatedly concatenating/rescanning the prefix.
 * The consumer must parse the view synchronously (the buffer is reused). */
export class McpLineFramer {
  private tail: Buffer = Buffer.alloc(0);
  private used = 0;
  constructor(private readonly limit: number) {
    if (!Number.isSafeInteger(limit) || limit < 1) throw Error("Invalid MCP frame limit");
  }
  private append(part: Buffer): void {
    const needed = this.used + part.length;
    if (needed > this.limit) throw Error("MCP frame exceeds byte limit");
    if (needed > this.tail.length) {
      const allocated = Buffer.allocUnsafe(Math.min(this.limit, Math.max(needed, 256, 2 * this.tail.length)));
      this.tail.copy(allocated, 0, 0, this.used);
      this.tail = allocated;
    }
    part.copy(this.tail, this.used);
    this.used = needed;
  }
  feed(data: Buffer, consume: (line: Buffer) => void): void {
    let start = 0;
    while (start < data.length) {
      const end = data.indexOf(10, start);
      if (end < 0) { this.append(data.subarray(start)); return; }
      const part = data.subarray(start, end);
      if (!this.used) {
        if (part.length > this.limit) throw Error("MCP frame exceeds byte limit");
        consume(part);
      } else {
        this.append(part);
        const frame = this.tail.subarray(0, this.used);
        this.used = 0;
        consume(frame);
      }
      start = end + 1;
    }
  }
}
