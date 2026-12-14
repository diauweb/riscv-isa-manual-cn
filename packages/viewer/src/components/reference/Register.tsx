import React, { useEffect, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { ArrowRight, RotateCcw } from "lucide-react";
import type { ToolsCatalogCsr, ToolsCsrDetail } from "../../types";
import { useI18n } from "../../lib/i18n";
import { findRegister, primaryText, referenceHref, registerKind } from "../../lib/reference";
import { absoluteUrl, formatHash } from "../../lib/route";
import {
  decodeTrapCause, extractCsrFields, formatHexBigInt, generateCsrSnippets, parseHexBigInt,
  resolveCsrWidth, setCsrFieldValue, toggleCsrBit, type ExtractedCsrField,
} from "../../lib/tools";
import { toolsCsrsQueryOptions } from "../../utils/dataClient";
import { BitRuler } from "../tools/BitRuler";
import { ShikiCode } from "../ShikiCode";
import { Segmented, Spinner } from "../ui";
import { CopyButton, ExtensionLinks, MissingEntry, Prose, ReferenceDocument, useReference } from "./Document";

function FieldControl({ field: f, set }: { field: ExtractedCsrField; set: (next: bigint) => void }) {
  const { locale, t } = useI18n();
  const [draft, setDraft] = useState<string | null>(null);
  const label = t.register.editFieldAria(f.field.name);
  if (f.bitWidth === 1) {
    return <button type="button" aria-label={label} aria-pressed={f.value === 1n}
      className="ref-switch" onClick={() => set(f.value === 0n ? 1n : 0n)}>
      {f.value === 0n ? "0" : "1"}<i />
    </button>;
  }
  if (f.field.values?.length) {
    return (
      <select aria-label={label} value={f.value.toString()} onChange={(e) => set(BigInt(e.target.value))}>
        {!f.matchedEnum && <option value={f.value.toString()}>{t.register.customEnumOption(f.hexValue)}</option>}
        {f.field.values.map((opt) => {
          const parsed = parseHexBigInt(opt.value, 64, locale);
          return parsed.ok && <option key={opt.value} value={parsed.value.toString()}>
            {opt.value}{opt.name && " · " + opt.name}
          </option>;
        })}
      </select>
    );
  }
  const parsed = draft === null ? null : parseHexBigInt(draft, 64, locale);
  return (
    <div>
      <input aria-label={label} spellCheck={false} value={draft ?? f.hexValue}
        aria-invalid={!!parsed && (!parsed.ok || parsed.value > f.maxValue)}
        onBlur={() => setDraft(null)}
        onKeyDown={(e) => { if (e.key === "Enter") e.currentTarget.blur(); }}
        onChange={(e) => {
          setDraft(e.target.value);
          const result = parseHexBigInt(e.target.value, 64, locale);
          if (result.ok && result.value <= f.maxValue) set(result.value);
        }} />
      {parsed && (!parsed.ok || parsed.value > f.maxValue) && <small role="alert">0 … 0x{f.maxValue.toString(16)}</small>}
    </div>
  );
}

function RegisterDocument({ reg, detail }: { reg: ToolsCatalogCsr; detail: ToolsCsrDetail }) {
  const { locale, t } = useI18n();
  const { catalog, arch, route, lang, onUpdateRoute } = useReference();
  const [hover, setHover] = useState<string | null>(null);
  const [tab, setTab] = useState<"c" | "asm">("c");
  const [input, setInput] = useState(route.val ?? "0x0");
  const lastValue = useRef(route.val);
  useEffect(() => {
    if (lastValue.current !== route.val) {
      lastValue.current = route.val;
      setInput(route.val ?? "0x0");
    }
  }, [route.val]);
  const width = resolveCsrWidth(reg, arch.width);
  const parsed = parseHexBigInt(input, width, locale);
  const lastValid = parseHexBigInt(route.val ?? "0x0", width, locale);
  const current = parsed.ok ? parsed.value : lastValid.ok ? lastValid.value : 0n;
  const state = extractCsrFields(current, arch.width, detail, reg, locale);
  // Debug register layouts can contain multiple reserved ranges all named "0".
  const namedFields = state.fields.filter((f) => !f.field.reserved);
  const snippets = generateCsrSnippets(reg, detail, current, arch.width, 0n, locale);
  const snippet = tab === "c" ? snippets.cMacros : snippets.asmSnippet;
  const trap = ["mcause", "scause", "vscause"].includes(reg.name)
    ? decodeTrapCause(current, width, catalog.trap_causes, locale) : null;
  const wanted = route.at?.startsWith("field-") ? route.at.slice(6).toLowerCase() : undefined;
  const selected = namedFields.find((f) => f.field.name.toLowerCase() === wanted)?.field.name;
  const setValue = (next: bigint, draft?: string) => {
    const hex = formatHexBigInt(next, width);
    lastValue.current = next === 0n ? undefined : hex;
    setInput(draft ?? hex);
    onUpdateRoute({ val: lastValue.current });
  };
  const fieldLink = (name: string) => ({ ...route, at: "field-" + name.toLowerCase() });

  const trapPrimaryTitle = trap
    ? lang === "en"
      ? trap.titleEn
      : trap.titleZh
    : "";
  const trapSecondaryTitle = trap
    ? lang === "en"
      ? (trap.titleZh !== trap.titleEn ? trap.titleZh : null)
      : trap.titleEn
    : null;

  return (
    <ReferenceDocument name={reg.name} subtitle={reg.long_name} subtitleZh={reg.long_name_zh} description={detail.description} descriptionHtml={detail.description_html} descriptionZh={detail.description_zh} descriptionZhHtml={detail.description_zh_html}
      anchor={reg.manual_anchor} outsideScope={!arch.includesReg(reg)}
      meta={<>
        <code>{reg.address_hex}</code><span>{reg.priv_mode} · {registerKind(reg.kind)}</span>
        <code>{typeof reg.length === "string" && reg.length + " · "}{t.instruction.bitWidthTag(width)}</code>
        <ExtensionLinks names={reg.exts} />
      </>}
      sections={[
        { id: "layout", title: t.register.layoutSection, content: (
          <div className="ref-encoding">
            <div className="ref-reg-input">
              <label>
                {t.register.registerValueLabel}
                <input value={input} spellCheck={false} autoCapitalize="none" aria-invalid={!parsed.ok}
                  onChange={(e) => {
                    const raw = e.target.value;
                    const result = parseHexBigInt(raw, width, locale);
                    if (result.ok) setValue(result.value, raw);
                    else setInput(raw);
                  }} />
              </label>
              <CopyButton text={state.hexPadded} label={t.register.copyValueLabel} />
              <button type="button" className="ref-action" onClick={() => setValue(0n)}><RotateCcw />{t.register.clearToZero}</button>
            </div>
            {!parsed.ok && <p role="alert" className="ref-note">{parsed.error}</p>}
            {parsed.ok && parsed.clamped && <p className="ref-note">{t.register.clampedNote(width)}</p>}
            {trap && (
              <div className="ref-trap">
                <p>
                  {trap.category} · {trap.code.toString()} · {trapPrimaryTitle}
                  {trapSecondaryTitle && <><br /><span>{trapSecondaryTitle}</span></>}
                </p>
                <select aria-label={t.register.selectTrapAria} value="" onChange={(e) => {
                  if (e.target.value) setValue(BigInt(e.target.value));
                }}>
                  <option value="">{t.register.selectTrapPlaceholder}</option>
                  {[false, true].map((interrupt) => (
                    <optgroup key={String(interrupt)} label={interrupt ? t.register.asyncInterruptGroup : t.register.syncExceptionGroup}>
                      {catalog.trap_causes.filter((c) => c.interrupt === interrupt).map((c) => (
                        <option key={c.code} value={((interrupt ? 1n << BigInt(width - 1) : 0n) | BigInt(c.code)).toString()}>
                          [{c.code}] {lang === "en" ? (c.label_en || c.label_zh) : (c.label_zh || c.label_en)}
                        </option>
                      ))}
                    </optgroup>
                  ))}
                </select>
              </div>
            )}
            <BitRuler width={width} segments={state.segments} value={current}
              selectedId={selected} hoveredId={hover} onHoverChange={setHover}
              onSelectSegment={(s) => onUpdateRoute({ at: fieldLink(s.groupId ?? s.id).at }, false)}
              onToggleBit={(bit) => setValue(toggleCsrBit(current, bit, width))} />
            <div className="ref-sample-bottom">
              <span>{hover || t.register.layoutHint}</span>
              <code>{state.hexPadded}</code>
            </div>
          </div>
        ) },
        { id: "fields", title: t.register.fieldsSection(namedFields.length), content: (
          <>
            <p className="ref-caption">{t.register.fieldsCaption}</p>
            {!namedFields.length && <p>{t.register.noNamedFields}</p>}
            {namedFields.map((f) => {
              const field = f.field;
              const link = fieldLink(field.name);
              const fieldTitle = primaryText(field.long_name, field.long_name_zh, lang);
              const matchedEnumDesc = f.matchedEnum ? primaryText(f.matchedEnum.description, f.matchedEnum.description_zh, lang) : undefined;
              return (
                <div key={field.name + f.location} id={link.at} className="ref-field"
                  data-selected={selected === field.name}
                  onMouseEnter={() => setHover(field.name)} onMouseLeave={() => setHover(null)}>
                  <div>
                    <div className="ref-meta">
                      <a href={formatHash(link)}><strong>{field.name}</strong></a>
                      <code>[{f.location}]</code><span>{f.accessLabel}</span>
                      {field.reset_value !== undefined && <code>reset={field.reset_value}</code>}
                      <CopyButton text={absoluteUrl(link)} label={t.register.fieldLinkSuffix(field.name)} />
                    </div>
                    {fieldTitle && <p className="ref-field-title">{fieldTitle}</p>}
                    {(field.description || field.description_zh) && (
                      <Prose text={field.description} html={field.description_html} textZh={field.description_zh} htmlZh={field.description_zh_html} scope={field.name} />
                    )}
                    {f.matchedEnum && <p className="ref-enum">{f.matchedEnum.name ?? f.matchedEnum.value} {matchedEnumDesc}</p>}
                  </div>
                  <FieldControl field={f} set={(value) => setValue(setCsrFieldValue(current, f, value, width))} />
                </div>
              );
            })}
          </>
        ) },
        { id: "snippets", title: t.register.snippetsSection, content: (
          <div className="ref-code-block">
            <div>
              <Segmented ariaLabel={t.register.snippetLangAria} value={tab} onChange={setTab} className="whitespace-nowrap"
                options={[{ value: "c", label: t.register.snippetC }, { value: "asm", label: t.register.snippetAsm }]} />
              <CopyButton text={snippet} label={t.register.copySnippet} />
            </div>
            <pre><ShikiCode language={tab === "c" ? "c" : "riscv"}>{snippet}</ShikiCode></pre>
          </div>
        ) },
      ]}>
      {wanted && !selected && <p className="ref-note">{t.register.fieldNotFound(route.at?.slice(6) ?? "")}</p>}
      <div className="ref-links">
        <a className="ref-text-link" href={referenceHref(route, "registers")}>{t.register.switchRegister} <ArrowRight /></a>
        <a className="ref-text-link" href={referenceHref(route, "traps")}>{t.register.trapsLink} <ArrowRight /></a>
      </div>
    </ReferenceDocument>
  );
}

export function RegisterPage() {
  const { t } = useI18n();
  const { demoMode, dataVersion, route, catalog } = useReference();
  const reg = findRegister(catalog, route.entry!);
  const query = useQuery(toolsCsrsQueryOptions(demoMode, dataVersion));
  if (query.isPending) return <Spinner label={t.register.loadingRegister} />;
  if (query.error) return <p role="alert">{t.register.loadRegisterError(query.error.message)}</p>;
  if (!reg || !query.data.csrs[reg.id]) return <MissingEntry />;
  return <RegisterDocument reg={reg} detail={query.data.csrs[reg.id]} />;
}
