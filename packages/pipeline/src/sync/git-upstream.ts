import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { SnapshotInput } from "../diff/index.ts";
import { runGit, runGitOrThrow } from "../git.ts";
import { vlog } from "../log.ts";
import { createWorkerPool, type WorkerPool } from "../parallel/index.ts";
import { FALLBACK_GLOBAL_CONFIG_ADOC, parseRepositorySnapshot } from "../parser/index.ts";
import { IMAGE_EXT_RE } from "../resources.ts";

export interface RemoteInfo {
  headSha: string | null;
  knownTags: Record<string, string>;
}

export interface CandidateCommit {
  sha: string;
  date: string;
  title: string;
  touchesSpec: boolean;
}

export function recordsEqual(a: Record<string, string>, b: Record<string, string>): boolean {
  const keysA = Object.keys(a).sort();
  const keysB = Object.keys(b).sort();
  if (keysA.length !== keysB.length) return false;
  for (let i = 0; i < keysA.length; i++) {
    if (keysA[i] !== keysB[i] || a[keysA[i]] !== b[keysB[i]]) return false;
  }
  return true;
}

function sortRecord(rec: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const key of Object.keys(rec).sort()) {
    out[key] = rec[key];
  }
  return out;
}

export function inspectRemote(upstreamUrlOrPath: string): RemoteInfo {
  const output = runGitOrThrow(["ls-remote", upstreamUrlOrPath]);
  let headSha: string | null = null;
  let mainSha: string | null = null;
  let masterSha: string | null = null;
  const rawTags = new Map<string, string>();
  const peeledTags = new Map<string, string>();
  const releaseBranches = new Map<string, string>();

  for (const line of output.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const [sha, ref] = trimmed.split(/\s+/);
    if (!sha || !ref) continue;
    if (ref === "HEAD") {
      headSha = sha;
    } else if (ref === "refs/heads/main") {
      mainSha = sha;
    } else if (ref === "refs/heads/master") {
      masterSha = sha;
    } else if (ref.startsWith("refs/heads/")) {
      const branchName = ref.slice("refs/heads/".length);
      const releaseMatch = /^v(\d{8})$/.exec(branchName);
      if (releaseMatch) {
        releaseBranches.set(releaseMatch[1], sha);
      }
    } else if (ref.startsWith("refs/remotes/")) {
      const remoteMatch = /^refs\/remotes\/[^/]+\/v(\d{8})$/.exec(ref);
      if (remoteMatch && !releaseBranches.has(remoteMatch[1])) {
        releaseBranches.set(remoteMatch[1], sha);
      }
    } else if (ref.startsWith("refs/tags/")) {
      const tagRest = ref.slice("refs/tags/".length);
      if (tagRest.endsWith("^{}")) {
        const tagName = tagRest.slice(0, -3);
        peeledTags.set(tagName, sha);
      } else {
        rawTags.set(tagRest, sha);
      }
    }
  }

  const knownTagsRaw: Record<string, string> = {};
  for (const [tag, rawSha] of rawTags) {
    if (/^\d{8}$/.test(tag) || /^riscv-isa-release-/.test(tag)) {
      knownTagsRaw[tag] = peeledTags.get(tag) ?? rawSha;
    }
  }
  for (const [version, branchSha] of releaseBranches) {
    if (!(version in knownTagsRaw)) {
      knownTagsRaw[version] = branchSha;
    }
  }

  return {
    headSha: headSha ?? mainSha ?? masterSha,
    knownTags: sortRecord(knownTagsRaw),
  };
}

export function isGitRepo(dir: string): boolean {
  const res = runGit(["rev-parse", "--is-inside-work-tree"], dir);
  return res.exitCode === 0 && res.stdout.trim() === "true";
}

export function gitCommitIfDirty(dataDir: string, message: string): boolean {
  if (!isGitRepo(dataDir)) return false;
  const status = runGitOrThrow(["status", "--porcelain"], dataDir);
  if (status.trim().length === 0) return false;
  runGitOrThrow(["add", "-A"], dataDir);
  runGitOrThrow(["commit", "-m", message], dataDir);
  return true;
}

export function resolveMainBranch(tmpRepo: string): string {
  for (const candidate of ["refs/heads/main", "refs/heads/master", "HEAD"]) {
    const check = runGit(["rev-parse", "--verify", candidate], tmpRepo);
    if (check.exitCode === 0) return candidate;
  }
  return "HEAD";
}

