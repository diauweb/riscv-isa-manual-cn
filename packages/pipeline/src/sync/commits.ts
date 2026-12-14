import { existsSync } from "node:fs";
import type { ManifestIndex } from "@riscv-cn/schema";
import { classifyUpstreamTags, diffSnapshots, type SnapshotInput } from "../diff/index.ts";
import { runGit, runGitOrThrow } from "../git.ts";
import { vlog } from "../log.ts";
import {
  readSnapshotManifestRaw,
  snapshotManifestPath,
  writeHydratedSnapshot,
  writeSnapshotManifestRaw,
  type HydratedSnapshot,
} from "../manifests/index.ts";
import { createProgress, type ProgressStream } from "../progress.ts";
import {
  discoverUpstreamCommits,
  resolveMainBranch,
  type RemoteInfo,
  type UpstreamWorkspace,
} from "./git-upstream.ts";
import { writeManifestIndex, type SyncStore } from "./store.ts";

export function syncUpstreamTagMetadata(params: {
  dataDir: string;
  manifestIndex: ManifestIndex;
  remote: RemoteInfo;
  tagsMatch: boolean;
  tagMap: ReturnType<typeof classifyUpstreamTags>;
}): void {
  const { dataDir, manifestIndex, remote, tagsMatch, tagMap } = params;
  if (tagsMatch || manifestIndex.commits.length === 0) return;

  for (const commit of manifestIndex.commits) {
    const tagInfo = tagMap.get(commit.sha) ?? { ratified_tag: null, draft_tags: [] };
    if (
      commit.ratified_tag !== tagInfo.ratified_tag ||
      JSON.stringify(commit.draft_tags) !== JSON.stringify(tagInfo.draft_tags)
    ) {
      commit.ratified_tag = tagInfo.ratified_tag;
      commit.draft_tags = tagInfo.draft_tags;
      const snapPath = snapshotManifestPath(dataDir, commit.sha);
      if (existsSync(snapPath)) {
        const snap = readSnapshotManifestRaw(dataDir, commit.sha);
        snap.ratified_tag = tagInfo.ratified_tag;
        snap.draft_tags = tagInfo.draft_tags;
        writeSnapshotManifestRaw(dataDir, snap);
      }
    }
  }
  manifestIndex.known_tags = remote.knownTags;
  writeManifestIndex(dataDir, manifestIndex);
}

