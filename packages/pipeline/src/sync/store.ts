import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import {
  ManifestIndexSchema,
  type ChapterManifest,
  type CommitIndexEntry,
  type ManifestIndex,
  type TranslatableBlockKind,
  type UnitToml,
  type UntranslatableBlockKind,
} from "@riscv-cn/schema";
import type { SnapshotInput } from "../diff/index.ts";
import { isVerbose, vlog } from "../log.ts";
import {
  collectChapterUnitIds,
  readChapterManifest,
  readHydratedSnapshot,
  readSnapshotManifestRaw,
  snapshotManifestPath,
  type HydratedSnapshot,
} from "../manifests/index.ts";
import { loadUnitsParallel, MIN_PARALLEL_ITEMS } from "../parallel/index.ts";
import type { ExtractedUnit } from "../parser/index.ts";
import { parseUnitToml, serializeUnitToml, unitRelPath } from "../toml/index.ts";
import type { ToolsTranslationPlan } from "../tools/index.ts";
import { LineageGraph } from "./lineage.ts";

export function writeManifestIndex(dataDir: string, index: ManifestIndex): void {
  const path = join(dataDir, "manifests", "index.json");
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify(ManifestIndexSchema.parse(index), null, 2)}\n`, "utf8");
}

function writeUnitToml(dataDir: string, unit: UnitToml): void {
  const fullPath = join(dataDir, unitRelPath(unit.unit_id));
  mkdirSync(dirname(fullPath), { recursive: true });
  writeFileSync(fullPath, serializeUnitToml(unit), "utf8");
}

function walkTomlFiles(dir: string): string[] {
  if (!existsSync(dir)) return [];
  const glob = new Bun.Glob("**/*.toml");
  return Array.from(glob.scanSync({ cwd: dir, onlyFiles: true }), (rel) => join(dir, rel)).sort();
}

export function isUnitTranslated(unit: UnitToml): boolean {
  return unit.translatable ? unit.status !== "untranslated" : true;
}

interface ScannedUnitsState {
  onDiskUnitIds: Set<string>;
  translatedUnitIds: Set<string>;
  stubUnitsById: Map<string, UnitToml>;
  unitCache: Map<string, UnitToml | null>;
}

async function scanUnitStates(dataDir: string, jobs: number): Promise<ScannedUnitsState> {
  const onDiskUnitIds = new Set<string>();
  const translatedUnitIds = new Set<string>();
  const stubUnitsById = new Map<string, UnitToml>();
  const unitCache = new Map<string, UnitToml | null>();
  const unitFiles = walkTomlFiles(join(dataDir, "units"));
  if (unitFiles.length === 0) {
    return { onDiskUnitIds, translatedUnitIds, stubUnitsById, unitCache };
  }
  const units = await loadUnitsParallel(unitFiles, jobs);
  for (const unit of units) {
    onDiskUnitIds.add(unit.unit_id);
    unitCache.set(unit.unit_id, unit);
    if (isUnitTranslated(unit)) {
      translatedUnitIds.add(unit.unit_id);
    } else {
      stubUnitsById.set(unit.unit_id, unit);
    }
  }
  return { onDiskUnitIds, translatedUnitIds, stubUnitsById, unitCache };
}

function scanSnapshotMetadata(
  dataDir: string,
  commits: readonly CommitIndexEntry[],
  existingUnitIds: ReadonlySet<string>,
  chapterCache: Map<string, ChapterManifest>,
  lineage: LineageGraph,
): {
  missingBySnapshot: Map<string, Set<string>>;
  allMissingIds: Set<string>;
} {
  const missingBySnapshot = new Map<string, Set<string>>();
  const allMissingIds = new Set<string>();
  const chapterUnitIdsCache = new Map<string, string[]>();

  for (const entry of commits) {
    const snapPath = snapshotManifestPath(dataDir, entry.sha);
    if (!existsSync(snapPath)) continue;
    const snap = readSnapshotManifestRaw(dataDir, entry.sha);

    let snapMissing = missingBySnapshot.get(snap.sha);
    const addMissing = (unitId: string) => {
      if (existingUnitIds.has(unitId)) return;
      if (!snapMissing) {
        snapMissing = new Set<string>();
        missingBySnapshot.set(snap.sha, snapMissing);
      }
      snapMissing.add(unitId);
      allMissingIds.add(unitId);
    };

    for (const vol of snap.volumes) {
      if (vol.title_unit_id) {
        addMissing(vol.title_unit_id);
        if (vol.title_prev_unit_id) {
          lineage.link(vol.title_unit_id, vol.title_prev_unit_id);
        }
      }
      for (const chapRef of vol.chapters) {
        let unitIds = chapterUnitIdsCache.get(chapRef.chap_hash);
        if (!unitIds) {
          const chapManifest = readChapterManifest(dataDir, chapRef.chap_hash, chapterCache);
          unitIds = collectChapterUnitIds(chapManifest);
          chapterUnitIdsCache.set(chapRef.chap_hash, unitIds);
        }
        for (const uid of unitIds) {
          addMissing(uid);
        }
      }
    }

    for (const chg of snap.changes) {
      if (chg.prev_unit_id) {
        lineage.link(chg.unit_id, chg.prev_unit_id);
      }
    }
  }

  return { missingBySnapshot, allMissingIds };
}

/**
 * Manages data-repository persistence during sync: TOML unit cache/writes,
 * missing-unit indices per snapshot & tools plan, and cross-version lineage.
 */
export class SyncStore {
  readonly chapterCache = new Map<string, ChapterManifest>();
  readonly writtenChapterHashes = new Set<string>();
  readonly lineage: LineageGraph;
  readonly onDiskUnitIds: Set<string>;
  readonly translatedUnitIds: Set<string>;
  readonly unitCache: Map<string, UnitToml | null>;
  readonly missingBySnapshot: Map<string, Set<string>>;
  readonly allMissingIds: Set<string>;
  readonly extractedUnitsById = new Map<string, ExtractedUnit>();
  readonly toolsMissingIds = new Set<string>();

  private constructor(
    readonly dataDir: string,
    unitsState: ScannedUnitsState,
    missingBySnapshot: Map<string, Set<string>>,
    allMissingIds: Set<string>,
    lineage: LineageGraph,
    chapterCache: Map<string, ChapterManifest>,
  ) {
    this.onDiskUnitIds = unitsState.onDiskUnitIds;
    this.translatedUnitIds = unitsState.translatedUnitIds;
    this.unitCache = unitsState.unitCache;
    this.missingBySnapshot = missingBySnapshot;
    this.allMissingIds = allMissingIds;
    this.lineage = lineage;
    this.chapterCache = chapterCache;

    for (const [unitId, stub] of unitsState.stubUnitsById) {
      this.extractedUnitsById.set(unitId, {
        unit_id: stub.unit_id,
        kind: stub.kind,
        translatable: stub.translatable,
        en: stub.en,
      });
    }
  }

  static async open(
    dataDir: string,
    commits: readonly CommitIndexEntry[],
    jobs: number,
  ): Promise<SyncStore> {
    const chapterCache = new Map<string, ChapterManifest>();
    const lineage = new LineageGraph();
    const unitsState = await scanUnitStates(dataDir, jobs);
    const { missingBySnapshot, allMissingIds } = scanSnapshotMetadata(
      dataDir,
      commits,
      unitsState.translatedUnitIds,
      chapterCache,
      lineage,
    );
    return new SyncStore(dataDir, unitsState, missingBySnapshot, allMissingIds, lineage, chapterCache);
  }

  registerToolsPlan(toolsPlan: ToolsTranslationPlan | null): void {
    if (!toolsPlan) return;
    for (const [unitId, unit] of toolsPlan.units) {
      if (!this.translatedUnitIds.has(unitId)) {
        this.toolsMissingIds.add(unitId);
        this.allMissingIds.add(unitId);
      }
      if (!this.extractedUnitsById.has(unitId)) {
        this.extractedUnitsById.set(unitId, unit);
      }
    }
  }

  readonly loadUnit = (unitId: string): UnitToml | null => {
    if (this.unitCache.has(unitId)) return this.unitCache.get(unitId)!;
    if (!this.onDiskUnitIds.has(unitId)) {
      this.unitCache.set(unitId, null);
      return null;
    }
    const fullPath = join(this.dataDir, unitRelPath(unitId));
    if (!existsSync(fullPath)) {
      this.unitCache.set(unitId, null);
      return null;
    }
    const parsed = parseUnitToml(readFileSync(fullPath, "utf8"));
    this.unitCache.set(unitId, parsed);
    return parsed;
  };

  saveStubUnit(unit: UnitToml): void {
    writeUnitToml(this.dataDir, unit);
    this.onDiskUnitIds.add(unit.unit_id);
    this.unitCache.set(unit.unit_id, unit);
  }

  saveTranslatedUnit(unit: UnitToml): void {
    writeUnitToml(this.dataDir, unit);
    this.onDiskUnitIds.add(unit.unit_id);
    this.translatedUnitIds.add(unit.unit_id);
    this.unitCache.set(unit.unit_id, unit);
    this.allMissingIds.delete(unit.unit_id);
  }

  persistExtractedStub(unit: ExtractedUnit): void {
    this.extractedUnitsById.set(unit.unit_id, unit);
    if (this.onDiskUnitIds.has(unit.unit_id)) return;
    if (unit.translatable) {
      if (isVerbose(3)) vlog(3, `unit ${unit.unit_id} (${unit.kind}, untranslated stub)`);
      this.saveStubUnit({
        unit_id: unit.unit_id,
        kind: unit.kind as TranslatableBlockKind,
        translatable: true,
        status: "untranslated",
        en: unit.en,
        zh: "",
      });
    } else {
      if (isVerbose(3)) vlog(3, `unit ${unit.unit_id} (${unit.kind}, non-translatable stub)`);
      this.persistNonTranslatableUnit(unit);
    }
  }

  persistNonTranslatableUnit(unit: ExtractedUnit): void {
    this.saveTranslatedUnit({
      unit_id: unit.unit_id,
      kind: unit.kind as UntranslatableBlockKind,
      translatable: false,
      en: unit.en,
    });
  }

  recordHydratedSnapshot(snap: HydratedSnapshot): void {
    let snapMissing = this.missingBySnapshot.get(snap.sha);
    const addMissing = (unitId: string) => {
      if (this.translatedUnitIds.has(unitId)) return;
      if (!snapMissing) {
        snapMissing = new Set<string>();
        this.missingBySnapshot.set(snap.sha, snapMissing);
      }
      snapMissing.add(unitId);
      this.allMissingIds.add(unitId);
    };

    for (const vol of snap.volumes) {
      if (vol.title_unit_id) {
        addMissing(vol.title_unit_id);
        if (vol.title_prev_unit_id) {
          this.lineage.link(vol.title_unit_id, vol.title_prev_unit_id);
        }
      }
      for (const chap of vol.chapters) {
        if (chap.title_unit_id) addMissing(chap.title_unit_id);
        for (const sec of chap.sections) {
          if (sec.heading_unit_id) {
            addMissing(sec.heading_unit_id);
            if (sec.heading_prev_unit_id) {
              this.lineage.link(sec.heading_unit_id, sec.heading_prev_unit_id);
            }
          }
          for (const b of sec.blocks) {
            addMissing(b.unit_id);
            if (b.prev_unit_id) {
              this.lineage.link(b.unit_id, b.prev_unit_id);
            }
          }
        }
      }
    }
  }

  async reconstructSnapshotInput(sha: string, jobs: number): Promise<SnapshotInput | null> {
    const snap = readHydratedSnapshot(this.dataDir, sha, this.chapterCache);
    const referencedIds: string[] = [];
    const seenRef = new Set<string>();
    const addRef = (unitId: string): boolean => {
      if (seenRef.has(unitId)) return true;
      if (!this.onDiskUnitIds.has(unitId)) return false;
      seenRef.add(unitId);
      referencedIds.push(unitId);
      return true;
    };

    for (const vol of snap.volumes) {
      if (vol.title_unit_id && !addRef(vol.title_unit_id)) return null;
      for (const chap of vol.chapters) {
        if (chap.title_unit_id && !addRef(chap.title_unit_id)) return null;
        for (const sec of chap.sections) {
          if (sec.heading_unit_id && !addRef(sec.heading_unit_id)) return null;
          for (const b of sec.blocks) {
            if (!addRef(b.unit_id)) return null;
          }
        }
      }
    }

    const uncachedIds = referencedIds.filter((id) => !this.unitCache.has(id));
    if (jobs > 1 && uncachedIds.length >= MIN_PARALLEL_ITEMS) {
      try {
        const loadedUnits = await loadUnitsParallel(
          uncachedIds.map((id) => join(this.dataDir, unitRelPath(id))),
          jobs,
        );
        for (const unit of loadedUnits) {
          this.unitCache.set(unit.unit_id, unit);
        }
      } catch {
        return null;
      }
    }

    const units = new Map<string, ExtractedUnit>();
    for (const unitId of referencedIds) {
      const unit = this.loadUnit(unitId);
      if (!unit) return null;
      units.set(unitId, {
        unit_id: unit.unit_id,
        kind: unit.kind,
        translatable: unit.translatable,
        en: unit.en,
      });
    }
    return { volumes: snap.volumes, units };
  }

  countPendingTranslatableUnits(): number {
    let pending = 0;
    for (const id of this.allMissingIds) {
      if (this.extractedUnitsById.get(id)?.translatable !== false) {
        pending++;
      }
    }
    return pending;
  }
}