/**
 * Resolve ratified release refs (`YYYYMMDD` from `refs/tags/YYYYMMDD` or `refs/heads/vYYYYMMDD`)
 * onto their corresponding `--first-parent` anchor commit on the main branch.
 */
export function resolveAnchorTagEntries(
  repo: string,
  branchRef: string,
  knownTags: Record<string, string>,
): Array<{ tag: string; sha: string }> {
  const entries = Object.entries(knownTags);
  const hasRatified = entries.some(([tag]) => /^\d{8}$/.test(tag));
  if (!hasRatified) {
    return entries.map(([tag, sha]) => ({ tag, sha }));
  }

  const firstParentList = runGitOrThrow(["rev-list", "--first-parent", branchRef], repo);
  const firstParentSet = new Set(
    firstParentList
      .split("\n")
      .map((s) => s.trim())
      .filter(Boolean),
  );

  const resolveFirstParentAnchor = (sha: string): string => {
    if (firstParentSet.has(sha)) return sha;
    if (runGit(["cat-file", "-e", `${sha}^{commit}`], repo).exitCode !== 0) return sha;
    const mb = runGit(["merge-base", branchRef, sha], repo);
    if (mb.exitCode !== 0) return sha;
    const base = mb.stdout.trim();
    if (!base) return sha;
    if (firstParentSet.has(base)) return base;

    const anc = runGit(
      ["rev-list", "--first-parent", "--ancestry-path", "--reverse", `${base}..${branchRef}`],
      repo,
    );
    if (anc.exitCode !== 0) return sha;
    const firstMerge = anc.stdout
      .split("\n")
      .map((s) => s.trim())
      .find(Boolean);
    return firstMerge ?? sha;
  };

  return entries.map(([tag, sha]) => ({
    tag,
    sha: /^\d{8}$/.test(tag) ? resolveFirstParentAnchor(sha) : sha,
  }));
}

export function resolveGlobalConfigContent(upstreamUrlOrPath: string, tmpRepo: string): string {
  const localGlobalConfig = join(upstreamUrlOrPath, "docs-resources", "global-config.adoc");
  if (existsSync(localGlobalConfig)) {
    return readFileSync(localGlobalConfig, "utf8");
  }

  if (existsSync(join(tmpRepo, ".gitmodules"))) {
    runGit(
      ["-c", "protocol.file.allow=always", "submodule", "update", "--init", "--depth", "1", "docs-resources"],
      tmpRepo,
    );
    const clonedGlobalConfig = join(tmpRepo, "docs-resources", "global-config.adoc");
    if (existsSync(clonedGlobalConfig)) {
      return readFileSync(clonedGlobalConfig, "utf8");
    }
  }

  return FALLBACK_GLOBAL_CONFIG_ADOC;
}

export function ensureDocsResources(tmpRepo: string, globalConfigContent: string): void {
  const targetPath = join(tmpRepo, "docs-resources", "global-config.adoc");
  if (!existsSync(targetPath)) {
    mkdirSync(dirname(targetPath), { recursive: true });
    writeFileSync(targetPath, globalConfigContent, "utf8");
  }
}

export function parseCommitCandidates(
  logOut: string,
  opts: { hasParent: boolean; baselineDate: string },
): CandidateCommit[] {
  const candidateMap = new Map<string, CandidateCommit>();
  let currentCandidate: CandidateCommit | null = null;

  for (const rawLine of logOut.split("\n")) {
    const line = rawLine.trim();
    if (!line) continue;
    if (line.startsWith("COMMIT\0")) {
      const [, sha, date, ...titleParts] = line.split("\0");
      const title = titleParts.join("\0");
      if (!sha || !date || (!opts.hasParent && date.slice(0, 10) < opts.baselineDate)) {
        currentCandidate = null;
        continue;
      }
      currentCandidate = candidateMap.get(sha) ?? {
        sha,
        date,
        title,
        touchesSpec: false,
      };
      candidateMap.set(sha, currentCandidate);
      continue;
    }
    if (
      currentCandidate &&
      (line.endsWith(".adoc") ||
        line.endsWith(".json") ||
        line.endsWith(".wavedrom") ||
        IMAGE_EXT_RE.test(line))
    ) {
      currentCandidate.touchesSpec = true;
    }
  }

  return [...candidateMap.values()];
}

