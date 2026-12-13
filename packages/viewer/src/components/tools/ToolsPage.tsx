import React, { useCallback } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  AlertCircle,
  Binary,
  ClipboardCheck,
  Database,
  Layers,
  SlidersHorizontal,
} from "lucide-react";
import { absoluteUrl, formatHash, type Route, type ToolTab } from "../../lib/route";
import { toolsCatalogQueryOptions } from "../../utils/dataClient";
import { InstTool } from "./InstTool";
import { CsrTool } from "./CsrTool";
import { IsaProfileTool } from "./IsaProfileTool";
import { NormativeTool } from "./NormativeTool";
import { Spinner, cx } from "../ui";

export interface ToolsPageProps {
  route: Route;
  demoMode: boolean;
  dataVersion: string;
  onNavigate: (next: Route, opts?: { replace?: boolean }) => void;
  onNotify: (msg: string) => void;
}

export const TOOL_TABS: Array<{
  id: ToolTab;
  label: string;
  shortLabel: string;
  icon: React.ComponentType<{ className?: string }>;
}> = [
  { id: "inst", label: "指令编解码器", shortLabel: "指令解码", icon: Binary },
  { id: "csr", label: "CSR & Debug 计算器", shortLabel: "CSR 位域", icon: SlidersHorizontal },
  { id: "isa", label: "-march & Profile 矩阵", shortLabel: "ISA / Profile", icon: Layers },
  { id: "normative", label: "规范条款与参数核查", shortLabel: "规范核查", icon: ClipboardCheck },
];

export const ToolsPage: React.FC<ToolsPageProps> = ({
  route,
  demoMode,
  dataVersion,
  onNavigate,
  onNotify,
}) => {
  const activeTab: ToolTab = route.tool ?? "inst";

  const catalogQuery = useQuery(toolsCatalogQueryOptions(demoMode, dataVersion));

  const updateRoute = useCallback(
    (patch: Partial<Route>, replace = true) => {
      onNavigate({ ...route, page: "tools", tool: activeTab, ...patch }, { replace });
    },
    [onNavigate, route, activeTab],
  );

  const switchTab = (tab: ToolTab) => {
    onNavigate({ page: "tools", tool: tab, v: route.v });
  };

  const copyShareLink = useCallback(async () => {
    const shareRoute: Route = { ...route, page: "tools", tool: activeTab };
    const url = absoluteUrl(shareRoute);
    try {
      await navigator.clipboard.writeText(url);
      onNotify("分享链接已复制");
    } catch {
      window.history.replaceState(window.history.state, "", formatHash(shareRoute));
      onNotify("已更新地址栏链接");
    }
  }, [route, activeTab, onNotify]);

  return (
    <div className="mx-auto w-full max-w-[78rem] pb-20 sm:pb-24">
      {/* Header & tab strip */}
      <header className="mb-5 space-y-4">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <div>
            <h1 className="text-[1.5rem] leading-tight font-bold tracking-tight text-[var(--fg)] sm:text-[1.85rem]">
              RISC-V 交互工具箱
            </h1>
            <p className="mt-1 text-[13px] text-[var(--fg-muted)]">
              基于 RISC-V Unified DB、Debug Spec 与本双语手册锚点自动构建的结构化工程工具
            </p>
          </div>
          {catalogQuery.data && (
            <div className="inline-flex items-center gap-1.5 rounded-full border border-[var(--line)] bg-[var(--bg-elevated)] px-2.5 py-1 font-mono text-[11px] text-[var(--fg-muted)]">
              <Database className="h-3 w-3 text-[var(--fg-faint)]" />
              <span>
                {catalogQuery.data.meta.source_mode === "live" ? "UDB Live" : "Fixture 离线数据"}
              </span>
              <span className="text-[var(--fg-faint)]">
                · {catalogQuery.data.meta.counts.instructions} 指令 ·{" "}
                {catalogQuery.data.meta.counts.csrs + catalogQuery.data.meta.counts.debug_regs} 寄存器
              </span>
            </div>
          )}
        </div>

        {/* Tool Tabs */}
        <div
          role="tablist"
          aria-label="工具箱标签页"
          className="grid grid-cols-2 gap-1.5 rounded-xl border border-[var(--line)] bg-[var(--bg-subtle)]/70 p-1 sm:grid-cols-4"
        >
          {TOOL_TABS.map((t) => {
            const Icon = t.icon;
            const active = activeTab === t.id;
            return (
              <button
                key={t.id}
                role="tab"
                type="button"
                aria-selected={active}
                onClick={() => switchTab(t.id)}
                className={cx(
                  "flex cursor-pointer items-center justify-center gap-2 rounded-lg px-3 py-2 text-[13px] transition-colors",
                  active
                    ? "bg-[var(--bg-elevated)] font-semibold text-[var(--accent-fg)] shadow-sm"
                    : "text-[var(--fg-muted)] hover:text-[var(--fg)]",
                )}
              >
                <Icon className="h-4 w-4 shrink-0" />
                <span className="truncate sm:hidden">{t.shortLabel}</span>
                <span className="hidden truncate sm:inline">{t.label}</span>
              </button>
            );
          })}
        </div>
      </header>

      {/* Content */}
      {catalogQuery.isPending ? (
        <Spinner label="正在加载工具索引…" />
      ) : catalogQuery.error || !catalogQuery.data ? (
        <div className="flex items-start gap-3 rounded-xl border border-[var(--del-line)]/30 bg-[var(--del-bg)] p-4 text-sm text-[var(--del-line)]">
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
          <div>
            <div className="font-medium">工具索引加载失败</div>
            <div className="mt-1 font-mono text-xs opacity-85">
              {catalogQuery.error instanceof Error
                ? catalogQuery.error.message
                : "未找到 tools/catalog.json"}
            </div>
          </div>
        </div>
      ) : activeTab === "inst" ? (
        <InstTool
          catalog={catalogQuery.data}
          route={route}
          demoMode={demoMode}
          dataVersion={dataVersion}
          vParam={route.v}
          onUpdateRoute={updateRoute}
          onCopyShareLink={() => void copyShareLink()}
          onNotify={onNotify}
        />
      ) : activeTab === "csr" ? (
        <CsrTool
          catalog={catalogQuery.data}
          route={route}
          demoMode={demoMode}
          dataVersion={dataVersion}
          vParam={route.v}
          onUpdateRoute={updateRoute}
          onCopyShareLink={() => void copyShareLink()}
          onNotify={onNotify}
        />
      ) : activeTab === "isa" ? (
        <IsaProfileTool
          catalog={catalogQuery.data}
          route={route}
          vParam={route.v}
          onUpdateRoute={updateRoute}
          onCopyShareLink={() => void copyShareLink()}
          onNotify={onNotify}
        />
      ) : (
        <NormativeTool
          route={route}
          demoMode={demoMode}
          dataVersion={dataVersion}
          vParam={route.v}
          onUpdateRoute={updateRoute}
          onCopyShareLink={() => void copyShareLink()}
          onNotify={onNotify}
        />
      )}
    </div>
  );
};

export default ToolsPage;
