import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { initSync, parse, type Name } from "@retorquere/bibtex-parser";

export interface BibEntry {
  key: string;
  type: string;
  title?: string;
  author?: string;
  year?: string;
  venue?: string;
  url?: string;
  doi?: string;
}

let wasmInitialized = false;

function ensureWasmInit(): void {
  if (wasmInitialized) return;
  const wasmPath = fileURLToPath(
    import.meta.resolve("@retorquere/bibtex-parser/bibtex_parser_bg.wasm"),
  );
  initSync({ module: readFileSync(wasmPath) });
  wasmInitialized = true;
}

function cleanFieldText(raw: unknown): string | undefined {
  if (typeof raw === "string") {
    const cleaned = raw.normalize("NFC").replace(/\s+/g, " ").trim();
    return cleaned || undefined;
  }
  if (Array.isArray(raw)) {
    const joined = raw
      .map((item) => (typeof item === "string" ? item.trim() : ""))
      .filter(Boolean)
      .join(", ")
      .normalize("NFC")
      .replace(/\s+/g, " ")
      .trim();
    return joined || undefined;
  }
  return undefined;
}

function formatCreators(creators: readonly Name[] | undefined): string | undefined {
  if (!creators || creators.length === 0) return undefined;
  const names = creators
    .map((creator) => {
      if (creator.name) return creator.name.normalize("NFC").trim();
      return [creator.firstName, creator.prefix, creator.lastName, creator.suffix]
        .filter(Boolean)
        .join(" ")
        .normalize("NFC")
        .replace(/\s+/g, " ")
        .trim();
    })
    .filter(Boolean);
  return names.length > 0 ? names.join(" and ") : undefined;
}

/** Parse BibTeX `.bib` content into a key-indexed map of entries. */
export function parseBibtex(content: string): Map<string, BibEntry> {
  const entries = new Map<string, BibEntry>();
  if (!content.trim()) return entries;

  ensureWasmInit();
  let library;
  try {
    library = parse(content, { english: [] });
  } catch {
    return entries;
  }

  for (const item of library.entries) {
    const key = item.key.trim();
    if (!key) continue;
    const fields = item.fields as Record<string, unknown>;
    const authors =
      formatCreators(item.fields.author) ?? formatCreators(item.fields.editor);
    const venue =
      cleanFieldText(fields.booktitle) ??
      cleanFieldText(fields.journal) ??
      cleanFieldText(fields.journaltitle) ??
      cleanFieldText(fields.institution) ??
      cleanFieldText(fields.publisher) ??
      cleanFieldText(fields.organization) ??
      cleanFieldText(fields.howpublished);
    const year =
      cleanFieldText(fields.year) ??
      cleanFieldText(fields.date)?.match(/\b\d{4}\b/)?.[0];

    entries.set(key, {
      key,
      type: item.type.toLowerCase(),
      title: cleanFieldText(fields.title),
      author: authors,
      year,
      venue,
      url: cleanFieldText(fields.url),
      doi: cleanFieldText(fields.doi),
    });
  }
  return entries;
}

export function formatBibEntry(entry: BibEntry): string {
  const parts: string[] = [];
  if (entry.author) parts.push(entry.author);
  if (entry.title) parts.push(`"${entry.title}"`);
  if (entry.venue) parts.push(entry.venue);
  if (entry.year) parts.push(entry.year);
  if (entry.doi) parts.push(`doi:${entry.doi}`);
  else if (entry.url) parts.push(entry.url);
  return parts.join(", ") || entry.key;
}