export function filterSpecCommits(
  candidates: readonly CandidateCommit[],
  opts: {
    hasParent: boolean;
    remoteHeadSha: string | null;
    taggedShas: { has(sha: string): boolean };
  },
): CandidateCommit[] {
  // Keep spec-touching commits plus initial commit, HEAD, and tagged releases.
  return candidates.filter(
    (c, idx) =>
      (!opts.hasParent && idx === 0) ||
      c.sha === opts.remoteHeadSha ||
      opts.taggedShas.has(c.sha) ||
      c.touchesSpec,
  );
}

export function discoverUpstreamCommits(
  repo: string,
  rangeSpec: string,
  opts: {
    hasParent: boolean;
    baselineDate: string;
    remoteHeadSha: string | null;
    taggedShas: { has(sha: string): boolean };
  },
): { candidateCommits: CandidateCommit[]; commitsToProcess: CandidateCommit[] } {
  const logOut = runGitOrThrow(
    [
      "log",
      "--first-parent",
      "-m",
      "--root",
      "--reverse",
      "--format=COMMIT%x00%H%x00%cI%x00%s",
      "--name-only",
      rangeSpec,
    ],
    repo,
  );
  const candidateCommits = parseCommitCandidates(logOut, {
    hasParent: opts.hasParent,
    baselineDate: opts.baselineDate,
  });
  const commitsToProcess = filterSpecCommits(candidateCommits, {
    hasParent: opts.hasParent,
    remoteHeadSha: opts.remoteHeadSha,
    taggedShas: opts.taggedShas,
  });
  return { candidateCommits, commitsToProcess };
}

/** Lazily manages a temporary upstream clone, detached worktrees, and parser worker pool. */
export class UpstreamWorkspace {
  private tmpRepo: string | null = null;
  private globalConfigContent = FALLBACK_GLOBAL_CONFIG_ADOC;
  private tmpWorktreesDir: string | null = null;
  private snapshotPool: WorkerPool | null = null;
  private readonly worktreeDirs: string[] = [];

  constructor(private readonly upstreamUrlOrPath: string) {}

  ensureRepo(): string {
    if (this.tmpRepo) return this.tmpRepo;
    this.tmpRepo = mkdtempSync(join(tmpdir(), "riscv-upstream-"));
    vlog(1, `sync: cloning upstream into ${this.tmpRepo}`);
    runGitOrThrow(["clone", "--quiet", this.upstreamUrlOrPath, this.tmpRepo]);
    this.globalConfigContent = resolveGlobalConfigContent(this.upstreamUrlOrPath, this.tmpRepo);
    return this.tmpRepo;
  }

  hasActivePool(): boolean {
    return this.snapshotPool !== null;
  }

  ensureSnapshotPool(desiredWorkers: number, initialRef: string): WorkerPool {
    if (this.snapshotPool) return this.snapshotPool;
    const repo = this.ensureRepo();
    this.tmpWorktreesDir = mkdtempSync(join(tmpdir(), "riscv-worktrees-"));
    for (let i = 0; i < desiredWorkers; i++) {
      const wtDir = join(this.tmpWorktreesDir, `w${i}`);
      runGitOrThrow(
        ["worktree", "add", "--quiet", "--detach", "--no-checkout", wtDir, initialRef],
        repo,
      );
      this.worktreeDirs.push(wtDir);
    }
    this.snapshotPool = createWorkerPool(desiredWorkers);
    return this.snapshotPool;
  }

  parseSnapshotInPool(pool: WorkerPool, sha: string): Promise<SnapshotInput> {
    return pool.run<SnapshotInput>((workerIdx) => ({
      type: "parseSnapshot",
      worktreeDir: this.worktreeDirs[workerIdx],
      sha,
      globalConfigContent: this.globalConfigContent,
    }));
  }

  parseSnapshotInline(sha: string): SnapshotInput {
    const repo = this.ensureRepo();
    runGitOrThrow(["checkout", "--force", "--quiet", sha], repo);
    ensureDocsResources(repo, this.globalConfigContent);
    return parseRepositorySnapshot(repo);
  }

  async close(): Promise<void> {
    if (this.snapshotPool) {
      await this.snapshotPool.close();
      this.snapshotPool = null;
    }
    if (this.tmpWorktreesDir) {
      rmSync(this.tmpWorktreesDir, { recursive: true, force: true });
      this.tmpWorktreesDir = null;
    }
    if (this.tmpRepo) {
      rmSync(this.tmpRepo, { recursive: true, force: true });
      this.tmpRepo = null;
    }
  }
}
