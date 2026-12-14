import type { TranslatableBlockKind } from "@riscv-cn/schema";
import { isCiEnv } from "../config.ts";
import type { ReasoningEffort } from "../env-keys.ts";
import { error, info, isVerbose, vlog, warn, type Logger } from "../log.ts";
import {
  createTranslateProgress,
  formatDuration,
  formatLlmProgress,
  type LlmProgressSnapshot,
  type ProgressStream,
} from "../progress.ts";
import type { ToolsTranslationPlan } from "../tools/index.ts";
import {
  translateChapterBatch,
  type ChapterContextBlock,
  type LlmCallProgressEvent,
  type TranslationTarget,
} from "../translate/index.ts";
import type { ReviewModelOptions, ReviewSummary } from "../translate/review.ts";
import type { UpstreamWorkspace } from "./git-upstream.ts";
import {
  SnapshotSourceLoader,
  countUntranslatedRefs,
  type PendingPage,
  type SyncSource,
} from "./sources.ts";
import type { SyncStore } from "./store.ts";

/** Combines retries and truncation continuations using only timed output for rates. */
export class TranslationUsage implements LlmProgressSnapshot {
  readonly phase = "finish";
  inputTokens = 0;
  outputTokens = 0;
  exactInput = true;
  exactOutput = true;
  cachedInputs?: number;
  calls = 0;
  private timedTokens = 0;
  private genMs = 0;

  add(event: LlmCallProgressEvent): void {
    this.calls++;
    this.inputTokens += event.inputTokens;
    this.outputTokens += event.outputTokens;
    if (!event.exactInput && event.inputTokens > 0) this.exactInput = false;
    if (!event.exactOutput && event.outputTokens > 0) this.exactOutput = false;
    if (event.cachedInputTokens !== undefined) {
      this.cachedInputs = (this.cachedInputs ?? 0) + event.cachedInputTokens;
    }
    if (event.genMs !== undefined && event.genMs >= 20 && event.outputTokens > 0) {
      this.timedTokens += event.outputTokens;
      this.genMs += event.genMs;
    }
  }

  get tokPerSec(): number | undefined {
    return this.genMs ? (this.timedTokens * 1000) / this.genMs : undefined;
  }
}

export interface RunTranslationSchedulerParams {
  store: SyncStore;
  upstream: UpstreamWorkspace;
  toolsPlan: ToolsTranslationPlan | null;
  orderedSources: readonly SyncSource[];
  glossaryMarkdown: string;
  provider?: string;
  model?: string;
  baseUrl?: string;
  reasoningEffort?: ReasoningEffort | string;
  reviewModel?: ReviewModelOptions;
  reviewSummary?: ReviewSummary;
  maxMinutes?: number;
  maxBatches?: number;
  maxInputTokens?: number;
  outputBudget: number;
  llmConcurrency: number;
  jobs: number;
  failFast: boolean;
  startMs: number;
  reviewDeadlineAt?: number;
  progressStream?: ProgressStream;
  log?: Logger;
  logPhase: (msg: string) => void;
}

export interface TranslationSchedulerResult {
  translatedUnits: number;
  failedPages: number;
}

