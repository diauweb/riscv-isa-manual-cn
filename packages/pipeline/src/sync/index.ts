import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { ManifestIndexSchema } from "@riscv-cn/schema";
import { isCiEnv } from "../config.ts";
import { classifyUpstreamTags } from "../diff/index.ts";
import { DEFAULT_AI_CONCURRENCY, type ReasoningEffort } from "../env-keys.ts";
import { info, vlog, type Logger } from "../log.ts";
import { defaultJobs } from "../parallel/index.ts";
import type { ProgressStream } from "../progress.ts";
import { buildToolsTranslationPlan, loadToolsSnapshotFromDataDir } from "../tools/index.ts";
import { resolveOutputBudget, resolveReviewModel } from "../translate/index.ts";
import type { ReviewModelOptions, ReviewSummary } from "../translate/review.ts";
import { ingestNewUpstreamCommits, syncUpstreamTagMetadata } from "./commits.ts";
import {
  UpstreamWorkspace,
  gitCommitIfDirty,
  inspectRemote,
  recordsEqual,
  resolveAnchorTagEntries,
  resolveMainBranch,
} from "./git-upstream.ts";
import { runTranslationScheduler } from "./scheduler.ts";
import { buildPrioritizedSources } from "./sources.ts";
import { SyncStore } from "./store.ts";

export { planChapterGroups, type TranslationGroup } from "./groups.ts";

export interface RunSyncOptions {
  upstreamUrlOrPath: string;
  dataDir: string;
  maxMinutes?: number;
  maxBatches?: number;
  baselineDate?: string;
  provider?: string;
  model?: string;
  baseUrl?: string;
  reasoningEffort?: ReasoningEffort | string;
  review?: ReviewModelOptions;
  llmConcurrency?: number;
  maxInputTokens?: number;
  maxOutputTokens?: number;
  commitChanges?: boolean;
  failFast?: boolean;
  jobs?: number;
  progressStream?: ProgressStream;
  log?: Logger;
}

export interface RunSyncResult {
  processedCommits: number;
  translatedUnits: number;
  hasRemaining: boolean;
  failedPages?: number;
  review?: ReviewSummary;
}

/**
 * Synchronizes upstream RISC-V ISA manual commits and UDB/Debug tools snapshots,
 * generates structural diffs, translates pending units in prioritized tiers,
 * and checkpoints changes to Git within optional maxMinutes/maxBatches budgets.
 */
