import type { AnchorTarget, ToolsCsrKind } from "@riscv-cn/schema";

export interface AnchorMatcher {
  matchInstruction(name: string, exts: string[]): AnchorTarget | undefined;
  matchCsr(name: string, kind: ToolsCsrKind, exts?: string[]): AnchorTarget | undefined;
  matchExtension(name: string): AnchorTarget | undefined;
  matchProfile(name: string): AnchorTarget | undefined;
  matchParam(name: string, exts: string[]): AnchorTarget | undefined;
}

/**
 * Builds an indexed matcher bridging UDB / Debug Spec symbols to our bilingual manual's `anchors.json`.
 */
export function createAnchorMatcher(anchors: Record<string, AnchorTarget>): AnchorMatcher {
  const lowerMap = new Map<string, AnchorTarget>();
  const normInstPrefix = new Map<string, AnchorTarget>();
  const normCsrPrefix = new Map<string, AnchorTarget>();
  const normUnderscorePrefix = new Map<string, AnchorTarget>();

  const keys = Object.keys(anchors).sort();
  for (const key of keys) {
    const target = anchors[key];
    const lower = key.toLowerCase();
    if (!lowerMap.has(lower)) {
      lowerMap.set(lower, target);
    }
    if (lower.startsWith("norm:inst:")) {
      const rest = lower.slice("norm:inst:".length);
      const sep = rest.indexOf(":");
      const instKey = sep >= 0 ? rest.slice(0, sep) : rest;
      if (instKey && !normInstPrefix.has(instKey)) {
        normInstPrefix.set(instKey, target);
      }
    } else if (lower.startsWith("norm:csr:")) {
      const rest = lower.slice("norm:csr:".length);
      const sep = rest.indexOf(":");
      const csrKey = sep >= 0 ? rest.slice(0, sep) : rest;
      if (csrKey && !normCsrPrefix.has(csrKey)) {
        normCsrPrefix.set(csrKey, target);
      }
    } else if (lower.startsWith("norm:")) {
      const rest = lower.slice("norm:".length);
      const underscoreIdx = rest.indexOf("_");
      if (underscoreIdx > 0) {
        const prefix = rest.slice(0, underscoreIdx);
        if (!normUnderscorePrefix.has(prefix)) {
          normUnderscorePrefix.set(prefix, target);
        }
      }
    }
  }

  const lookup = (...candidates: string[]): AnchorTarget | undefined => {
    for (const candidate of candidates) {
      const hit = lowerMap.get(candidate.toLowerCase());
      if (hit) return hit;
    }
    return undefined;
  };

  const matchExtension = (name: string): AnchorTarget | undefined => {
    const lower = name.toLowerCase();
    return lookup(`ext:${lower}`, lower, `chap:${lower}`, `sec:${lower}`, `_${lower}`);
  };

  const matchInstruction = (name: string, exts: string[]): AnchorTarget | undefined => {
    const lower = name.toLowerCase();
    const withUnderscore = lower.replace(/\./g, "_");
    const withHyphen = lower.replace(/\./g, "-");

    const direct =
      lookup(
        `insns-${withUnderscore}`,
        `insns-${withHyphen}`,
        `norm:inst:${lower}:operation`,
        `norm:inst:${withUnderscore}:operation`,
        `norm:${withUnderscore}_op`,
        `norm:${withHyphen}_op`,
      ) ??
      normInstPrefix.get(lower) ??
      normInstPrefix.get(withUnderscore) ??
      (withUnderscore.includes("_")
        ? undefined
        : normUnderscorePrefix.get(withUnderscore));
    if (direct) return direct;

    for (const ext of exts) {
      const extHit = matchExtension(ext);
      if (extHit) return extHit;
    }
    return undefined;
  };

  const matchCsrBase = (lower: string): AnchorTarget | undefined =>
    lookup(
      lower,
      `csr-${lower}`,
      `${lower}-csr`,
      `sec:${lower}`,
      `${lower}reg`,
      `${lower}-reg`,
      `_${lower}`,
    ) ??
    normCsrPrefix.get(lower) ??
    normUnderscorePrefix.get(lower);

  const matchCsr = (
    name: string,
    kind: ToolsCsrKind,
    exts: string[] = [],
  ): AnchorTarget | undefined => {
    const lower = name.toLowerCase();
    if (kind === "debug_dm") {
      const exact = lookup(`dm-${lower}`, lower);
      if (exact) return exact;
      const stripped = lower.replace(/\d+$/, "");
      if (stripped && stripped !== lower) {
        const indexed = lookup(`dm-${stripped}0`, `dm-${stripped}`, stripped);
        if (indexed) return indexed;
      }
      return lookup("chap:debug", "_debug_module");
    }

    const exact = matchCsrBase(lower);
    if (exact) return exact;

    const stripped = lower.replace(/\d+$/, "");
    if (stripped && stripped !== lower) {
      const strippedHit = matchCsrBase(stripped);
      if (strippedHit) return strippedHit;
    }

    if (kind === "debug_core") {
      return lookup("chap:debug", "_debug_module");
    }

    for (const ext of exts) {
      const extHit = matchExtension(ext);
      if (extHit) return extHit;
    }
    return undefined;
  };

  const matchProfile = (name: string): AnchorTarget | undefined => {
    const lower = name.toLowerCase();
    return lookup(`_${lower}_profile`, `${lower}_profile`, lower);
  };

  const matchParam = (name: string, exts: string[]): AnchorTarget | undefined => {
    const lower = name.toLowerCase();
    const direct = lookup(`norm:param:${lower}`, `param:${lower}`);
    if (direct) return direct;
    for (const ext of exts) {
      const extHit = matchExtension(ext);
      if (extHit) return extHit;
    }
    return undefined;
  };

  return {
    matchInstruction,
    matchCsr,
    matchExtension,
    matchProfile,
    matchParam,
  };
}
