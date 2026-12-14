const BANG_CELL_SPEC_RE =
  /(^|\s)((?:(?:\d+|\.\d+|\d+\.\d+)[+*])?(?:[<^>]|(?:\.[<^>]))*[a-z]?)!(?!=)/g;

const SEPARATOR_BANG_TOKEN_RE = /\bseparator\s*=\s*(?:"!"|'!'|!)/;

function stripSeparatorBangFromAttrLine(attrLine: string): {
  line: string;
  stripped: boolean;
} {
  const trimmed = attrLine.trim();
  if (!trimmed.startsWith("[") || !trimmed.endsWith("]")) {
    return { line: attrLine, stripped: false };
  }
  const inner = trimmed.slice(1, -1);
  if (!SEPARATOR_BANG_TOKEN_RE.test(inner)) {
    return { line: attrLine, stripped: false };
  }
  const cleaned = inner
    .replace(/\s*,\s*separator\s*=\s*(?:"!"|'!'|!)\s*/g, "")
    .replace(/^\s*separator\s*=\s*(?:"!"|'!'|!)\s*(?:,\s*)?/, "")
    .trim();
  return { line: cleaned ? `[${cleaned}]` : "", stripped: true };
}

function convertBangTableRow(line: string, hadBangSeparator: boolean): string {
  const codeSpans: string[] = [];
  const masked = line.replace(/`[^`]*`/g, (match) => {
    const idx = codeSpans.length;
    codeSpans.push(match);
    return `\uE000${idx}\uE001`;
  });

  let bangCount = 0;
  let converted = masked.replace(BANG_CELL_SPEC_RE, (_m, lead: string, spec: string) => {
    bangCount++;
    return `${lead}${spec}|`;
  });

  if (hadBangSeparator && bangCount >= 2 && /(?<!\\)\|/.test(masked)) {
    // Preserve literal bitwise-OR `|` inside cells of explicit `[separator="!"]` rows
    // (such as `vxrm.VALUE`) while keeping `!Col1 |Col2` mixed header rows intact.
    converted = masked
      .replace(/(?<!\\)\|/g, "\\|")
      .replace(BANG_CELL_SPEC_RE, "$1$2|")
      .replace(/\\!/g, "!");
  } else if (hadBangSeparator) {
    converted = converted.replace(/\\!/g, "!");
  }

  return converted.replace(/\uE000(\d+)\uE001/g, (_m, idx: string) => codeSpans[Number(idx)]);
}

function unflattenXmlCollapsedAdoc(text: string): string {
  let out = text;
  if (out.includes("&lt;") || out.includes("&gt;")) {
    out = out
      .replace(/&lt;&lt;([A-Za-z0-9_.:-]+(?:\s*,\s*[^&\n]+?)?)&gt;&gt;/g, "<<$1>>")
      .replace(/cols="([^"]*&(?:lt|gt);[^"]*)"/g, (_m, cols: string) => {
        const decoded = cols.replace(/&lt;/g, "<").replace(/&gt;/g, ">");
        return `cols="${decoded}"`;
      });
  }

  if (/\[(?:NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]\s+====/.test(out)) {
    out = out.replace(
      /(?<=^|\s)(\[(?:NOTE|TIP|IMPORTANT|WARNING|CAUTION)\])\s+====\s+([\s\S]*?)\s+====(?=\s|$)/g,
      "\n\n$1\n====\n$2\n====\n\n",
    );
  }

  if (/\[%[^\]]*\]\s+\|===\s+/.test(out)) {
    out = out.replace(
      /(?<=^|\s)(?:\[\[([A-Za-z0-9_.:-]+)\]\]\s+)?(?:\.([^\n\[]+?)\.\s+)?(\[%[^\]]*\])\s+\|===\s+([\s\S]*?)\s+\|===(?=\s|$)/g,
      (_m, anchor: string | undefined, title: string | undefined, attrs: string, body: string) => {
        const prefix = [
          anchor ? `[[${anchor}]]` : "",
          title ? `.${title.trim()}.` : "",
          attrs,
        ]
          .filter(Boolean)
          .join("\n");
        const normalizedRows = body.replace(/\s+\|\s+/g, "\n| ");
        return `\n\n${prefix}\n|===\n${normalizedRows}\n|===\n\n`;
      },
    );
  }

  return out;
}

function isBlockMetadataLine(trimmed: string): boolean {
  return (
    (trimmed.startsWith("[") && trimmed.endsWith("]")) ||
    (/^\.[^.\s]/.test(trimmed) && !trimmed.startsWith("...."))
  );
}

/**
 * Normalizes UDB / Debug Spec AsciiDoc description fragments prior to HTML conversion:
 * - Demotes fragment-level `^=\s+` level-0 headings to `=== ` so Asciidoctor renders them cleanly.
 * - Converts top-level `!===` tables (outside outer `|===` tables) into `|===` tables while
 *   preserving `!===` tables genuinely nested inside outer `|===` AsciiDoc cells (e.g. `ext:C`),
 *   stripping `separator="!"` from preceding `[...]` attribute lists, and protecting inline
 *   backtick spans during `!` -> `|` cell specifier conversion.
 * - Closes truncated top-level `!===` tables at EOF and strips unresolved `include::...[]` lines.
 * - Prepends `:table-caption!:` whenever tables are present so standalone description fragments do
 *   not prefix every table caption with `Table 1.`.
 */
export function normalizeUdbAdoc(raw: string): string {
  if (!raw) return "";
  const prepared = unflattenXmlCollapsedAdoc(raw.replace(/\r\n?/g, "\n"));
  const lines = prepared.split("\n");
  const out: string[] = [];

  let inPipeTable = false;
  let inBangTable = false;
  let hadBangSeparator = false;
  let verbatimFence: string | null = null;
  let hasTable = false;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const trimmed = line.trim();

    if (!inPipeTable && !inBangTable) {
      if (verbatimFence) {
        if (trimmed === verbatimFence) {
          verbatimFence = null;
        }
        out.push(line);
        continue;
      }
      if (/^(?:-{4,}|\.{4,})$/.test(trimmed)) {
        verbatimFence = trimmed;
        out.push(line);
        continue;
      }
    }

    if (!verbatimFence && /^include::[^\[]+\[[^\]]*\]$/.test(trimmed)) {
      continue;
    }

    if (!inBangTable && !inPipeTable && !verbatimFence && /^=\s+/.test(trimmed)) {
      out.push(trimmed.replace(/^=\s+/, "=== "));
      continue;
    }

    if (!inBangTable && !verbatimFence && trimmed === "|===") {
      inPipeTable = !inPipeTable;
      hasTable = true;
      out.push(line);
      continue;
    }

    if (!inPipeTable && !verbatimFence && trimmed === "!===") {
      hasTable = true;
      if (!inBangTable) {
        inBangTable = true;
        hadBangSeparator = false;
        for (let k = out.length - 1; k >= 0 && out.length - k <= 4; k--) {
          const prevTrimmed = out[k].trim();
          if (!prevTrimmed || !isBlockMetadataLine(prevTrimmed)) break;
          if (!prevTrimmed.startsWith("[[")) {
            const res = stripSeparatorBangFromAttrLine(out[k]);
            if (res.stripped) {
              hadBangSeparator = true;
              if (res.line) {
                out[k] = res.line;
              } else {
                out.splice(k, 1);
              }
              break;
            }
          }
        }
        out.push("|===");
      } else {
        inBangTable = false;
        hadBangSeparator = false;
        out.push("|===");
      }
      continue;
    }

    if (inBangTable) {
      out.push(convertBangTableRow(line, hadBangSeparator));
      continue;
    }

    out.push(line);
  }

  if (inBangTable) {
    out.push("|===");
  }

  const joined = out.join("\n").trim();
  if (!joined) return "";
  if ((hasTable || /^[|,!:;]===/m.test(joined)) && !joined.startsWith(":table-caption!:")) {
    return `:table-caption!:\n\n${joined}`;
  }
  return joined;
}