export async function runSync(options: RunSyncOptions): Promise<RunSyncResult> {
  const startMs = Date.now();
  const reviewModel = resolveReviewModel(options);
  const review: ReviewSummary | undefined = reviewModel
    ? { passed: 0, repaired: 0, blocked: 0, unavailable: 0, deferred: 0 }
    : undefined;
  const reviewDeadlineAt =
    options.maxMinutes === undefined ? undefined : startMs + options.maxMinutes * 60_000;
  const commitChanges = options.commitChanges !== false;
  const failFast = options.failFast ?? isCiEnv();
  const logPhase = (msg: string) => {
    if (isCiEnv()) info(msg, options.log);
    else vlog(1, msg, options.log);
  };
  if (reviewModel) {
    info(`sync: translation review via ${reviewModel.provider}/${reviewModel.model}`, options.log);
  }
  if (
    options.llmConcurrency !== undefined &&
    (!Number.isInteger(options.llmConcurrency) || options.llmConcurrency <= 0)
  ) {
    throw new Error(`Invalid llmConcurrency value: ${options.llmConcurrency}`);
  }

  const llmConcurrency = options.llmConcurrency ?? DEFAULT_AI_CONCURRENCY;
  const outputBudget = resolveOutputBudget(options.maxOutputTokens);
  const jobs = Math.max(1, Math.floor(options.jobs ?? defaultJobs()));
  const indexPath = join(options.dataDir, "manifests", "index.json");
  const glossaryPath = join(options.dataDir, "GLOSSARY.md");

  if (!existsSync(indexPath)) {
    throw new Error(`Missing manifests/index.json in ${options.dataDir}`);
  }
  if (!existsSync(glossaryPath)) {
    throw new Error(`Missing GLOSSARY.md in ${options.dataDir}`);
  }

  const manifestIndex = ManifestIndexSchema.parse(JSON.parse(readFileSync(indexPath, "utf8")));
  const glossaryMarkdown = readFileSync(glossaryPath, "utf8");
  const baselineDate = options.baselineDate ?? manifestIndex.baseline_cutoff ?? "2023-06-01";

  vlog(1, `sync: inspecting remote ${options.upstreamUrlOrPath}`);
  const remote = inspectRemote(options.upstreamUrlOrPath);
  if (!remote.headSha) {
    vlog(1, "sync: remote has no HEAD; nothing to do");
    return {
      processedCommits: 0,
      translatedUnits: 0,
      hasRemaining: false,
      ...(review ? { review } : {}),
    };
  }

  const tagsMatch = recordsEqual(manifestIndex.known_tags, remote.knownTags);
  const shaMatch = manifestIndex.last_synced_sha === remote.headSha;
  const store = await SyncStore.open(options.dataDir, manifestIndex.commits, jobs);
  const toolsSnap = loadToolsSnapshotFromDataDir(options.dataDir);
  const toolsPlan = toolsSnap ? buildToolsTranslationPlan(toolsSnap.udb, toolsSnap.debug) : null;
  store.registerToolsPlan(toolsPlan);

  vlog(
    1,
    `sync: remoteHead=${remote.headSha.slice(0, 8)}, shaMatch=${shaMatch}, tagsMatch=${tagsMatch}, missingSnapshots=${store.missingBySnapshot.size}, missingToolsUnits=${store.toolsMissingIds.size}`,
  );

  if (shaMatch && tagsMatch && store.allMissingIds.size === 0) {
    return {
      processedCommits: 0,
      translatedUnits: 0,
      hasRemaining: false,
      ...(review ? { review } : {}),
    };
  }

  const upstream = new UpstreamWorkspace(options.upstreamUrlOrPath);
  let processedCommits = 0;
  let translatedUnits = 0;
  let syncFailed = false;

  try {
    const knownCommitShas = new Set(manifestIndex.commits.map((c) => c.sha));
    const needsRepoForTags =
      !shaMatch ||
      (!tagsMatch &&
        manifestIndex.commits.length > 0 &&
        Object.entries(remote.knownTags).some(
          ([tag, sha]) => /^\d{8}$/.test(tag) && !knownCommitShas.has(sha),
        ));
    const tagEntries = needsRepoForTags
      ? (() => {
          const repo = upstream.ensureRepo();
          return resolveAnchorTagEntries(repo, resolveMainBranch(repo), remote.knownTags);
        })()
      : Object.entries(remote.knownTags).map(([tag, sha]) => ({ tag, sha }));
    const tagMap = classifyUpstreamTags(tagEntries);

    syncUpstreamTagMetadata({
      dataDir: options.dataDir,
      manifestIndex,
      remote,
      tagsMatch,
      tagMap,
    });

    if (shaMatch && store.allMissingIds.size === 0) {
      if (commitChanges) {
        gitCommitIfDirty(options.dataDir, "chore(sync): update upstream tag metadata");
      }
      return {
        processedCommits: 0,
        translatedUnits: 0,
        hasRemaining: false,
        ...(review ? { review } : {}),
      };
    }

    if (!shaMatch) {
      processedCommits = await ingestNewUpstreamCommits({
        upstreamUrlOrPath: options.upstreamUrlOrPath,
        upstream,
        store,
        manifestIndex,
        remote,
        baselineDate,
        jobs,
        tagMap,
        progressStream: options.progressStream,
        logPhase,
      });
    }

    const orderedSources = buildPrioritizedSources(manifestIndex.commits, {
      hasTools: Boolean(toolsPlan && store.toolsMissingIds.size > 0),
    });

    const schedResult = await runTranslationScheduler({
      store,
      upstream,
      toolsPlan,
      orderedSources,
      glossaryMarkdown,
      provider: options.provider,
      model: options.model,
      baseUrl: options.baseUrl,
      reasoningEffort: options.reasoningEffort,
      reviewModel,
      reviewSummary: review,
      maxMinutes: options.maxMinutes,
      maxBatches: options.maxBatches,
      maxInputTokens: options.maxInputTokens,
      outputBudget,
      llmConcurrency,
      jobs,
      failFast,
      startMs,
      reviewDeadlineAt,
      progressStream: options.progressStream,
      log: options.log,
      logPhase,
    });
    translatedUnits = schedResult.translatedUnits;

    return {
      processedCommits,
      translatedUnits,
      hasRemaining: store.allMissingIds.size > 0,
      ...(schedResult.failedPages > 0 ? { failedPages: schedResult.failedPages } : {}),
      ...(review ? { review } : {}),
    };
  } catch (err) {
    syncFailed = true;
    throw err;
  } finally {
    try {
      if (commitChanges) {
        if (syncFailed || store.allMissingIds.size > 0) {
          gitCommitIfDirty(options.dataDir, "chore(sync): checkpoint translations [skip ci]");
        } else {
          const shortSha = (manifestIndex.last_synced_sha ?? remote.headSha ?? "tools").slice(0, 8);
          vlog(1, `sync: committing ${shortSha} (${translatedUnits} translated units)`);
          gitCommitIfDirty(
            options.dataDir,
            `chore(sync): sync upstream ${shortSha} (${translatedUnits} units)`,
          );
        }
      }
    } catch (commitErr) {
      if (!syncFailed) throw commitErr;
    } finally {
      await upstream.close();
    }
  }
}
