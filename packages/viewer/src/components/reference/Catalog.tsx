import React, { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { ArrowRight, ArrowUpRight, Search } from "lucide-react";
import type { ToolsCatalogInst, ToolsTrapCause } from "../../types";
import { formatHash, referenceRoute } from "../../lib/route";
import { useI18n } from "../../lib/i18n";
import { findInstruction, primaryText, referenceHref, registerKind, withArchitecture } from "../../lib/reference";
import { resolveSearchInstantMatch } from "../../lib/referenceSearch";
import { symbolRoute } from "../../lib/referenceSymbols";
import { compareCanonicalExtOrder, decodeInstruction, detectInstInput, encodeAssembly, formatRequirementExpr } from "../../lib/tools";
import { toolsInstDetailsQueryOptions, toolsNormativeQueryOptions } from "../../utils/dataClient";
import { Spinner } from "../ui";
import {
  Breadcrumb, ExtensionLinks, MissingEntry, Prose, ReferenceDocument, Status, useReference,
} from "./Document";

type ListSection = "instructions" | "registers" | "extensions" | "profiles";

const examples = {
  instructions: ["addi a0, a1, -16", "0x30200073", "0x00812083", "beq t0, t1, 16", "0x0505"],
  registers: ["mstatus", "mcause", "satp", "misa", "scause", "dcsr", "dmcontrol"],
  extensions: ["I", "M", "A", "C", "V", "Zicsr", "Sm"],
  profiles: ["RVA23U64", "RVA23S64", "RVB23U64"],
};

function instructionLabel(i: ToolsCatalogInst) {
  return [i.name, i.assembly].filter(Boolean).join(" ");
}

const LIMIT = 80;

/** Recognize full encodings and named fields separately from text filters. */
function useDirectLookup(section: ListSection, input: string) {
  const { locale, t } = useI18n();
  const { catalog, demoMode, dataVersion, arch, route, lang } = useReference();
  const detection = detectInstInput(section === "instructions" ? input : "");
  const isCode = detection.kind === "word" || detection.kind === "assembly";
  const query = useQuery({ ...toolsInstDetailsQueryOptions(demoMode, dataVersion), enabled: isCode });
  if (section === "registers" && input.includes(".")) {
    const match = resolveSearchInstantMatch(input, catalog);
    if (match?.kind === "csr" && match.fieldName) return {
      href: formatHash(symbolRoute(route, match)),
      title: match.csr.name + "." + match.fieldName,
      detail: primaryText(match.csr.long_name, match.csr.long_name_zh, lang),
    };
  }
  if (!isCode) return null;
  if (query.isPending) return { pending: true };
  if (query.error) return { error: t.catalog.loadEncodingError(query.error.message) };
  const options = { xlen: arch.width, locale };
  const result = detection.kind === "word"
    ? decodeInstruction(detection.word, catalog, query.data, { ...options, width: detection.width })
    : encodeAssembly(input, catalog, query.data, options);
  if (!result.ok) return { error: result.error };
  const { decoded } = result;
  return {
    href: formatHash({ ...referenceRoute(route, "instructions", decoded.inst.id), q: input }),
    title: decoded.disassembly, detail: decoded.hex + " · " + primaryText(decoded.inst.long_name, decoded.inst.long_name_zh, lang),
  };
}

export function CatalogIndex({ section }: { section: ListSection }) {
  const { t } = useI18n();
  const { route, catalog, arch, lang, onUpdateRoute } = useReference();
  const [limit, setLimit] = useState(LIMIT);
  const { q = "", filter = "", ext = "" } = route;
  const query = q.trim().toLowerCase();
  const lookup = useDirectLookup(section, q.trim());
  const objects = useMemo(() => {
    switch (section) {
      case "instructions": return arch.instructions.map((i) => ({
        id: i.id, name: i.name, title: primaryText(i.long_name, i.long_name_zh, lang) ?? i.long_name, altTitle: i.long_name_zh ?? "", detail: instructionLabel(i),
        tag: (i.xlen ? "RV" + i.xlen + " · " : "") + t.catalog.bitTag(i.length),
        filters: [String(i.length)], exts: i.exts,
      }));
      case "registers": return arch.registers.map((r) => ({
        id: r.id, name: r.name, title: primaryText(r.long_name, r.long_name_zh, lang) ?? r.long_name, altTitle: r.long_name_zh ?? "", detail: r.address_hex,
        tag: registerKind(r.kind) + " · " + r.priv_mode,
        filters: [r.kind], exts: r.exts,
      }));
      case "extensions": return arch.extensions.map((e) => ({
        id: e.name, name: e.name, title: primaryText(e.long_name, e.long_name_zh, lang) ?? e.long_name, altTitle: e.long_name_zh ?? "", detail: e.version,
        tag: e.type === "privileged" ? t.catalog.privileged : t.catalog.unprivileged, state: e.state,
        filters: [e.type, e.state], exts: [],
      }));
      case "profiles": return catalog.profiles.map((p) => ({
        id: p.name, name: p.name, title: primaryText(p.long_name, p.long_name_zh, lang) ?? p.long_name, altTitle: p.long_name_zh ?? "", detail: "RV" + p.base + " · " + p.mode,
        tag: t.catalog.extCountTag(p.extensions.length), state: p.state,
        filters: [p.mode], exts: p.extensions.map((e) => e.name),
      }));
    }
  }, [arch, catalog, section, lang, t]);
  const extensionNames = useMemo(() => [...new Set(objects.flatMap((o) => o.exts))].sort(compareCanonicalExtOrder), [objects]);
  const filtered = objects.filter((o) => (!filter || o.filters.includes(filter)) && (!ext || o.exts.includes(ext))
    && (!query || [o.name, o.detail, o.title, o.altTitle, o.tag, ...o.exts].some((t) => t.toLowerCase().includes(query))));
  const openFirst = () => {
    if (lookup) {
      if (lookup.href) window.location.hash = lookup.href;
    } else {
      const preferred = section === "instructions" && findInstruction(catalog, query, arch.width);
      const hit = (preferred && filtered.find((o) => o.id === preferred.id))
        || filtered.find((o) => o.name.toLowerCase() === query) || filtered[0];
      if (hit) window.location.hash = referenceHref(route, section, hit.id);
    }
  };
  const patch = (change: Partial<typeof route>) => {
    setLimit(LIMIT);
    onUpdateRoute(change);
  };
  return (
    <div className="ref-index">
      <Breadcrumb />
      <div className="ref-doc-title">
        <h1>{t.reference.sections[section]}</h1>
        {!lookup && <span className="ref-count">{filtered.length.toLocaleString("en")}</span>}
        {section === "profiles" && (
          <a className="ref-text-link ml-auto" href={referenceHref(route, "configuration")}>{t.catalog.compareProfilesLink} <ArrowRight /></a>
        )}
      </div>
      <div className="ref-filters">
        <label className="ref-search">
          <Search />
          <input type="search" value={q} placeholder={t.catalog.placeholders[section]} spellCheck={false}
            aria-label={t.catalog.placeholders[section]} autoCapitalize="none" autoCorrect="off"
            onKeyDown={(e) => { if (e.key === "Enter" && !e.nativeEvent.isComposing && query) openFirst(); }}
            onChange={(e) => patch({ q: e.target.value || undefined })} />
        </label>
        {section !== "extensions" && (
          <select aria-label={t.catalog.filterByExtAria} value={ext} onChange={(e) => patch({ ext: e.target.value || undefined })}>
            <option value="">{t.catalog.allExtsOption}</option>
            {ext && !extensionNames.includes(ext) && <option>{ext}</option>}
            {extensionNames.map((e) => <option key={e}>{e}</option>)}
          </select>
        )}
        <select aria-label={t.catalog.filterByCategoryAria} value={filter} onChange={(e) => patch({ filter: e.target.value || undefined })}>
          <option value="">{section === "instructions" ? t.catalog.allLengthsOption : t.catalog.allCategoriesOption}</option>
          {t.catalog.filters[section].map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </select>
      </div>
      <div className="ref-examples">
        {section === "instructions"
          ? examples.instructions.map((example) => (
            <button key={example} type="button" onClick={() => patch({ q: example })}><code>{example}</code></button>
          ))
          : examples[section].filter((id) => objects.some((o) => o.id === id)).map((id) => (
            <a href={referenceHref(route, section, id)} key={id}><code>{id}</code></a>
          ))}
      </div>
      {lookup ? (
        <div className="mt-5">
          {lookup.pending && <Spinner label={t.catalog.loadingEncoding} />}
          {lookup.error && <p role="alert" className="ref-note">{lookup.error}</p>}
          {lookup.href && <a className="ref-lookup" href={lookup.href}>
            <code>{lookup.title}</code><span>{lookup.detail}</span>{t.catalog.viewDefinition}<ArrowRight />
          </a>}
        </div>
      ) : (
        <div className="ref-catalog" data-category={section}>
          {filtered.slice(0, limit).map((o) => (
            <a key={o.id} href={referenceHref(route, section, o.id)}>
              <div><code>{o.name}</code><span>{o.title}</span></div>
              <code>{o.detail}</code>
              {section === "extensions" || section === "profiles"
                ? <Status state={"state" in o && typeof o.state === "string" ? o.state : undefined} />
                : <span className="truncate">{o.exts.join(", ")}</span>}
              <span>{o.tag}</span>
            </a>
          ))}
          {!filtered.length && (
            <div className="ref-empty">
              {t.catalog.noMatchingCatalogItems} <button type="button" className="ref-text-link"
                onClick={() => patch({ q: undefined, ext: undefined, filter: undefined })}>{t.catalog.clearSearchConditions}</button>
            </div>
          )}
          {filtered.length > limit && (
            <button type="button" className="ref-button my-5" onClick={() => setLimit(limit + LIMIT)}>
              {t.catalog.loadMoreRemaining(filtered.length - limit)}
            </button>
          )}
        </div>
      )}
    </div>
  );
}

function Members({ section, ids }: { section: ListSection; ids: Array<{ id: string; name: string }> }) {
  const { route } = useReference();
  return (
    <div className="ref-members">
      {ids.map((item) => (
        <a className="ref-token" key={item.id} href={referenceHref(route, section, item.id)}>
          {item.name}{item.id.includes("@rv") && <small>{item.id.split("@")[1].toUpperCase()}</small>}
        </a>
      ))}
    </div>
  );
}

export function ExtensionPage() {
  const { locale, t } = useI18n();
  const { catalog, route, arch, lang, demoMode, dataVersion } = useReference();
  const ext = catalog.extensions.find((e) => e.name.toLowerCase() === route.entry?.toLowerCase());
  const normative = useQuery(toolsNormativeQueryOptions(demoMode, dataVersion));
  if (!ext) return <MissingEntry />;
  const instructions = catalog.instructions.filter((i) => i.exts.includes(ext.name));
  const csrs = catalog.csrs.filter((c) => c.exts.includes(ext.name));
  const params = normative.data?.params.filter((p) => p.exts.includes(ext.name)) ?? [];
  const profiles = catalog.profiles.flatMap((p) => {
    const entry = p.extensions.find((e) => e.name === ext.name);
    return entry ? [{ p, entry }] : [];
  });
  const requiredBy = catalog.extensions.filter((e) => e.implies.includes(ext.name)).map((e) => e.name);
  const hasRequirements = !!(ext.requirements || ext.implies.length || ext.conflicts.length || requiredBy.length);
  return (
    <ReferenceDocument name={ext.name} subtitle={ext.long_name} subtitleZh={ext.long_name_zh} description={ext.description} descriptionHtml={ext.description_html} descriptionZh={ext.description_zh} descriptionZhHtml={ext.description_zh_html}
      anchor={ext.manual_anchor} outsideScope={!arch.includesExt(ext.name)}
      meta={<>
        <span>{ext.type === "privileged" ? t.catalog.privileged : t.catalog.unprivileged}</span>
        {ext.version && <code>{ext.version}</code>} <Status state={ext.state} />
        {arch.active && arch.includesExt(ext.name) && <span>{t.catalog.currentlySelected}</span>}
      </>}
      sections={[
        !!instructions.length && { id: "instructions", title: t.catalog.relatedInsts(instructions.length),
          content: <Members section="instructions" ids={instructions} /> },
        !!csrs.length && { id: "registers", title: t.catalog.relatedRegs(csrs.length),
          content: <Members section="registers" ids={csrs} /> },
        hasRequirements && { id: "requirements", title: t.catalog.extRelations, content: (
          <dl className="ref-definitions">
            {ext.requirements && <><dt>{t.catalog.constraintLabel}</dt><dd><code>{formatRequirementExpr(ext.requirements, lang, locale)}</code></dd></>}
            {!!ext.implies.length && <><dt>{t.catalog.impliesLabel}</dt><dd><ExtensionLinks names={ext.implies} /></dd></>}
            {!!ext.conflicts.length && <><dt>{t.catalog.conflictsLabel}</dt><dd><ExtensionLinks names={ext.conflicts} /></dd></>}
            {!!requiredBy.length && <><dt>{t.catalog.requiredByLabel}</dt><dd><ExtensionLinks names={requiredBy} /></dd></>}
          </dl>
        ) },
        !!profiles.length && { id: "profiles", title: t.catalog.relatedProfiles, content: (
          <div className="ref-members">{profiles.map(({ p, entry }) => (
            <a key={p.name} className="ref-token" href={referenceHref(route, "profiles", p.name)}>
              {p.name} <small>{t.catalog.presence[entry.presence]}</small>
            </a>
          ))}</div>
        ) },
        !!params.length && { id: "parameters", title: t.catalog.implParams(params.length), content: (
          <div className="ref-members">{params.map((p) => (
            <a key={p.name} className="ref-token" href={referenceHref(route, "parameters", p.name)}>{p.name}</a>
          ))}</div>
        ) },
        !!ext.versions.length && { id: "versions", title: t.catalog.specVersions, content: (
          <div className="ref-rows">
            {[...ext.versions].sort((a, b) => b.version.localeCompare(a.version, "en", { numeric: true })).map((v) => (
              <div key={v.version}><code>{v.version}</code><Status state={v.state} /><span>{v.ratification_date ?? "—"}</span></div>
            ))}
          </div>
        ) },
      ]}
    />
  );
}

export function ProfilePage() {
  const { t } = useI18n();
  const { catalog, route, arch } = useReference();
  const profile = catalog.profiles.find((p) => p.name.toLowerCase() === route.entry?.toLowerCase());
  if (!profile) return <MissingEntry />;
  const unlisted = profile.extensions.filter((e) => e.presence === "mandatory" && !arch.includesExt(e.name));
  const selected = arch.profile === profile;
  const selectHref = formatHash(referenceRoute(withArchitecture(route, { target: profile.name }), "instructions"));
  const comparisonNames = [profile.name, ...catalog.profiles.filter((p) => p !== profile && p.mode === profile.mode && p.base === profile.base)
    .slice(0, 3).map((p) => p.name)];
  return (
    <ReferenceDocument name={profile.name} subtitle={profile.long_name} subtitleZh={profile.long_name_zh} anchor={profile.manual_anchor}
      meta={<><code>RV{profile.base} · {profile.mode}</code><Status state={profile.state} /><span>{profile.ratification_date}</span></>}
      sections={Object.entries(t.catalog.presence).map(([id, label]) => {
        const rows = profile.extensions.filter((e) => e.presence === id)
          .sort((a, b) => compareCanonicalExtOrder(a.name, b.name));
        return !!rows.length && { id, title: t.catalog.profileSectionTitle(id, label, rows.length), content: (
          <div className="ref-profile-items">
            {rows.map((row) => (
              <div key={row.name}>
                <div className="ref-meta">
                  <ExtensionLinks names={[row.name]} />
                  <code>{row.version}</code>
                  {arch.active && <small>{arch.includesExt(row.name) ? t.catalog.selectedMark : t.catalog.notSelectedMark}</small>}
                </div>
                {(row.note || row.note_zh) && (
                  <Prose text={row.note} html={row.note_html} textZh={row.note_zh} htmlZh={row.note_zh_html} scope={row.name} />
                )}
              </div>
            ))}
          </div>
        ) };
      })}>
      <div className="ref-links">
        <a className="ref-text-link" href={selectHref}>{t.catalog.browseMandatoryInsts} <ArrowRight /></a>
        <a className="ref-text-link" href={formatHash({ ...referenceRoute(route, "configuration"), profile: comparisonNames.join(","), at: "matrix" })}>
          {t.catalog.compareProfileAction} <ArrowRight />
        </a>
      </div>
      {arch.active && !selected && (
        <div className="ref-note">
          {arch.width !== profile.base && t.catalog.widthMismatchNote}
          {t.catalog.missingMandatoryNote(unlisted.length)}
          {!!unlisted.length && <div className="ref-members mt-2"><ExtensionLinks names={unlisted.map((e) => e.name)} /></div>}
        </div>
      )}
    </ReferenceDocument>
  );
}

export function ParameterPage() {
  const { locale, t } = useI18n();
  const { route, lang, demoMode, dataVersion } = useReference();
  const query = useQuery(toolsNormativeQueryOptions(demoMode, dataVersion));
  if (query.isPending) return <Spinner label={t.catalog.loadingParam} />;
  if (query.error) return <p role="alert">{t.catalog.loadParamError(query.error.message)}</p>;
  const param = query.data.params.find((p) => p.name === route.entry);
  if (!param) return <MissingEntry />;
  return (
    <ReferenceDocument name={param.name} subtitle={param.long_name} subtitleZh={param.long_name_zh} description={param.description} descriptionHtml={param.description_html} descriptionZh={param.description_zh} descriptionZhHtml={param.description_zh_html} anchor={param.manual_anchor}
      meta={<ExtensionLinks names={param.exts} />} sections={[
        { id: "constraints", title: t.catalog.paramConstraintsTitle, content: (
          <dl className="ref-definitions">
            <dt>{t.catalog.paramTypeLabel}</dt><dd>{param.schema_type === "unknown" ? t.catalog.paramUnspecified : param.schema_type}</dd>
            {param.schema_summary && param.schema_summary !== param.schema_type && <><dt>{t.catalog.paramRangeLabel}</dt><dd><code>{param.schema_summary}</code></dd></>}
            {param.defined_by && <><dt>{t.catalog.paramDefinedByLabel}</dt><dd><code>{formatRequirementExpr(param.defined_by, lang, locale)}</code></dd></>}
          </dl>
        ) },
      ]} />
  );
}

export function TrapIndex() {
  const { t } = useI18n();
  const { route, catalog, arch, lang } = useReference();
  const target = catalog.csrs.find((r) => r.name === "mcause");
  const link = (cause: ToolsTrapCause) => formatHash({
    ...referenceRoute(route, "registers", target?.id),
    val: "0x" + ((cause.interrupt ? 1n << BigInt(arch.width - 1) : 0n) | BigInt(cause.code)).toString(16),
  });
  return (
    <div className="ref-index">
      <Breadcrumb /><h1>{t.catalog.trapsHeading}</h1>
      {target && (
        <p className="ref-subtitle">
          {t.catalog.trapsSubtitlePrefix(arch.width)}<code>mcause</code>{t.catalog.trapsSubtitleSuffix}
        </p>
      )}
      {[false, true].map((interrupt) => (
        <section key={String(interrupt)} className="ref-section">
          <h2>{interrupt ? t.catalog.asyncInterruptsHeading : t.catalog.syncExceptionsHeading} <code className="ml-2 text-xs font-normal text-[var(--fg-muted)]">Interrupt = {Number(interrupt)}</code></h2>
          <div className="ref-rows">
            {catalog.trap_causes.filter((c) => c.interrupt === interrupt).map((c) => {
              const primary = lang === "en" ? (c.label_en || c.name) : (c.label_zh || c.label_en || c.name);
              const secondary = lang === "en" ? (c.label_zh !== c.label_en ? c.label_zh : "") : (c.label_en !== primary ? c.label_en : "");
              return (
                <div key={c.name} className="ref-cause">
                  <code>{c.code}</code>
                  {target ? <a className="ref-text-link" href={link(c)}>{primary} <ArrowUpRight /></a> : <span>{primary}</span>}
                  <span>{secondary}</span>
                </div>
              );
            })}
          </div>
        </section>
      ))}
    </div>
  );
}