export async function ingestNewUpstreamCommits(params: {
  upstreamUrlOrPath: string;
  upstream: UpstreamWorkspace;
  store: SyncStore;
  manifestIndex: ManifestIndex;
  remote: RemoteInfo;
  baselineDate: string;
  jobs: number;
  tagMap: ReturnType<typeof classifyUpstreamTags>;
  progressStream?: ProgressStream;
  logPhase: (msg: string) => void;
}): Promise<number> {
  const {
    upstreamUrlOrPath,
    upstream,
    store,
    manifestIndex,
    remote,
    baselineDate,
    jobs,
    tagMap,
    progressStream,
    logPhase,
  } = params;

  const repo = upstream.ensureRepo();
  const branchRef = resolveMainBranch(repo);
  let rangeSpec = branchRef;
  let parentSha: string | null = null;
  let parentSnapshot: SnapshotInput | null = null;

  if (manifestIndex.last_synced_sha) {
    const hasLast = runGit(["cat-file", "-e", `${manifestIndex.last_synced_sha}^{commit}`], repo);
    if (hasLast.exitCode !== 0) {
      // Re-walking from the beginning would append duplicate/unrelated commits to the
      // manifest. This almost always means DATA_DIR is paired with the wrong upstream
      // (e.g. a real data clone with the offline fixture).
      throw new Error(
        `last_synced_sha ${manifestIndex.last_synced_sha} was not found in upstream ${upstreamUrlOrPath}. ` +
          "DATA_DIR and UPSTREAM_REPO do not belong together (check your config).",
      );
    }
    rangeSpec = `${manifestIndex.last_synced_sha}..${branchRef}`;
    parentSha = manifestIndex.last_synced_sha;
    const parentSnapPath = snapshotManifestPath(store.dataDir, parentSha);
    if (existsSync(parentSnapPath)) {
      parentSnapshot = await store.reconstructSnapshotInput(parentSha, jobs);
    }
    if (!parentSnapshot) {
      parentSnapshot = upstream.parseSnapshotInline(parentSha);
    }
  }

  const { candidateCommits, commitsToProcess } = discoverUpstreamCommits(repo, rangeSpec, {
    hasParent: Boolean(parentSha),
    baselineDate,
    remoteHeadSha: remote.headSha,
    taggedShas: tagMap,
  });

  const commitCountMsg = `sync: ${commitsToProcess.length} commit(s) to process (${candidateCommits.length} candidate(s))`;
  if (commitsToProcess.length > 0) logPhase(commitCountMsg);
  else vlog(1, commitCountMsg);

  const commitBar = createProgress({
    label: "Parsing commits",
    total: commitsToProcess.length,
    ...(progressStream ? { enabled: true, stream: progressStream } : {}),
  });

  let processedCommits = 0;
  let indexDirty = false;
  try {
    const parseWorkers =
      jobs > 1 && commitsToProcess.length > 1 ? Math.min(jobs, commitsToProcess.length) : 1;
    const pool =
      parseWorkers > 1
        ? upstream.ensureSnapshotPool(parseWorkers, commitsToProcess[0].sha)
        : null;
    const maxWindow = parseWorkers * 2;
    let nextDispatch = 0;
    const inFlight = new Map<number, Promise<SnapshotInput>>();

    const fillWindow = () => {
      if (!pool) return;
      while (nextDispatch < commitsToProcess.length && inFlight.size < maxWindow) {
        const dispatchIdx = nextDispatch++;
        const p = upstream.parseSnapshotInPool(pool, commitsToProcess[dispatchIdx].sha);
        p.catch(() => {});
        inFlight.set(dispatchIdx, p);
      }
    };

    fillWindow();

    for (let idx = 0; idx < commitsToProcess.length; idx++) {
      const commit = commitsToProcess[idx];
      vlog(
        2,
        `commit ${processedCommits + 1}/${commitsToProcess.length}: ${commit.sha.slice(0, 8)} "${commit.title}"`,
      );
      commitBar.update(processedCommits, `${commit.sha.slice(0, 8)} ${commit.title}`);

      let currentSnapshot: SnapshotInput;
      if (pool) {
        const p = inFlight.get(idx)!;
        inFlight.delete(idx);
        fillWindow();
        currentSnapshot = await p;
      } else {
        currentSnapshot = upstream.parseSnapshotInline(commit.sha);
      }

      const { volumes, is_baseline, diff, deleted_blocks, prevUnitMap } = diffSnapshots(
        parentSnapshot,
        currentSnapshot,
      );

      for (const [unitId, prevId] of prevUnitMap) {
        store.lineage.link(unitId, prevId);
      }
      for (const [, unit] of currentSnapshot.units) {
        store.persistExtractedStub(unit);
      }

      const tagInfo = tagMap.get(commit.sha) ?? { ratified_tag: null, draft_tags: [] };
      const hydratedSnapshot: HydratedSnapshot = {
        sha: commit.sha,
        parent_sha: parentSha,
        is_baseline,
        date: commit.date,
        title: commit.title,
        ratified_tag: tagInfo.ratified_tag,
        draft_tags: tagInfo.draft_tags,
        diff,
        deleted_blocks,
        volumes,
      };
      writeHydratedSnapshot(
        store.dataDir,
        hydratedSnapshot,
        store.writtenChapterHashes,
        store.chapterCache,
      );
      store.recordHydratedSnapshot(hydratedSnapshot);

      manifestIndex.commits.push({
        sha: commit.sha,
        parent_sha: parentSha,
        is_baseline,
        date: commit.date,
        title: commit.title,
        ratified_tag: tagInfo.ratified_tag,
        draft_tags: tagInfo.draft_tags,
        diff,
      });
      manifestIndex.last_synced_sha = commit.sha;
      manifestIndex.known_tags = remote.knownTags;
      indexDirty = true;

      parentSnapshot = currentSnapshot;
      parentSha = commit.sha;
      processedCommits++;
      commitBar.update(processedCommits, `${commit.sha.slice(0, 8)} ${commit.title}`);
    }
    commitBar.done();

    // If HEAD wasn't among processed commits (e.g. only non-spec commits), still record HEAD as last_synced_sha.
    if (manifestIndex.last_synced_sha !== remote.headSha) {
      manifestIndex.last_synced_sha = remote.headSha;
      manifestIndex.known_tags = remote.knownTags;
      indexDirty = true;
    }
  } catch (err) {
    commitBar.clear();
    throw err;
  } finally {
    if (indexDirty) {
      writeManifestIndex(store.dataDir, manifestIndex);
    }
  }

  return processedCommits;
}
