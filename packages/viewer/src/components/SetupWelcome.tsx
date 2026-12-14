import React from "react";
import { Languages, Play } from "lucide-react";
import { useI18n } from "../lib/i18n";
import { RiscvLogo } from "./ui";
import { ShikiCode } from "./ShikiCode";

interface SetupWelcomeProps {
  onLoadDemo: () => void;
  errorMessage?: string | null;
  onToggleLocale?: () => void;
}

export const SetupWelcome: React.FC<SetupWelcomeProps> = ({
  onLoadDemo,
  errorMessage,
  onToggleLocale,
}) => {
  const { locale, t } = useI18n();
  return (
    <div className="flex min-h-dvh items-center justify-center px-4 py-10">
      <div className="w-full max-w-xl space-y-5">
        <div className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <RiscvLogo className="h-9 w-9" />
            <h1 className="text-lg font-semibold tracking-tight sm:text-xl">{t.common.siteTitle}</h1>
          </div>
          {onToggleLocale && (
            <button
              type="button"
              onClick={onToggleLocale}
              className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-[var(--line)] px-2.5 py-1.5 text-xs text-[var(--fg-muted)] transition-colors hover:border-[var(--line-strong)] hover:bg-[var(--bg-subtle)] hover:text-[var(--fg)]"
            >
              <Languages className="h-3.5 w-3.5" />
              <span>{locale === "zh" ? "English" : "中文"}</span>
            </button>
          )}
        </div>

        <div className="rounded-xl bg-[var(--mod-bg)] px-4 py-3 text-sm">
          <p className="font-medium text-[var(--fg)]">
            {t.setup.notFoundPrefix} <code className="font-mono text-[13px]">./data/index.json</code>
          </p>
          {errorMessage && (
            <p className="mt-1 font-mono text-xs break-all text-[var(--fg-muted)]">{errorMessage}</p>
          )}
        </div>

        <pre className="overflow-x-auto rounded-xl border border-[var(--line)] bg-[var(--bg-code)] p-3.5 font-mono text-[12px] leading-relaxed text-[var(--fg)] sm:p-4 sm:text-[12.5px]">
          <ShikiCode language="shellscript">{`# Offline fixture + mock translator
bun run dev --upstream fixture --provider mock

# Build static artifact
bun run job:deploy && bun run preview`}</ShikiCode>
        </pre>

        <div className="pt-1">
          <button
            type="button"
            onClick={onLoadDemo}
            className="inline-flex min-h-10 w-full cursor-pointer items-center justify-center gap-2 rounded-lg bg-[var(--accent)] px-4 py-2.5 text-sm font-medium text-white transition-opacity hover:opacity-90 sm:w-auto sm:py-2 dark:text-[#141519]"
          >
            <Play className="h-4 w-4" /> {t.setup.loadDemo}
          </button>
        </div>
      </div>
    </div>
  );
};
