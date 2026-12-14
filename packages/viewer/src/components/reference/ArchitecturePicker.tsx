import React from "react";
import { Check, ChevronDown, Cpu, SlidersHorizontal } from "lucide-react";
import type { ToolsCatalog } from "../../types";
import { useI18n } from "../../lib/i18n";
import { referenceHref, withArchitecture } from "../../lib/reference";
import type { Route } from "../../lib/route";
import { Popover, cx } from "../ui";

interface Props {
  route: Route;
  catalog?: ToolsCatalog;
  onNavigate: (route: Route) => void;
}

export function ArchitecturePicker({ route, catalog, onNavigate }: Props) {
  const { t } = useI18n();
  const { xlen, march, target } = route;
  const current = march || target || (xlen ? "RV" + xlen : t.reference.archPickerAll);
  return (
    <Popover
      align="right" ariaLabel={t.reference.archPickerAria} mobileTitle={t.reference.archPickerAria}
      className="flex min-w-0 shrink"
      panelClassName="w-full sm:w-72"
      trigger={() => (
        <button type="button" aria-label={t.reference.archPickerCurrentAria(current)} title={current}
          className="inline-flex h-9 min-w-0 max-w-32 cursor-pointer items-center gap-1.5 rounded-lg border border-[var(--line)] px-2 text-[13px] hover:bg-[var(--bg-subtle)] sm:h-8 sm:max-w-52 sm:px-2.5">
          <Cpu className="hidden h-3.5 w-3.5 shrink-0 text-[var(--fg-muted)] sm:block" />
          <span className={cx("truncate", (march || target || xlen) && "font-mono text-[var(--accent-fg)]")}>{current}</span>
          <ChevronDown className="h-3.5 w-3.5 shrink-0 text-[var(--fg-muted)]" />
        </button>
      )}
    >
      {(close) => {
        const select = (selection: Pick<Route, "march" | "target" | "xlen">) => {
          onNavigate(withArchitecture(route, selection));
          close();
        };
        const options = [
          { label: t.reference.archPickerAll, value: {} },
          { label: "RV32", value: { xlen: "32" } },
          { label: "RV64", value: { xlen: "64" } },
          { label: "rv32imac", value: { march: "rv32imac" } },
          { label: "rv64gc", value: { march: "rv64gc" } },
          { label: "rv64gcv", value: { march: "rv64gcv" } },
        ] as const;
        return (
          <div className="p-2 text-sm">
            <p className="px-2.5 pt-1 pb-2 text-xs text-[var(--fg-muted)]">{t.reference.archPickerHint}</p>
            {options.map(({ label, value }) => (
              <button type="button" key={label}
                className={cx("flex w-full cursor-pointer items-center justify-between rounded-md px-2.5 py-2 hover:bg-[var(--bg-subtle)]", current === label && "text-[var(--accent-fg)]")}
                onClick={() => select(value)}>
                {label}{current === label && <Check className="size-4" />}
              </button>
            ))}
            {!!catalog?.profiles.length && (
              <label className="my-1 flex items-center justify-between gap-3 border-t border-[var(--line)] px-2.5 pt-3 pb-1 text-xs">
                {t.reference.archPickerProfileLabel}
                <select aria-label={t.reference.archPickerProfileAria} value={target ?? ""}
                  onChange={(e) => select({ target: e.target.value || undefined })}
                  className="rounded-md border border-[var(--line)] bg-[var(--bg)] p-1.5 font-mono">
                  <option value="">{t.reference.archPickerUnselected}</option>
                  {catalog.profiles.map((p) => <option key={p.name} value={p.name}>{p.name}</option>)}
                </select>
              </label>
            )}
            <a href={referenceHref(route, "configuration")} onClick={close}
              className="mt-1 flex items-center gap-2 rounded-md px-2.5 py-2 text-[var(--accent-fg)] hover:bg-[var(--accent-soft)]">
              <SlidersHorizontal className="size-4" /> {t.reference.archPickerCustomLink}
            </a>
          </div>
        );
      }}
    </Popover>
  );
}
