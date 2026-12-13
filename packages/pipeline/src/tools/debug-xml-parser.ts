import { parse as parseHtml } from "node-html-parser";
import type {
  ToolsCatalogCsr,
  ToolsCsrDetail,
  ToolsCsrField,
  ToolsCsrFieldValue,
  ToolsCsrKind,
  ToolsCsrLength,
  ToolsCsrPrivMode,
} from "@riscv-cn/schema";
import { maxBitInLocation } from "./udb-parser.ts";

function cleanXmlText(raw: string): string {
  return raw.replace(/\s+/g, " ").trim();
}

function normalizeDebugAccess(raw: string | undefined): string {
  const s = (raw ?? "").trim();
  if (!s) return "RO";
  const upper = s.toUpperCase();
  if (upper === "R") return "RO";
  if (upper === "R/W") return "RW";
  return s;
}

function parseAddress(raw: string | undefined): number | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (/^0x[0-9a-f]+$/i.test(trimmed)) {
    return Number.parseInt(trimmed.slice(2), 16);
  }
  if (/^\d+$/.test(trimmed)) {
    return Number.parseInt(trimmed, 10);
  }
  return null;
}

function parseDebugBits(raw: string | undefined): {
  location_rv32?: string;
  location_rv64?: string;
  isDxlen: boolean;
} {
  const s = (raw ?? "").trim();
  if (!s) return { isDxlen: false };
  if (/DXLEN/i.test(s)) {
    const loc32 = s.replace(/DXLEN\s*-\s*1/gi, "31").replace(/DXLEN/gi, "32").replace(/:/g, "-");
    const loc64 = s.replace(/DXLEN\s*-\s*1/gi, "63").replace(/DXLEN/gi, "64").replace(/:/g, "-");
    return { location_rv32: loc32, location_rv64: loc64, isDxlen: true };
  }
  const normalized = s.replace(/:/g, "-");
  const maxBit = maxBitInLocation(normalized);
  if (maxBit >= 32) {
    return { location_rv64: normalized, isDxlen: false };
  }
  return { location_rv32: normalized, location_rv64: normalized, isDxlen: false };
}

export interface ParsedDebugRegisters {
  csrs: ToolsCatalogCsr[];
  csrDetails: Record<string, ToolsCsrDetail>;
}

/**
 * Parses `riscv/riscv-debug-spec` `core_registers.xml` or `dm_registers.xml` via `node-html-parser`.
 */
export function parseDebugRegistersXml(
  xml: string,
  kind: Extract<ToolsCsrKind, "debug_core" | "debug_dm">,
): ParsedDebugRegisters {
  const root = parseHtml(xml, { lowerCaseTagName: true, comment: false });
  const csrs: ToolsCatalogCsr[] = [];
  const csrDetails: Record<string, ToolsCsrDetail> = {};

  const privMode: ToolsCsrPrivMode = kind === "debug_core" ? "D" : "DM";
  const hexPad = kind === "debug_core" ? 3 : 2;

  for (const regEl of root.querySelectorAll("register")) {
    const shortName = (regEl.getAttribute("short") ?? "").trim();
    const longName = (regEl.getAttribute("name") ?? shortName).trim();
    const address = parseAddress(regEl.getAttribute("address"));
    if (!shortName || address === null) continue;

    // Extract register-level text excluding <field> children
    const descParts: string[] = [];
    for (const child of regEl.childNodes) {
      if (child.nodeType === 3) {
        const text = cleanXmlText(child.rawText);
        if (text) descParts.push(text);
      } else if (
        child.nodeType === 1 &&
        "tagName" in child &&
        String((child as { tagName?: string }).tagName ?? "").toLowerCase() !== "field"
      ) {
        const text = cleanXmlText(child.textContent);
        if (text) descParts.push(text);
      }
    }
    const regDesc = descParts.join(" ").trim();

    let usesDxlen = false;
    let maxBitSeen = 0;
    const fields: ToolsCsrField[] = [];

    for (const fieldEl of regEl.querySelectorAll("field")) {
      const fieldName = (fieldEl.getAttribute("name") ?? "").trim();
      if (!fieldName) continue;
      const { location_rv32, location_rv64, isDxlen } = parseDebugBits(fieldEl.getAttribute("bits"));
      if (!location_rv32 && !location_rv64) continue;
      if (isDxlen) usesDxlen = true;
      maxBitSeen = Math.max(
        maxBitSeen,
        maxBitInLocation(location_rv64 ?? location_rv32 ?? "0"),
      );

      const access = normalizeDebugAccess(fieldEl.getAttribute("access"));
      const reset = (fieldEl.getAttribute("reset") ?? "").trim() || undefined;
      const reserved = fieldName === "0";

      const values: ToolsCsrFieldValue[] = [];
      for (const valEl of fieldEl.querySelectorAll("value")) {
        const v = (valEl.getAttribute("v") ?? "").trim();
        if (!v) continue;
        const vName = (valEl.getAttribute("name") ?? "").trim() || undefined;
        const vDesc = cleanXmlText(valEl.textContent) || undefined;
        values.push({
          value: v,
          ...(vName ? { name: vName } : {}),
          ...(vDesc ? { description: vDesc } : {}),
        });
      }

      const fieldDescParts: string[] = [];
      for (const child of fieldEl.childNodes) {
        if (child.nodeType === 3) {
          const text = cleanXmlText(child.rawText);
          if (text) fieldDescParts.push(text);
        } else if (
          child.nodeType === 1 &&
          "tagName" in child &&
          String((child as { tagName?: string }).tagName ?? "").toLowerCase() !== "value"
        ) {
          const text = cleanXmlText(child.textContent);
          if (text) fieldDescParts.push(text);
        }
      }
      const fieldDesc = fieldDescParts.join(" ").trim() || undefined;

      fields.push({
        name: fieldName,
        ...(location_rv32 ? { location_rv32 } : {}),
        ...(location_rv64 ? { location_rv64 } : {}),
        type: access,
        ...(reset ? { reset_value: reset } : {}),
        ...(fieldDesc ? { description: fieldDesc } : {}),
        ...(values.length > 0 ? { values } : {}),
        ...(reserved ? { reserved: true } : {}),
      });
    }

    fields.sort((a, b) => {
      const aMax = maxBitInLocation(a.location_rv64 ?? a.location_rv32 ?? "0");
      const bMax = maxBitInLocation(b.location_rv64 ?? b.location_rv32 ?? "0");
      return bMax - aMax || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
    });

    const length: ToolsCsrLength = usesDxlen ? "DXLEN" : maxBitSeen >= 32 ? 64 : 32;
    const writable =
      fields.length === 0
        ? true
        : fields.some((f) => !f.reserved && f.type.toUpperCase() !== "RO");

    csrs.push({
      id: shortName,
      name: shortName,
      long_name: longName,
      address,
      address_hex: `0x${address.toString(16).padStart(hexPad, "0")}`,
      kind,
      priv_mode: privMode,
      length,
      writable,
      exts: ["Sdext"],
      field_count: fields.length,
    });
    csrDetails[shortName] = {
      id: shortName,
      name: shortName,
      description: regDesc || longName,
      fields,
    };
  }

  csrs.sort((a, b) => a.address - b.address || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  return { csrs, csrDetails };
}
