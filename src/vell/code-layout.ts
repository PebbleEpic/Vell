/** Cell layout for a literal, already terminal-sanitized Markdown fence. */
import stringWidth from "string-width";

const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });
const transcript = /^(?:sh|shell|shellsession|console|terminal|bash|zsh|fish|cmd|bat|powershell|pwsh|ps1|text|txt|plaintext|diff|patch)$/i;
type Tone = "body" | "addition" | "removal" | "context";
export type CodeRow = { number: number; continuation: boolean; text: string; tone: Tone };

/** Never display arbitrary fence metadata (including attributes or file paths). */
export function fenceLanguage(info = ""): string {
  const tag = info.trim().split(/\s/u, 1)[0] ?? "";
  return /^[a-z0-9][a-z0-9.+#_-]{0,23}$/i.test(tag) ? tag : "";
}

function diffTone(line: string): Tone {
  if (/^(?:@@|--- |\+\+\+ |diff --git |index )/.test(line)) return "context";
  if (line.startsWith("+")) return "addition";
  return line.startsWith("-") ? "removal" : "body";
}

/** Tabs are aligned to source columns, not to the beginning of a wrapped row. */
export function layoutCode(text: string, language: string, availableCells: number) {
  const width = Number.isFinite(availableCells) ? Math.max(2, Math.floor(availableCells)) : 80;
  const lines = text.split("\n");
  const numbers = width >= 48 && lines.length >= 3 && !!language && !transcript.test(language);
  const digits = numbers ? String(lines.length).length : 0;
  const contentWidth = Math.max(2, width - (numbers ? digits + 2 : 0));
  const diff = /^(?:diff|patch)$/i.test(language);
  const rows: CodeRow[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const tone = diff ? diffTone(line) : "body";
    // Nearly all source lines are printable ASCII: don't segment every character.
    if (/^[\x20-\x7e]*$/.test(line)) {
      if (!line.length) rows.push({ number: i + 1, continuation: false, text: "", tone });
      for (let j = 0; j < line.length; j += contentWidth) {
        rows.push({ number: i + 1, continuation: j > 0, text: line.slice(j, j + contentWidth), tone });
      }
      continue;
    }
    let row = "", cells = 0, sourceColumn = 0, continuation = false;
    const flush = () => {
      rows.push({ number: i + 1, continuation, text: row, tone });
      row = ""; cells = 0; continuation = true;
    };
    const append = (segment: string, size: number) => {
      if (cells > 0 && cells + size > contentWidth) flush();
      row += segment; cells += size; sourceColumn += size;
    };
    for (const { segment } of graphemes.segment(line)) {
      if (segment === "\t") {
        const spaces = 4 - sourceColumn % 4;
        for (let j = 0; j < spaces; j++) append(" ", 1);
      } else {
        append(segment, segment.length === 1 && segment >= " " && segment <= "~" ? 1 : stringWidth(segment));
      }
    }
    flush();
  }
  return { lineCount: lines.length, digits, contentWidth, rows };
}