export async function runTranslationScheduler(
  params: RunTranslationSchedulerParams,
): Promise<TranslationSchedulerResult> {
  const {
    store,
    upstream,
    toolsPlan,
    orderedSources,
    glossaryMarkdown,
    reviewModel,
    reviewSummary,
    outputBudget,
    llmConcurrency,
    jobs,
    failFast,
    startMs,
    reviewDeadlineAt,
    logPhase,
  } = params;

  let completedBatches = 0;
  let activePassesInFlight = 0;
  const isTimeBudgetExceeded = () =>
    params.maxMinutes !== undefined && (Date.now() - startMs) / 60_000 >= params.maxMinutes;
  const isRecoveryBudgetExceeded = () =>
    isTimeBudgetExceeded() ||
    (params.maxBatches !== undefined && completedBatches >= params.maxBatches);
  const isDispatchBudgetExceeded = () =>
    isTimeBudgetExceeded() ||
    (params.maxBatches !== undefined &&
      completedBatches + activePassesInFlight >= params.maxBatches);

  const pendingTotal = store.countPendingTranslatableUnits();
  const snapshotCount = orderedSources.filter((s) => s.kind === "snapshot").length;
  const hasToolsSource = orderedSources.some((s) => s.kind === "tools");
  const pendingMsg = `sync: ${pendingTotal} pending unit(s) across ${snapshotCount} snapshot(s)${hasToolsSource ? " + tools" : ""}`;
  if (pendingTotal > 0) logPhase(pendingMsg);
  else vlog(1, pendingMsg);

  const translateBar = createTranslateProgress({
    label: "Translating",
    total: pendingTotal,
    concurrency: llmConcurrency,
    ...(params.progressStream ? { enabled: true, stream: params.progressStream } : {}),
  });

  const failedUnitIds = new Set<string>();
  const sourceLoader = new SnapshotSourceLoader(
    orderedSources,
    store,
    upstream,
    toolsPlan,
    outputBudget,
    jobs,
    params.maxBatches,
    failedUnitIds,
  );

  let translatedUnits = 0;
  let failedPages = 0;
  let completedPages = 0;
  let budgetReached = false;
  let fatalError: unknown = null;
  let nextTaskId = 0;
  const cumulativeUsage = new TranslationUsage();
  const inFlightUnitIds = new Set<string>();
  const inFlightTasks = new Map<number, Promise<void>>();
  const slotOccupied = new Array<boolean>(llmConcurrency).fill(false);
  const abortController = new AbortController();

  let wakeResolver: (() => void) | null = null;
  let wakePending = false;
  const notifyScheduler = () => {
    if (wakeResolver) {
      const resolve = wakeResolver;
      wakeResolver = null;
      resolve();
    } else {
      wakePending = true;
    }
  };
  const waitForSchedulerEvent = (): Promise<void> => {
    if (wakePending) {
      wakePending = false;
      return Promise.resolve();
    }
    return new Promise<void>((resolve) => {
      wakeResolver = resolve;
    });
  };

  const acquireWorkerSlot = (): number => {
    const idx = slotOccupied.indexOf(false);
    const chosen = idx >= 0 ? idx : 0;
    slotOccupied[chosen] = true;
    return chosen;
  };

  // Keep progress bar and failure summary in chapters even when groups finish out of order.
  const finishGroup = (page: PendingPage) => {
    if (--page.progress.remaining === 0) completedPages++;
  };

  const hasPageConflict = (page: PendingPage): boolean => {
    for (const ref of page.targets) {
      if (store.translatedUnitIds.has(ref.unit_id) || failedUnitIds.has(ref.unit_id)) continue;
      const extracted = store.extractedUnitsById.get(ref.unit_id);
      if (!extracted || !extracted.translatable) continue;

      if (inFlightUnitIds.has(ref.unit_id)) return true;
      const ownerRank = sourceLoader.getOwnerRank(ref.unit_id);
      if (ownerRank !== undefined && ownerRank < page.snapRank) return true;

      for (const nbId of store.lineage.getNeighborClosure(ref.unit_id, ref.prev_unit_id)) {
        if (store.translatedUnitIds.has(nbId) || failedUnitIds.has(nbId)) continue;
        if (inFlightUnitIds.has(nbId)) return true;
        const nbOwnerRank = sourceLoader.getOwnerRank(nbId);
        if (nbOwnerRank !== undefined && nbOwnerRank < page.snapRank) return true;
      }
    }
    return false;
  };

  const launchPageTask = (page: PendingPage, untranslatedChars: number): boolean => {
    const { chap, groupIndex, progress } = page;
    const groupLabel = progress.total > 1 ? ` [${groupIndex + 1}/${progress.total}]` : "";
    const documentTitle = chap.title_en + groupLabel;

    // Materialize at dispatch time so later groups see approved or already completed
    // translations, never another worker's draft.
    const chapterBlocks: ChapterContextBlock[] = [];
    for (const ref of page.context) {
      const unit = store.loadUnit(ref.unit_id);
      if (!unit) continue;
      const { unit_id, kind, en } = unit;
      chapterBlocks.push(
        unit.translatable && unit.status !== "untranslated"
          ? { unit_id, kind, en, zh: unit.zh, status: unit.status }
          : { unit_id, kind, en },
      );
    }

    const targets: TranslationTarget[] = [];
    for (const ref of page.targets) {
      if (store.translatedUnitIds.has(ref.unit_id) || failedUnitIds.has(ref.unit_id)) continue;
      const extracted = store.extractedUnitsById.get(ref.unit_id);
      if (!extracted?.translatable) continue;
      const effectivePrevUnitId = ref.prev_unit_id ?? store.lineage.prevUnitById.get(extracted.unit_id);
      const refUnit = store.lineage.resolveReferenceUnit(
        extracted.unit_id,
        extracted.kind,
        extracted.en,
        store.loadUnit,
        effectivePrevUnitId,
      );
      targets.push({
        unit_id: extracted.unit_id,
        en: extracted.en,
        kind: extracted.kind,
        ref_en: refUnit?.refEn,
        ref_zh: refUnit?.refZh,
      });
    }

    if (targets.length === 0) return false;

    const taskId = nextTaskId++;
    const slotIdx = acquireWorkerSlot();
    const taskStartedAt = Date.now();
    let slotReleased = false;
    const releaseWorkerSlot = () => {
      if (slotReleased) return;
      slotReleased = true;
      slotOccupied[slotIdx] = false;
      translateBar.clearWorker(slotIdx);
    };

    const pendingByUnitId = new Map(targets.map((target) => [target.unit_id, target]));
    const persist = (unitId: string, zh: string) => {
      const entry = pendingByUnitId.get(unitId);
      if (!entry) return;
      store.saveTranslatedUnit({
        unit_id: unitId,
        kind: entry.kind as TranslatableBlockKind,
        translatable: true,
        status: "machine",
        en: entry.en,
        zh,
      });
      pendingByUnitId.delete(unitId);
      inFlightUnitIds.delete(unitId);
      translatedUnits++;
      vlog(3, `unit ${unitId} (${entry.kind}, machine)`);
    };

    for (const target of targets) {
      inFlightUnitIds.add(target.unit_id);
    }
    activePassesInFlight++;
    let passReserved = true;
    let completedPassesInTask = 0;
    let uncountedPassStarted = false;

    translateBar.setWorker(
      slotIdx,
      {
        documentTitle,
        unitCount: targets.length,
        startedAt: taskStartedAt,
        progress: null,
      },
      true,
    );

    vlog(
      2,
      `translate batch ${completedBatches + activePassesInFlight}: chapter="${documentTitle}" (${targets.length} targets, ${untranslatedChars} chars, ${chapterBlocks.length} context)`,
    );

    const taskPromise = (async () => {
      let passStartedAt = taskStartedAt;
      let passUsage = new TranslationUsage();
      let reviewStartedAt: number | undefined;
      let firstTokenMs: number | undefined;
      let retries = 0;
      try {
        await translateChapterBatch({
          glossaryMarkdown,
          chapterTitle: chap.title_en,
          chapterBlocks,
          targets,
          provider: params.provider,
          model: params.model,
          baseUrl: params.baseUrl,
          reasoningEffort: params.reasoningEffort,
          review: reviewModel,
          abortSignal: abortController.signal,
          deadlineAt: reviewDeadlineAt,
          maxInputTokens: params.maxInputTokens,
          maxOutputTokens: outputBudget,
          onReviewStart: () => {
            reviewStartedAt = Date.now();
            translateBar.setWorker(slotIdx, {
              documentTitle,
              unitCount: targets.length,
              startedAt: taskStartedAt,
              progress: passUsage,
              reviewing: true,
            });
          },
          onReviewedUnit: (id, zh) => {
            persist(id, zh);
            translateBar.update(translatedUnits);
            if (inFlightTasks.size < llmConcurrency) notifyScheduler();
          },
          onReviewOutcome: reviewSummary && (({ unitId, status, findings, detail }) => {
            reviewSummary[status]++;
            if (status === "passed" || status === "repaired") {
              vlog(3, `review: unit ${unitId} ${status}`, params.log);
              return;
            }
            failedUnitIds.add(unitId);
            const evidence = findings?.length ? ` ${JSON.stringify(findings)}` : "";
            warn(`review: unit ${unitId} ${status}: ${detail ?? ""}${evidence}`, params.log);
          }),
          onLlmProgress: (event) => {
            uncountedPassStarted = true;
            if (event.phase === "uploading") {
              retries = Math.max(retries, event.attempt - 1);
            }
            if (event.phase === "stream" && firstTokenMs === undefined) {
              firstTokenMs = Date.now() - passStartedAt;
            }
            if (event.phase === "finish") {
              passUsage.add(event);
              cumulativeUsage.add(event);
            }
            translateBar.setWorker(
              slotIdx,
              {
                documentTitle,
                unitCount: targets.length,
                passIndex: event.passIndex,
                totalPasses: event.totalPasses,
                startedAt: taskStartedAt,
                progress: {
                  phase: event.phase,
                  inputTokens: event.inputTokens,
                  exactInput: event.exactInput,
                  outputTokens: event.outputTokens,
                  exactOutput: event.exactOutput,
                  tokPerSec: event.tokPerSec,
                },
              },
              event.phase !== "stream",
            );
          },
          onPassComplete: (passResults, { passIndex, totalPasses }) => {
            if (!reviewModel) {
              for (const [unitId, translated] of passResults) persist(unitId, translated.zh);
            }
            if (passResults.size > 0 && inFlightTasks.size < llmConcurrency) {
              notifyScheduler();
            }

            if (passReserved) {
              activePassesInFlight--;
              passReserved = false;
            }
            completedBatches++;
            completedPassesInTask++;
            uncountedPassStarted = false;
            if (isCiEnv() || isVerbose(2)) {
              const passLabel = totalPasses > 1 ? ` (pass ${passIndex + 1}/${totalPasses})` : "";
              const { calls, cachedInputs } = passUsage;
              const metrics = [
                formatLlmProgress(passUsage),
                formatDuration(Date.now() - passStartedAt),
                `calls=${calls}`,
                `validation-retries=${retries}`,
                firstTokenMs !== undefined && `first-token=${firstTokenMs}ms`,
                cachedInputs !== undefined && `cached-input=${cachedInputs}`,
                reviewStartedAt !== undefined && `review=${Date.now() - reviewStartedAt}ms`,
              ]
                .filter(Boolean)
                .join(", ");
              info(
                `translate [${completedBatches}]: "${documentTitle}"${passLabel} — +${passResults.size} units (${translatedUnits}/${pendingTotal}), ${metrics}`,
                params.log,
              );
            }
            passUsage = new TranslationUsage();
            firstTokenMs = undefined;
            reviewStartedAt = undefined;
            retries = 0;
            passStartedAt = Date.now();
            translateBar.update(translatedUnits, {
              donePages: completedPages,
              totalPages: sourceLoader.getKnownTotalPages(),
            });

            if (passIndex + 1 < totalPasses) {
              if (fatalError !== null || abortController.signal.aborted) {
                return false;
              }
              if (isDispatchBudgetExceeded()) {
                budgetReached = true;
                return false;
              }
              activePassesInFlight++;
              passReserved = true;
              translateBar.setWorker(
                slotIdx,
                {
                  documentTitle,
                  unitCount: targets.length,
                  passIndex: passIndex + 1,
                  totalPasses,
                  startedAt: taskStartedAt,
                  progress: null,
                },
                true,
              );
            }
            return true;
          },
        });

        if (page.targets.every((ref) => store.translatedUnitIds.has(ref.unit_id))) finishGroup(page);
        releaseWorkerSlot();
        translateBar.update(translatedUnits, {
          donePages: completedPages,
          totalPages: sourceLoader.getKnownTotalPages(),
        });
      } catch (batchErr) {
        if (passReserved) {
          activePassesInFlight--;
          passReserved = false;
        }
        releaseWorkerSlot();

        if (abortController.signal.aborted && fatalError !== null) {
          return;
        }

        const msg = batchErr instanceof Error ? batchErr.message : String(batchErr);
        const wrappedErr = msg.includes(`chapter "${chap.title_en}"`)
          ? batchErr instanceof Error
            ? batchErr
            : new Error(msg)
          : new Error(
              `Translation failed for chapter "${chap.title_en}": ${msg}`,
              batchErr instanceof Error ? { cause: batchErr } : undefined,
            );

        if (failFast) {
          fatalError ??= wrappedErr;
          abortController.abort();
          return;
        }

        if (!progress.failed) {
          progress.failed = true;
          failedPages++;
        }
        if (uncountedPassStarted || completedPassesInTask === 0) {
          completedBatches++;
        }
        for (const target of targets) {
          if (!store.translatedUnitIds.has(target.unit_id)) {
            failedUnitIds.add(target.unit_id);
          }
        }
        const prefix = msg.includes(`chapter "${chap.title_en}"`)
          ? "sync: translation failed"
          : `sync: translation failed for chapter "${chap.title_en}"`;
        error(`${prefix}: ${msg}`, params.log);
        translateBar.update(translatedUnits, {
          donePages: completedPages,
          totalPages: sourceLoader.getKnownTotalPages(),
        });
      } finally {
        if (passReserved) {
          activePassesInFlight--;
          passReserved = false;
        }
        for (const target of targets) {
          inFlightUnitIds.delete(target.unit_id);
        }
        releaseWorkerSlot();
        inFlightTasks.delete(taskId);
        notifyScheduler();
      }
    })();

    inFlightTasks.set(taskId, taskPromise);
    return true;
  };

  const tryLaunchPages = (
    pages: readonly PendingPage[],
  ): { remaining: PendingPage[]; launchedAny: boolean; hitBudget: boolean } => {
    const candidates: Array<{
      page: PendingPage;
      untranslatedChars: number;
      pendingCount: number;
    }> = [];
    let pageCountedComplete = false;
    for (const page of pages) {
      const stats = countUntranslatedRefs(page.targets, store, failedUnitIds);
      if (stats.pendingCount > 0) {
        candidates.push({
          page,
          untranslatedChars: stats.untranslatedChars,
          pendingCount: stats.pendingCount,
        });
      } else if (!page.targets.some((r) => failedUnitIds.has(r.unit_id))) {
        finishGroup(page);
        pageCountedComplete = true;
      }
    }
    if (pageCountedComplete) {
      translateBar.setPages(completedPages, sourceLoader.getKnownTotalPages());
    }

    // Keep snapshot priority and shortest-first ordering within each round.
    candidates.sort(
      (a, b) =>
        a.page.snapRank - b.page.snapRank ||
        a.page.priority - b.page.priority ||
        a.untranslatedChars - b.untranslatedChars ||
        a.pendingCount - b.pendingCount ||
        a.page.context.length - b.page.context.length ||
        a.page.docOrder - b.page.docOrder,
    );

    const remaining: PendingPage[] = [];
    let launchedAny = false;
    let hitBudget = false;
    for (let i = 0; i < candidates.length; i++) {
      const cand = candidates[i];
      if (isDispatchBudgetExceeded()) {
        hitBudget = true;
        for (let j = i; j < candidates.length; j++) {
          remaining.push(candidates[j].page);
        }
        break;
      }
      if (inFlightTasks.size >= llmConcurrency) {
        for (let j = i; j < candidates.length; j++) {
          remaining.push(candidates[j].page);
        }
        break;
      }
      if (hasPageConflict(cand.page)) {
        remaining.push(cand.page);
        continue;
      }

      if (launchPageTask(cand.page, cand.untranslatedChars)) {
        launchedAny = true;
      } else if (!cand.page.targets.some((r) => failedUnitIds.has(r.unit_id))) {
        finishGroup(cand.page);
        translateBar.setPages(completedPages, sourceLoader.getKnownTotalPages());
      }
    }
    return { remaining, launchedAny, hitBudget };
  };

  let remainingPages: PendingPage[] = [];

  try {
    while (
      remainingPages.length > 0 ||
      sourceLoader.hasMoreSources() ||
      inFlightTasks.size > 0
    ) {
      if (fatalError !== null || budgetReached) {
        break;
      }
      if (store.allMissingIds.size === 0 && inFlightTasks.size === 0) {
        break;
      }

      wakePending = false;
      let launchedAny = false;
      let blockedByBudget = false;

      if (remainingPages.length > 0) {
        const pass = tryLaunchPages(remainingPages);
        remainingPages = pass.remaining;
        launchedAny ||= pass.launchedAny;
        blockedByBudget ||= pass.hitBudget;
      }

      while (
        inFlightTasks.size < llmConcurrency &&
        !blockedByBudget &&
        !budgetReached &&
        fatalError === null &&
        sourceLoader.hasMoreSources() &&
        store.allMissingIds.size > 0
      ) {
        const loadRes = await sourceLoader.loadNextPages({
          isDispatchBudgetExceeded,
          isRecoveryBudgetExceeded,
          shouldStop: () => fatalError !== null || budgetReached,
        });
        if (loadRes.blockedByBudget) {
          blockedByBudget = true;
          break;
        }
        if (!loadRes.pages || loadRes.pages.length === 0) {
          break;
        }
        translateBar.setPages(completedPages, sourceLoader.getKnownTotalPages());
        if (fatalError !== null || budgetReached) {
          remainingPages.push(...loadRes.pages);
          break;
        }
        if (wakePending) {
          // A higher-priority task settled while awaiting async snapshot recovery;
          // return to the top of the outer loop to prioritize newly-unblocked pages first.
          remainingPages.push(...loadRes.pages);
          break;
        }
        const newPass = tryLaunchPages(loadRes.pages);
        remainingPages.push(...newPass.remaining);
        launchedAny ||= newPass.launchedAny;
        if (newPass.hitBudget) {
          blockedByBudget = true;
          break;
        }
      }

      if (fatalError !== null || budgetReached) {
        break;
      }
      if (blockedByBudget && inFlightTasks.size === 0) {
        budgetReached = true;
        break;
      }

      if (inFlightTasks.size > 0) {
        await waitForSchedulerEvent();
      } else if (wakePending) {
        continue;
      } else if (!launchedAny) {
        break;
      }
    }

    if (inFlightTasks.size > 0) {
      await Promise.all(inFlightTasks.values());
    }
    if (fatalError !== null) {
      throw fatalError;
    }

    translateBar.update(translatedUnits, {
      donePages: completedPages,
      totalPages: sourceLoader.getKnownTotalPages(),
    });
    const detailParts: string[] = [];
    if (cumulativeUsage.calls) {
      detailParts.push(formatLlmProgress(cumulativeUsage));
    }
    if (failedPages > 0) {
      detailParts.push(`${failedPages} failed`);
    }
    if (budgetReached) {
      detailParts.push("budget reached");
    }
    if (detailParts.length > 0) {
      translateBar.done({ detail: detailParts.join(", ") });
    } else {
      translateBar.done();
    }
  } finally {
    translateBar.clear();
  }

  return { translatedUnits, failedPages };
}
