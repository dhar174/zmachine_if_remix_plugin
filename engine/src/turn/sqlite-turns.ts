import { createHash, randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import { HeadExpectation, canonicalDigest, canonicalJson } from "../contracts.ts";
import type { CanonicalValue } from "../contracts.ts";
import type { AuthorityRecords, AuthorityTables } from "../auth/authority.ts";
import { DurableReceipt, Stage, TurnImage } from "./contracts.ts";
import type { Access } from "./contracts.ts";
import { redactPlayerWarnings } from "../fixture/context.ts";
import { NativeTranscript, maxTranscriptBytes } from "../fixture/read-contracts.ts";
import type { TranscriptEntry } from "../fixture/read-contracts.ts";
import { recoveryResult, restoreIntent, savedSession } from "../fixture/recovery-contracts.ts";
import type { RestoreIntent, RestoreResult, SavedSession } from "../fixture/recovery-contracts.ts";
import { publicHead, sessionRef } from "../fixture/session-contracts.ts";
import { persistedTransitionValid } from "../world/history.ts";
import { importedSession, portableBytes, portableEntry, portableHistoryLimit } from "../fixture/portable-session.ts";
import type { PortableEntry, UploadPurpose } from "../fixture/portable-session.ts";
import { storyProfileMaxBytes } from "./z5-inspector.ts";

export const branchKey = (scope: Access) => canonicalJson([scope.owner_id, scope.session_id, scope.branch_id]);
const dispositions = ["active", "cancelled", "expired", "freestyle-stopped"] as const;
const requestRow = z.object({
  envelope: z.string(), proposal: z.string().nullable(), stage: z.string().nullable(),
  claim: z.string().nullable(), committed_candidate: z.string().nullable(), committed_digest: z.string().nullable(), receipt: z.string().nullable(),
  cancelled: z.union([z.literal(0), z.literal(1), z.literal(2), z.literal(3)]),
});
const parseJson = (text: string): unknown => JSON.parse(text) as unknown;
export const activeLineageBackfillBatch = 128;
const lineage = "WITH RECURSIVE ancestry(id) AS (SELECT ? UNION SELECT l.parent FROM checkpoint_links l " +
  "JOIN ancestry a ON a.id=l.id WHERE l.parent IS NOT NULL) ";
const recoveryRow = z.object({
  digest: z.string(), intent: z.string().nullable(), approved: z.union([z.literal(0), z.literal(1)]),
  claim: z.string().nullable(), result: z.string().nullable(),
});

const isHighSurrogate = (code: number) => code >= 0xd800 && code <= 0xdbff;
const isLowSurrogate = (code: number) => code >= 0xdc00 && code <= 0xdfff;
const clampStart = (text: string, offset: number) =>
  offset > 0 && offset < text.length && isLowSurrogate(text.charCodeAt(offset)) && isHighSurrogate(text.charCodeAt(offset - 1))
    ? offset + 1 : Math.min(Math.max(offset, 0), text.length);
const safeEnd = (text: string, start: number, end: number) =>
  end > start && end < text.length && isHighSurrogate(text.charCodeAt(end - 1)) && isLowSurrogate(text.charCodeAt(end))
    ? end - 1 : Math.min(Math.max(end, start), text.length);

const boundTranscriptStrings = (items: readonly string[], maxItems: number, maxItemChars: number, maxTotalChars: number): string[] => {
  const out: string[] = [];
  let remaining = maxTotalChars;
  for (const raw of items.slice(0, maxItems)) {
    if (remaining <= 0) break;
    const limit = Math.min(maxItemChars, remaining);
    const end = safeEnd(raw, 0, Math.min(raw.length, limit));
    const piece = end < raw.length ? raw.slice(0, Math.max(0, end - 3)) + "..." : raw;
    out.push(piece);
    remaining -= piece.length;
  }
  return out;
};

export function buildTranscriptPage(
  candidates: z.infer<typeof TranscriptEntry>[],
  options: {
    limit: number; inputOffset?: number; outputOffset?: number; totalEntries: number;
    skippedMalformed?: number;
    backfill?: { inProgress: true; indexedEntries: number; minRevision: number | null } | undefined;
    moreAvailable?: { nextFromRevision: number; nextInputOffset?: number | null; nextOutputOffset?: number | null } | undefined;
  },
): z.infer<typeof NativeTranscript> {
  const limit = Math.min(Math.max(options.limit, 1), 64);
  const inputOffset = Math.max(options.inputOffset ?? 0, 0);
  const outputOffset = Math.max(options.outputOffset ?? 0, 0);
  const totalEntries = Math.max(options.totalEntries, 0);
  const skippedMalformed = Math.max(options.skippedMalformed ?? 0, 0);
  const backfill = options.backfill;
  const moreAvailable = options.moreAvailable;

  const build = (
    entries: z.infer<typeof TranscriptEntry>[],
    truncated: boolean,
    nextFromRevision: number | null,
    nextInputOffset: number | null,
    nextOutputOffset: number | null,
  ) => ({
    entries,
    truncated,
    next_from_revision: nextFromRevision,
    next_input_offset: nextInputOffset,
    next_output_offset: nextOutputOffset,
    total_entries: totalEntries,
    ...(skippedMalformed > 0 ? { skipped_malformed: skippedMalformed } : {}),
    ...(backfill ? {
      backfill_in_progress: true,
      backfill_indexed_entries: backfill.indexedEntries,
      backfill_min_revision: backfill.minRevision,
    } : {}),
  });
  const fits = (
    entries: z.infer<typeof TranscriptEntry>[],
    truncated: boolean,
    nextFromRevision: number | null,
    nextInputOffset: number | null,
    nextOutputOffset: number | null,
  ) => Buffer.byteLength(canonicalJson(build(entries, truncated, nextFromRevision, nextInputOffset, nextOutputOffset)), "utf8") <= maxTranscriptBytes;

  if (candidates.length === 0) {
    return NativeTranscript.parse(build(
      [],
      moreAvailable !== undefined,
      moreAvailable?.nextFromRevision ?? null,
      moreAvailable?.nextInputOffset ?? null,
      moreAvailable?.nextOutputOffset ?? null,
    ));
  }

  const entries: z.infer<typeof TranscriptEntry>[] = [];
  let startIndex = 0;
  const first = candidates[0]!;
  const hasMoreAfterFirst = candidates.length > 1 || moreAvailable !== undefined;
  const nextAfterFirst = candidates.length > 1 ? candidates[1]!.revision : (moreAvailable?.nextFromRevision ?? null);
  const firstFitsWhole = inputOffset === 0 && outputOffset === 0 &&
    first.native_output.length <= 64 &&
    fits([first], hasMoreAfterFirst, nextAfterFirst, null, null);

  if (firstFitsWhole) {
    entries.push(first);
    startIndex = 1;
  } else {
    const fullInput = first.input;
    const totalInputChars = fullInput === null ? 0 : fullInput.length;
    const totalOutputChars = first.native_output.reduce((sum, seg) => sum + seg.length, 0);
    const inputDone = fullInput === null || inputOffset >= totalInputChars;
    const outputDone = outputOffset >= totalOutputChars;
    if ((inputOffset > 0 || outputOffset > 0) && inputDone && outputDone) {
      return buildTranscriptPage(candidates.slice(1), {
        limit, inputOffset: 0, outputOffset: 0, totalEntries, skippedMalformed, moreAvailable,
      });
    }
    let baseEntry: z.infer<typeof TranscriptEntry> = { ...first, input: null, native_output: [] };
    let inputConsumed = totalInputChars;
    if (fullInput !== null && inputOffset < totalInputChars) {
      const safeInputStart = clampStart(fullInput, inputOffset);
      const remainingInput = fullInput.slice(safeInputStart);
      const trialEntry: z.infer<typeof TranscriptEntry> = { ...first, input: remainingInput, native_output: [], partial: true };
      if (!fits([trialEntry], true, first.revision, totalInputChars, outputOffset)) {
        let lo = safeInputStart;
        let hi = totalInputChars;
        let best = safeInputStart;
        while (lo <= hi) {
          const mid = Math.floor((lo + hi) / 2);
          const end = safeEnd(fullInput, safeInputStart, mid);
          if (end <= safeInputStart) { lo = mid + 1; continue; }
          const piece = fullInput.slice(safeInputStart, end);
          if (fits([{ ...first, input: piece, native_output: [], partial: true }], true, first.revision, end, outputOffset)) {
            best = end;
            lo = mid + 1;
          } else {
            hi = mid - 1;
          }
        }
        const sliced = fullInput.slice(safeInputStart, best);
        return NativeTranscript.parse(build(
          [{ ...first, input: sliced, native_output: [], partial: true }],
          true,
          first.revision,
          best,
          outputOffset,
        ));
      }
      baseEntry = { ...first, input: remainingInput, native_output: [], ...(inputOffset > 0 ? { partial: true } : {}) };
      inputConsumed = totalInputChars;
    } else if (inputOffset > 0 || outputOffset > 0) {
      baseEntry = { ...first, input: null, native_output: [], partial: true };
    }
    const slicedOutput: string[] = [];
    let segStart = 0;
    let consumed = outputOffset;
    let hitLimit = false;
    for (const seg of first.native_output) {
      const segEnd = segStart + seg.length;
      if (segEnd <= outputOffset) { segStart = segEnd; continue; }
      const localStart = clampStart(seg, Math.max(0, outputOffset - segStart));
      if (localStart >= seg.length) { segStart = segEnd; continue; }
      if (slicedOutput.length >= 64) { hitLimit = true; break; }
      const whole = seg.slice(localStart);
      const nextIn = fullInput !== null ? inputConsumed : null;
      if (fits([{ ...baseEntry, native_output: [...slicedOutput, whole], partial: true }], true, first.revision, nextIn, segEnd)) {
        slicedOutput.push(whole);
        consumed = segEnd;
        segStart = segEnd;
        continue;
      }
      let lo = localStart;
      let hi = seg.length;
      let best = localStart;
      while (lo <= hi) {
        const mid = Math.floor((lo + hi) / 2);
        const end = safeEnd(seg, localStart, mid);
        if (end <= localStart) { lo = mid + 1; continue; }
        const piece = seg.slice(localStart, end);
        if (fits([{ ...baseEntry, native_output: [...slicedOutput, piece], partial: true }], true, first.revision, nextIn, segStart + end)) {
          best = end;
          lo = mid + 1;
        } else {
          hi = mid - 1;
        }
      }
      if (best > localStart) {
        slicedOutput.push(seg.slice(localStart, best));
        consumed = segStart + best;
      }
      hitLimit = true;
      break;
    }
    if (hitLimit && consumed < totalOutputChars) {
      return NativeTranscript.parse(build(
        [{ ...baseEntry, native_output: slicedOutput, partial: true }],
        true,
        first.revision,
        fullInput !== null ? inputConsumed : null,
        consumed,
      ));
    }
    entries.push({ ...baseEntry, native_output: slicedOutput, ...(inputOffset > 0 || outputOffset > 0 || baseEntry.partial ? { partial: true } : {}) });
    startIndex = 1;
  }

  for (let i = startIndex; i < candidates.length; i++) {
    const candidate = candidates[i]!;
    if (entries.length >= limit) {
      return NativeTranscript.parse(build(entries, true, candidate.revision, null, null));
    }
    const moreAfter = i + 1 < candidates.length || moreAvailable !== undefined;
    const nextRev = i + 1 < candidates.length ? candidates[i + 1]!.revision : (moreAvailable?.nextFromRevision ?? null);
    if (candidate.native_output.length > 64 || !fits([...entries, candidate], moreAfter, nextRev, null, null)) {
      return NativeTranscript.parse(build(entries, true, candidate.revision, null, null));
    }
    entries.push(candidate);
  }
  return NativeTranscript.parse(build(
    entries,
    moreAvailable !== undefined,
    moreAvailable?.nextFromRevision ?? null,
    null,
    null,
  ));
}

export class SQLiteTurns {
  private readonly db: DatabaseSync;
  private readonly token = randomUUID();

  constructor(path: string) {
    this.db = new DatabaseSync(path, { enableForeignKeyConstraints: true });
    try {
      this.db.exec("PRAGMA busy_timeout=1000; PRAGMA journal_mode=DELETE; PRAGMA synchronous=FULL; PRAGMA secure_delete=ON");
      const settings = [
        ["journal_mode", "delete"], ["synchronous", 2], ["foreign_keys", 1], ["busy_timeout", 1000], ["secure_delete", 1],
      ] as const;
      for (const [name, expected] of settings) {
        if (this.db.prepare("PRAGMA " + name).get()?.[name === "busy_timeout" ? "timeout" : name] !== expected) throw new Error("Unsupported SQLite setting: " + name);
      }
      this.atomic(() => {
        const version = this.db.prepare("PRAGMA user_version").get()?.user_version;
        if (version !== 0 && version !== 1 && version !== 2 && version !== 3 && version !== 4 && version !== 5 && version !== 6 && version !== 7) throw new Error("Unsupported turn database version.");
        this.db.exec("CREATE TABLE IF NOT EXISTS coordinator (id INTEGER PRIMARY KEY CHECK(id=1), token TEXT NOT NULL) STRICT");
        this.db.exec("CREATE TABLE IF NOT EXISTS authority (area TEXT NOT NULL, key TEXT NOT NULL, value TEXT NOT NULL, PRIMARY KEY(area,key)) STRICT");
        this.db.exec("CREATE TABLE IF NOT EXISTS checkpoints (id TEXT PRIMARY KEY, digest TEXT NOT NULL, body TEXT NOT NULL, published INTEGER NOT NULL, claim TEXT) STRICT");
        this.db.exec("CREATE TABLE IF NOT EXISTS heads (branch TEXT PRIMARY KEY, checkpoint TEXT NOT NULL REFERENCES checkpoints(id)) STRICT");
        this.db.exec("CREATE TABLE IF NOT EXISTS requests (id TEXT PRIMARY KEY, envelope TEXT NOT NULL, proposal TEXT, stage TEXT, claim TEXT, receipt TEXT, cancelled INTEGER NOT NULL DEFAULT 0, checkpoint TEXT REFERENCES checkpoints(id)) STRICT");
        this.db.exec("CREATE TABLE IF NOT EXISTS events (id TEXT PRIMARY KEY, request TEXT NOT NULL REFERENCES requests(id), body TEXT NOT NULL) STRICT");
        if (version === 0 || version === 1) {
          this.db.exec("ALTER TABLE requests ADD COLUMN committed_candidate TEXT");
          this.db.exec("ALTER TABLE requests ADD COLUMN committed_digest TEXT");
        }
        this.db.exec("CREATE TABLE IF NOT EXISTS fixture_records (area TEXT NOT NULL, key TEXT NOT NULL, body TEXT NOT NULL, PRIMARY KEY(area,key)) STRICT");
        this.db.exec("CREATE TABLE IF NOT EXISTS fixture_drafts (branch TEXT PRIMARY KEY, checkpoint TEXT NOT NULL UNIQUE, digest TEXT NOT NULL, body TEXT NOT NULL) STRICT");
        if (version < 3) {
          this.db.exec(`
            CREATE TABLE checkpoint_links (
              id TEXT PRIMARY KEY REFERENCES checkpoints(id), parent TEXT REFERENCES checkpoints(id),
              generation TEXT NOT NULL, branch TEXT NOT NULL, revision INTEGER NOT NULL, origin TEXT,
              CHECK(parent IS NULL OR parent<>id)
            ) STRICT;
            CREATE INDEX checkpoint_restore_origin ON checkpoint_links(branch,generation) WHERE origin IS NOT NULL;
            CREATE INDEX turn_request_checkpoint ON requests(checkpoint);
            INSERT INTO checkpoint_links(id,parent,generation,branch,revision)
              SELECT c.id,p.id,json_extract(c.body,'$.checkpoint.generation_id'),
                json_array(json_extract(c.body,'$.checkpoint.owner_id'),json_extract(c.body,'$.checkpoint.session_id'),
                  json_extract(c.body,'$.checkpoint.branch_id')),json_extract(c.body,'$.checkpoint.revision')
              FROM checkpoints c LEFT JOIN requests r ON r.checkpoint=c.id
              LEFT JOIN checkpoints p ON p.id=json_extract(r.receipt,'$.receipt.pre_checkpoint') AND p.published=1
              WHERE c.published=1;
            CREATE TABLE saved_sessions (
              id TEXT PRIMARY KEY, branch TEXT NOT NULL, checkpoint TEXT NOT NULL REFERENCES checkpoints(id), body TEXT NOT NULL
            ) STRICT;
            CREATE TABLE recovery_requests (
              id TEXT PRIMARY KEY, digest TEXT NOT NULL, approval_id TEXT UNIQUE, intent TEXT,
              approved INTEGER NOT NULL DEFAULT 0, claim TEXT, result TEXT
            ) STRICT;
          `);
        }
        this.db.exec(
          "CREATE TABLE IF NOT EXISTS private_uploads (id TEXT PRIMARY KEY, owner TEXT NOT NULL, purpose TEXT NOT NULL, bytes BLOB NOT NULL, expires INTEGER NOT NULL) STRICT;" +
          "CREATE TABLE IF NOT EXISTS private_stories (branch TEXT PRIMARY KEY, bytes BLOB NOT NULL) STRICT;" +
          "CREATE TABLE IF NOT EXISTS private_imports (id TEXT PRIMARY KEY, branch TEXT NOT NULL, digest TEXT NOT NULL, result TEXT NOT NULL) STRICT;" +
          "CREATE TABLE IF NOT EXISTS private_downloads (id TEXT PRIMARY KEY, branch TEXT NOT NULL, save TEXT NOT NULL, expires INTEGER NOT NULL) STRICT;" +
          "CREATE TABLE IF NOT EXISTS beta_adventures (owner TEXT NOT NULL, session TEXT NOT NULL, original TEXT NOT NULL, " +
          "modified TEXT NOT NULL, upload_request TEXT NOT NULL, upload_digest TEXT NOT NULL, edit_open INTEGER NOT NULL DEFAULT 0, " +
          "PRIMARY KEY(owner,session), UNIQUE(owner,upload_request)) STRICT;" +
          "CREATE TABLE IF NOT EXISTS beta_browser_sessions (id TEXT PRIMARY KEY, owner TEXT NOT NULL, csrf TEXT NOT NULL, until INTEGER NOT NULL) STRICT;",
        );
        const duplicateCkpts = this.db.prepare(
          "SELECT checkpoint, COUNT(*) AS n FROM requests WHERE checkpoint IS NOT NULL GROUP BY checkpoint HAVING COUNT(*) > 1 LIMIT 5",
        ).all();
        if (duplicateCkpts.length > 0) {
          const details = duplicateCkpts.map((row) => `${String(row.checkpoint)} (${String(row.n)} rows)`).join(", ");
          throw new Error(`Cannot migrate turn database: duplicate non-null requests.checkpoint values found: ${details}.`);
        }
        const expectedActiveLineageCols = [
          "branch", "index_gen", "revision", "checkpoint", "is_player", "is_valid", "is_valid_player", "ord_all", "ord_player",
        ];
        const expectedActiveLineageMetaCols = [
          "branch", "index_gen", "head", "has_opening", "player_count", "all_count", "backfill_checkpoint",
          "indexed_count", "min_revision", "head_ord_all", "head_ord_player", "backfill_ord_all", "backfill_ord_player", "has_stale",
        ];
        const activeCols = new Set(this.db.prepare("PRAGMA table_info(active_lineage)").all().map((col) => String(col.name)));
        const metaCols = new Set(this.db.prepare("PRAGMA table_info(active_lineage_meta)").all().map((col) => String(col.name)));
        const activeSchemaMismatch = activeCols.size > 0 && expectedActiveLineageCols.some((name) => !activeCols.has(name));
        const metaSchemaMismatch = metaCols.size > 0 && expectedActiveLineageMetaCols.some((name) => !metaCols.has(name));
        if (version < 6 || activeSchemaMismatch || metaSchemaMismatch) {
          this.db.exec("DROP TABLE IF EXISTS active_lineage; DROP TABLE IF EXISTS active_lineage_meta;");
        }
        this.db.exec(
          "CREATE TABLE IF NOT EXISTS active_lineage (branch TEXT NOT NULL, index_gen INTEGER NOT NULL DEFAULT 1, revision INTEGER NOT NULL, checkpoint TEXT NOT NULL REFERENCES checkpoints(id), is_player INTEGER NOT NULL DEFAULT 0, is_valid INTEGER NOT NULL DEFAULT 0, is_valid_player INTEGER NOT NULL DEFAULT 0, ord_all INTEGER NOT NULL DEFAULT 0, ord_player INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(branch,index_gen,revision)) STRICT;" +
          "CREATE INDEX IF NOT EXISTS active_lineage_player ON active_lineage(branch,index_gen,is_player,revision);" +
          "CREATE INDEX IF NOT EXISTS active_lineage_checkpoint ON active_lineage(branch,index_gen,checkpoint);" +
          "CREATE TABLE IF NOT EXISTS active_lineage_meta (branch TEXT PRIMARY KEY, index_gen INTEGER NOT NULL DEFAULT 1, head TEXT NOT NULL REFERENCES checkpoints(id), has_opening INTEGER NOT NULL DEFAULT 0, player_count INTEGER NOT NULL DEFAULT 0, all_count INTEGER NOT NULL DEFAULT 0, backfill_checkpoint TEXT, indexed_count INTEGER NOT NULL DEFAULT 0, min_revision INTEGER, head_ord_all INTEGER NOT NULL DEFAULT 0, head_ord_player INTEGER NOT NULL DEFAULT 0, backfill_ord_all INTEGER NOT NULL DEFAULT 0, backfill_ord_player INTEGER NOT NULL DEFAULT 0, has_stale INTEGER NOT NULL DEFAULT 0) STRICT;" +
          "CREATE INDEX IF NOT EXISTS active_lineage_meta_stale ON active_lineage_meta(has_stale) WHERE has_stale=1;" +
          "CREATE UNIQUE INDEX IF NOT EXISTS turn_request_checkpoint_unique ON requests(checkpoint) WHERE checkpoint IS NOT NULL;" +
          "CREATE TABLE IF NOT EXISTS story_profiles (branch TEXT PRIMARY KEY REFERENCES private_stories(branch) ON DELETE CASCADE, " +
          "story_sha256 TEXT NOT NULL, analyzer_build TEXT NOT NULL, profile_version INTEGER NOT NULL, body TEXT NOT NULL, body_sha256 TEXT NOT NULL) STRICT;" +
          "PRAGMA user_version=7;",
        );
        this.db.prepare("INSERT INTO coordinator VALUES(1,?) ON CONFLICT(id) DO UPDATE SET token=excluded.token").run(this.token);
        this.db.exec("UPDATE recovery_requests SET approval_id=NULL,intent=NULL,approved=0,claim=NULL WHERE result IS NULL");
        this.db.exec("UPDATE requests SET claim=NULL WHERE receipt IS NULL");
        // Keep branch freshness and one-turn tombstones. Restart never resurrects Editor mode or permits.
        this.db.exec("UPDATE authority SET value=json_set(value,'$.mode','PLAY','$.epoch',json_extract(value,'$.epoch')+1) WHERE area='states'");
        this.db.exec("DELETE FROM authority WHERE area IN ('leases','candidates','requestCandidates')");
        this.db.exec("UPDATE requests SET stage=NULL,cancelled=2 WHERE receipt IS NULL AND cancelled=0 AND json_extract(stage,'$.editor')=1");
      }, true);
    } catch (error) {
      this.db.close();
      throw error;
    }
  }

  close(): void { this.db.close(); }

  transaction<T>(run: () => T): T { return this.atomic(run, false); }

  private atomic<T>(run: () => T, startup: boolean): T {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      if (!startup && this.db.prepare("SELECT token FROM coordinator WHERE id=1").get()?.token !== this.token) {
        throw new Error("This turn coordinator has been replaced.");
      }
      const result = run();
      this.db.exec("COMMIT");
      return result;
    } catch (error) {
      if (this.db.isTransaction) this.db.exec("ROLLBACK");
      throw error;
    }
  }

  readonly authority: AuthorityTables = <K extends keyof AuthorityRecords>(area: K) => {
    const table = {
      has: (key: string) => this.db.prepare("SELECT 1 FROM authority WHERE area=? AND key=?").get(area, key) !== undefined,
      get: (key: string) => {
        const row = this.db.prepare("SELECT value FROM authority WHERE area=? AND key=?").get(area, key);
        return typeof row?.value === "string" ? parseJson(row.value) as AuthorityRecords[K] : undefined;
      },
      set: (key: string, value: AuthorityRecords[K]) => {
        if (!this.db.isTransaction) throw new Error("Authority writes require a transaction.");
        this.db.prepare("INSERT INTO authority VALUES(?,?,?) ON CONFLICT(area,key) DO UPDATE SET value=excluded.value")
          .run(area, key, JSON.stringify(value));

      },
    };
    return table;
  };

  head(scope: Access): TurnImage | undefined {
    const row = this.db.prepare("SELECT c.body,c.digest FROM heads h JOIN checkpoints c ON h.checkpoint=c.id WHERE h.branch=? AND c.published=1")
      .get(branchKey(scope));
    if (!row) return undefined;
    const image = TurnImage.parse(parseJson(z.string().parse(row.body)));
    if (canonicalDigest(image) !== row.digest) throw new Error("Checkpoint digest mismatch.");
    return image;
  }

  private publishedImage(scope: Access, checkpointId: string): TurnImage | undefined {
    const row = this.db.prepare("SELECT body,digest FROM checkpoints WHERE id=? AND published=1").get(checkpointId);
    if (typeof row?.body !== "string") return;
    try {
      const image = TurnImage.parse(parseJson(row.body));
      if (image.checkpoint.checkpoint_id === checkpointId && branchKey(image.snapshot.head) === branchKey(scope) &&
          canonicalDigest(image) === row.digest) return image;
    } catch { return; }
  }

  /** Resolve a receipt's producing transition without walking the active lineage. */
  receiptTransition(id: string, record: DurableReceipt) {
    const receipt = record.receipt;
    const branch = branchKey(receipt);
    const row = this.db.prepare(`
      SELECT r.receipt, r.proposal, r.envelope, l.parent, p.id AS pre_published
      FROM requests r JOIN checkpoint_links l ON l.id=r.checkpoint
      LEFT JOIN checkpoints p ON p.id=? AND p.published=1
      WHERE r.id=? AND l.id=? AND l.branch=? AND l.generation=? AND l.revision=? AND l.origin IS NULL
    `).get(receipt.pre_checkpoint, id, receipt.post_checkpoint, branch, receipt.generation_id, receipt.revision);
    if (typeof row?.receipt !== "string" || record.recovery.checkpoint !== receipt.post_checkpoint) return;
    try {
      if (canonicalJson(DurableReceipt.parse(parseJson(row.receipt))) !== canonicalJson(record)) return;
      const image = this.publishedImage(receipt, receipt.post_checkpoint);
      if (!image || image.checkpoint.generation_id !== receipt.generation_id || image.checkpoint.revision !== receipt.revision ||
          image.checkpoint.policy_revision !== receipt.policy_revision) return;

      let previous: TurnImage | undefined;
      if (row.parent === null) {
        // Initial publication replaces a private draft, so it has no published parent.
        if (receipt.revision !== 1 || row.pre_published !== null) return;
      } else {
        if (row.parent !== receipt.pre_checkpoint) return;
        previous = this.publishedImage(receipt, receipt.pre_checkpoint);
        if (!previous || previous.checkpoint.generation_id !== receipt.generation_id ||
            previous.checkpoint.revision !== receipt.revision - 1) return;
      }

      const events = this.receiptEventBodies(id, receipt.event_ids);
      const durableDigest = row.envelope === "" && row.proposal === null ? undefined : z.string().parse(row.proposal ?? "");
      if (!events || !persistedTransitionValid(previous, image, events, record, durableDigest)) return;
      const priorWorld = previous?.snapshot.world;
      const worldChanged = priorWorld !== undefined && (image.snapshot.world?.events.length ?? 0) > priorWorld.events.length;
      return { image, previous, worldChanged, events };
    } catch { return; }
  }

  private receiptEventBodies(request: string, ids: readonly string[]) {
    const rows = this.db.prepare("SELECT id,body FROM events WHERE request=? LIMIT ?").all(request, ids.length + 1);
    const stored = new Map(rows.map(({ id, body }) => [id, body]));
    if (stored.size !== ids.length || new Set(ids).size !== ids.length) return;
    return ids.map((id) => z.json().parse(parseJson(z.string().parse(stored.get(id)))));
  }

  /** The published revision-zero root of a branch, when it is unique and its digest is intact. */
  initialRoot(scope: Access): TurnImage | undefined {
    const rows = this.db.prepare("SELECT c.id,c.body,c.digest FROM checkpoint_links l JOIN checkpoints c ON c.id=l.id " +
      "WHERE l.branch=? AND l.parent IS NULL AND l.origin IS NULL AND l.revision=0 AND c.published=1 LIMIT 2").all(branchKey(scope));
    const row = rows.length === 1 ? rows[0] : undefined;
    if (typeof row?.body !== "string") return undefined;
    try {
      const image = TurnImage.parse(parseJson(row.body));
      return image.checkpoint.checkpoint_id === row.id && canonicalDigest(image) === row.digest &&
        image.checkpoint.revision === 0 && image.snapshot.head.expected_revision === 0 &&
        branchKey(image.snapshot.head) === branchKey(scope) ? image : undefined;
    } catch { return undefined; }
  }

  draft(scope: Access): TurnImage | undefined {
    const row = this.db.prepare("SELECT body,digest FROM fixture_drafts WHERE branch=?").get(branchKey(scope));
    if (!row) return undefined;
    const image = TurnImage.parse(parseJson(z.string().parse(row.body)));
    if (canonicalDigest(image) !== row.digest) throw new Error("Draft digest mismatch.");
    return image;
  }

  initializeDraft(image: TurnImage): void {
    this.db.prepare("INSERT INTO fixture_drafts VALUES(?,?,?,?)")
      .run(branchKey(image.snapshot.head), image.checkpoint.checkpoint_id, canonicalDigest(image), canonicalJson(image));
  }

  fixtureRecord(area: "launch" | "session" | "source" | "compilation" | "presentation" | "play_style", key: string): unknown {
    const row = this.db.prepare("SELECT body FROM fixture_records WHERE area=? AND key=?").get(area, key);
    return typeof row?.body === "string" ? parseJson(row.body) : undefined;
  }

  saveFixtureRecord(area: "launch" | "session" | "source" | "compilation" | "presentation" | "play_style", key: string, body: CanonicalValue): void {
    this.db.prepare("INSERT INTO fixture_records VALUES(?,?,?) ON CONFLICT(area,key) DO UPDATE SET body=excluded.body")
      .run(area, key, canonicalJson(body));
  }

  fixtureReceipts(checkpoint: string, limit: number, playerOnly = false) {
    const lastDepth = 63;
    const rows = this.db.prepare(`WITH RECURSIVE recent(id,depth) AS (
      SELECT ?,0 UNION ALL SELECT l.parent,a.depth+1 FROM checkpoint_links l JOIN recent a ON a.id=l.id
      WHERE l.parent IS NOT NULL AND a.depth<?
    ), selected AS (
      SELECT a.depth,r.receipt FROM recent a JOIN requests r ON r.checkpoint=a.id
      WHERE r.receipt IS NOT NULL AND json_valid(r.receipt)
        AND (?=0 OR json_extract(r.receipt, '$.receipt.visibility')='player')
      ORDER BY a.depth LIMIT ?
    )
    SELECT s.receipt,b.scan_limited FROM (
      SELECT EXISTS(SELECT 1 FROM recent a JOIN checkpoint_links l ON l.id=a.id WHERE a.depth=? AND l.parent IS NOT NULL) AS scan_limited
    ) b LEFT JOIN selected s ON true ORDER BY s.depth`).all(checkpoint, lastDepth, Number(playerOnly), limit, lastDepth);
    const records: DurableReceipt[] = [];
    for (const { receipt } of rows) {
      if (typeof receipt !== "string") continue;
      try {
        const parsed = DurableReceipt.safeParse(parseJson(receipt));
        if (parsed.success) records.push(parsed.data);
      } catch {
        // Skip malformed stored receipts gracefully rather than failing history reads.
      }
    }
    return { records, scanLimited: rows[0]?.scan_limited === 1 };
  }

  private imageHasOpening(image: TurnImage): boolean {
    const openingSchema = z.object({ opening: z.object({ output: z.array(z.string()) }) });
    const parsed = openingSchema.safeParse(image.native);
    return parsed.success && parsed.data.opening.output.length > 0;
  }

  private classifyIndexedReceipt(rawReceipt: unknown): { hasReceipt: boolean; isPlayer: number; isValid: number; isValidPlayer: number } {
    if (typeof rawReceipt !== "string") return { hasReceipt: false, isPlayer: 0, isValid: 0, isValidPlayer: 0 };
    try {
      const parsed = DurableReceipt.safeParse(parseJson(rawReceipt));
      if (parsed.success) {
        const player = parsed.data.receipt.visibility === "player" ? 1 : 0;
        return { hasReceipt: true, isPlayer: player, isValid: 1, isValidPlayer: player };
      }
    } catch {
      // Syntactically invalid JSON falls through to malformed handling below.
    }
    // Keep both syntactically invalid JSON and schema-invalid JSON indexed as player-visible candidates
    // so player-only transcript reads still visit, skip, and account for them in skipped_malformed.
    return { hasReceipt: true, isPlayer: 1, isValid: 0, isValidPlayer: 0 };
  }

  private pruneStaleActiveLineage(branch: string, activeGen: number, maxRows = activeLineageBackfillBatch): number {
    const bound = Math.max(1, maxRows);
    const deleted = this.db.prepare(
      "DELETE FROM active_lineage WHERE rowid IN (SELECT rowid FROM active_lineage WHERE branch=? AND index_gen<? ORDER BY index_gen ASC, revision ASC LIMIT ?)",
    ).run(branch, activeGen, bound);
    const removed = Number(deleted.changes);
    if (removed < bound) {
      this.db.prepare("UPDATE active_lineage_meta SET has_stale=0 WHERE branch=? AND index_gen=?").run(branch, activeGen);
    }
    return removed;
  }

  private readActiveLineageMeta(branch: string): {
    indexGen: number; hasOpening: boolean; playerCount: number; allCount: number; backfillComplete: boolean;
    indexedCount: number; minRevision: number | null; headOrdAll: number; headOrdPlayer: number; hasStale: boolean;
  } | undefined {
    const meta = this.db.prepare(
      "SELECT index_gen,head,has_opening,player_count,all_count,backfill_checkpoint,indexed_count,min_revision,head_ord_all,head_ord_player,has_stale FROM active_lineage_meta WHERE branch=?",
    ).get(branch);
    if (!meta || typeof meta.index_gen !== "number" || typeof meta.has_opening !== "number" ||
        typeof meta.player_count !== "number" || typeof meta.all_count !== "number" ||
        typeof meta.indexed_count !== "number" || typeof meta.head_ord_all !== "number" ||
        typeof meta.head_ord_player !== "number" || typeof meta.has_stale !== "number") {
      return undefined;
    }
    return {
      indexGen: meta.index_gen,
      hasOpening: meta.has_opening === 1,
      playerCount: meta.player_count,
      allCount: meta.all_count,
      backfillComplete: meta.backfill_checkpoint === null || meta.backfill_checkpoint === undefined,
      indexedCount: meta.indexed_count,
      minRevision: typeof meta.min_revision === "number" ? meta.min_revision : null,
      headOrdAll: meta.head_ord_all,
      headOrdPlayer: meta.head_ord_player,
      hasStale: meta.has_stale === 1,
    };
  }

  private stepActiveLineageBackfill(branch: string, maxSteps = activeLineageBackfillBatch): {
    indexGen: number; hasOpening: boolean; playerCount: number; allCount: number; backfillComplete: boolean;
    indexedCount: number; minRevision: number | null; headOrdAll: number; headOrdPlayer: number; hasStale: boolean;
  } {
    const bound = Math.max(1, maxSteps);
    this.db.exec("SAVEPOINT active_lineage_backfill");
    try {
      const meta = this.db.prepare(
        "SELECT index_gen,backfill_checkpoint,backfill_ord_all,backfill_ord_player,has_stale FROM active_lineage_meta WHERE branch=?",
      ).get(branch);
      const activeGen = typeof meta?.index_gen === "number" ? meta.index_gen : 1;
      const start = typeof meta?.backfill_checkpoint === "string" ? meta.backfill_checkpoint : null;
      if (start !== null) {
        const rows = this.db.prepare(`
          WITH RECURSIVE chunk(id,parent,revision,depth) AS (
            SELECT id,parent,revision,1 FROM checkpoint_links WHERE id=?
            UNION ALL
            SELECT l.id,l.parent,l.revision,c.depth+1
            FROM checkpoint_links l JOIN chunk c ON l.id=c.parent
            WHERE c.parent IS NOT NULL AND c.depth<?
          )
          SELECT c.id,c.parent,c.revision,r.receipt
          FROM chunk c LEFT JOIN requests r ON r.checkpoint=c.id
          ORDER BY c.depth ASC
        `).all(start, bound);
        const insert = this.db.prepare(
          "INSERT OR IGNORE INTO active_lineage(branch,index_gen,revision,checkpoint,is_player,is_valid,is_valid_player,ord_all,ord_player) VALUES(?,?,?,?,?,?,?,?,?)",
        );
        let curOrdAll = typeof meta?.backfill_ord_all === "number" ? meta.backfill_ord_all : 0;
        let curOrdPlayer = typeof meta?.backfill_ord_player === "number" ? meta.backfill_ord_player : 0;
        let playerDelta = 0;
        let allDelta = 0;
        let rowsInserted = 0;
        let minRev: number | null = null;
        let lastRow: Record<string, unknown> | undefined;
        for (const row of rows) {
          const ckptId = typeof row.id === "string" ? row.id : "";
          const rev = typeof row.revision === "number" ? row.revision : 0;
          if (!ckptId) continue;
          lastRow = row;
          const classified = this.classifyIndexedReceipt(row.receipt);
          const inserted = insert.run(
            branch, activeGen, rev, ckptId, classified.isPlayer, classified.isValid, classified.isValidPlayer, curOrdAll, curOrdPlayer,
          );
          if (inserted.changes === 1) {
            allDelta += classified.isValid;
            playerDelta += classified.isValidPlayer;
            curOrdAll -= classified.isValid;
            curOrdPlayer -= classified.isValidPlayer;
            rowsInserted += 1;
            if (minRev === null || rev < minRev) minRev = rev;
          }
        }
        const nextBackfill = typeof lastRow?.parent === "string" ? lastRow.parent : null;
        if (nextBackfill === null) {
          let hasOpening = false;
          const rootId = typeof lastRow?.id === "string" ? lastRow.id : undefined;
          if (rootId) {
            const firstBody = this.db.prepare("SELECT body FROM checkpoints WHERE id=?").get(rootId);
            const parsedImg = typeof firstBody?.body === "string" ? TurnImage.safeParse(parseJson(firstBody.body)) : undefined;
            hasOpening = Boolean(parsedImg?.success && this.imageHasOpening(parsedImg.data));
          }
          this.db.prepare(
            "UPDATE active_lineage_meta SET has_opening=?,player_count=player_count+?,all_count=all_count+?,indexed_count=indexed_count+?," +
            "min_revision=CASE WHEN ? IS NULL THEN min_revision WHEN min_revision IS NULL OR ?<min_revision THEN ? ELSE min_revision END," +
            "backfill_ord_all=?,backfill_ord_player=?,backfill_checkpoint=NULL WHERE branch=?",
          ).run(Number(hasOpening), playerDelta, allDelta, rowsInserted, minRev, minRev, minRev, curOrdAll, curOrdPlayer, branch);
        } else {
          this.db.prepare(
            "UPDATE active_lineage_meta SET player_count=player_count+?,all_count=all_count+?,indexed_count=indexed_count+?," +
            "min_revision=CASE WHEN ? IS NULL THEN min_revision WHEN min_revision IS NULL OR ?<min_revision THEN ? ELSE min_revision END," +
            "backfill_ord_all=?,backfill_ord_player=?,backfill_checkpoint=? WHERE branch=?",
          ).run(playerDelta, allDelta, rowsInserted, minRev, minRev, minRev, curOrdAll, curOrdPlayer, nextBackfill, branch);
        }
      }
      if (meta?.has_stale === 1) this.pruneStaleActiveLineage(branch, activeGen, bound);
      this.db.exec("RELEASE SAVEPOINT active_lineage_backfill");
    } catch (error) {
      this.db.exec("ROLLBACK TO SAVEPOINT active_lineage_backfill");
      this.db.exec("RELEASE SAVEPOINT active_lineage_backfill");
      throw error;
    }
    return this.readActiveLineageMeta(branch) ?? {
      indexGen: 1, hasOpening: false, playerCount: 0, allCount: 0, backfillComplete: true,
      indexedCount: 0, minRevision: null, headOrdAll: 0, headOrdPlayer: 0, hasStale: false,
    };
  }

  private seedActiveLineageBackfill(branch: string, checkpoint: string, maxSteps = activeLineageBackfillBatch): {
    indexGen: number; hasOpening: boolean; playerCount: number; allCount: number; backfillComplete: boolean;
    indexedCount: number; minRevision: number | null; headOrdAll: number; headOrdPlayer: number; hasStale: boolean;
  } {
    this.db.exec("SAVEPOINT active_lineage_seed");
    try {
      const prev = this.db.prepare("SELECT index_gen FROM active_lineage_meta WHERE branch=?").get(branch);
      const prevGen = typeof prev?.index_gen === "number" ? prev.index_gen : 0;
      const nextGen = prevGen + 1;
      const hasStale = prevGen > 0 || this.db.prepare("SELECT 1 FROM active_lineage WHERE branch=? AND index_gen<? LIMIT 1").get(branch, nextGen) !== undefined ? 1 : 0;
      this.db.prepare(
        "INSERT INTO active_lineage_meta(branch,index_gen,head,has_opening,player_count,all_count,backfill_checkpoint,indexed_count,min_revision,head_ord_all,head_ord_player,backfill_ord_all,backfill_ord_player,has_stale) VALUES(?,?,?,0,0,0,?,0,NULL,0,0,0,0,?) " +
        "ON CONFLICT(branch) DO UPDATE SET index_gen=excluded.index_gen,head=excluded.head,has_opening=0,player_count=0,all_count=0,backfill_checkpoint=excluded.backfill_checkpoint,indexed_count=0,min_revision=NULL,head_ord_all=0,head_ord_player=0,backfill_ord_all=0,backfill_ord_player=0,has_stale=excluded.has_stale",
      ).run(branch, nextGen, checkpoint, checkpoint, hasStale);
      const result = this.stepActiveLineageBackfill(branch, maxSteps);
      this.db.exec("RELEASE SAVEPOINT active_lineage_seed");
      return result;
    } catch (error) {
      this.db.exec("ROLLBACK TO SAVEPOINT active_lineage_seed");
      this.db.exec("RELEASE SAVEPOINT active_lineage_seed");
      throw error;
    }
  }

  private ensureActiveLineage(branch: string, checkpoint: string): {
    indexGen: number; hasOpening: boolean; playerCount: number; allCount: number; backfillComplete: boolean;
    indexedCount: number; minRevision: number | null; headOrdAll: number; headOrdPlayer: number; hasStale: boolean;
  } | undefined {
    const headRow = this.db.prepare("SELECT checkpoint FROM heads WHERE branch=?").get(branch);
    if (headRow?.checkpoint !== checkpoint) return undefined;
    const meta = this.db.prepare(
      "SELECT index_gen,head,has_opening,player_count,all_count,backfill_checkpoint,indexed_count,min_revision,head_ord_all,head_ord_player,has_stale FROM active_lineage_meta WHERE branch=?",
    ).get(branch);
    if (meta && meta.head === checkpoint && typeof meta.index_gen === "number" && typeof meta.has_opening === "number" &&
        typeof meta.player_count === "number" && typeof meta.all_count === "number" &&
        typeof meta.indexed_count === "number" && typeof meta.head_ord_all === "number" &&
        typeof meta.head_ord_player === "number" && typeof meta.has_stale === "number") {
      if (typeof meta.backfill_checkpoint === "string") {
        return this.stepActiveLineageBackfill(branch, activeLineageBackfillBatch);
      }
      let hasStale = meta.has_stale === 1;
      if (hasStale) {
        const removed = this.pruneStaleActiveLineage(branch, meta.index_gen, activeLineageBackfillBatch);
        if (removed < activeLineageBackfillBatch) hasStale = false;
      }
      return {
        indexGen: meta.index_gen,
        hasOpening: meta.has_opening === 1,
        playerCount: meta.player_count,
        allCount: meta.all_count,
        backfillComplete: true,
        indexedCount: meta.indexed_count,
        minRevision: typeof meta.min_revision === "number" ? meta.min_revision : null,
        headOrdAll: meta.head_ord_all,
        headOrdPlayer: meta.head_ord_player,
        hasStale,
      };
    }
    return this.seedActiveLineageBackfill(branch, checkpoint, activeLineageBackfillBatch);
  }

  lineageTranscript(checkpoint: string, options: {
    fromRevision?: number; inputOffset?: number; outputOffset?: number; limit?: number; includeOpening?: boolean; playerOnly?: boolean;
  } = {}) {
    const fromRevision = options.fromRevision ?? 0;
    const inputOffset = options.inputOffset ?? 0;
    const outputOffset = options.outputOffset ?? 0;
    const limit = Math.min(Math.max(options.limit ?? 32, 1), 64);
    const includeOpening = options.includeOpening !== false;
    const playerOnly = options.playerOnly === true;
    const openingSchema = z.object({ opening: z.object({ output: z.array(z.string()) }) });
    const linkRow = this.db.prepare("SELECT branch FROM checkpoint_links WHERE id=?").get(checkpoint);
    const branch = typeof linkRow?.branch === "string" ? linkRow.branch : undefined;
    const indexedMeta = branch ? this.ensureActiveLineage(branch, checkpoint) : undefined;
    const candidates: z.infer<typeof TranscriptEntry>[] = [];
    let totalEntries = 0;
    if (indexedMeta && branch) {
      if (!indexedMeta.backfillComplete) {
        const minIndexedRevision = indexedMeta.minRevision;
        const indexedEntries = indexedMeta.indexedCount;
        if (minIndexedRevision === null || fromRevision < minIndexedRevision || (includeOpening && fromRevision === 0)) {
          return buildTranscriptPage([], {
            limit,
            inputOffset,
            outputOffset,
            totalEntries: playerOnly ? indexedMeta.playerCount : indexedMeta.allCount,
            skippedMalformed: 0,
            backfill: {
              inProgress: true,
              indexedEntries,
              minRevision: minIndexedRevision,
            },
            moreAvailable: {
              nextFromRevision: fromRevision,
              nextInputOffset: inputOffset > 0 ? inputOffset : null,
              nextOutputOffset: outputOffset > 0 ? outputOffset : null,
            },
          });
        }
      }
      if (fromRevision === 0) {
        totalEntries = (playerOnly ? indexedMeta.playerCount : indexedMeta.allCount) + (includeOpening && indexedMeta.hasOpening ? 1 : 0);
      } else {
        const firstInSlice = this.db.prepare(
          "SELECT ord_all, ord_player, is_valid, is_valid_player FROM active_lineage WHERE branch=? AND index_gen=? AND revision>=? ORDER BY revision ASC LIMIT 1",
        ).get(branch, indexedMeta.indexGen, fromRevision);
        if (firstInSlice && typeof firstInSlice.ord_all === "number" && typeof firstInSlice.ord_player === "number" &&
            typeof firstInSlice.is_valid === "number" && typeof firstInSlice.is_valid_player === "number") {
          totalEntries = Math.max(0, playerOnly
            ? indexedMeta.headOrdPlayer - firstInSlice.ord_player + firstInSlice.is_valid_player
            : indexedMeta.headOrdAll - firstInSlice.ord_all + firstInSlice.is_valid);
        } else {
          totalEntries = 0;
        }
      }
      if (includeOpening && fromRevision === 0 && indexedMeta.hasOpening) {
        const firstRow = this.db.prepare(`
          SELECT c.body FROM active_lineage al JOIN checkpoints c ON c.id=al.checkpoint
          WHERE al.branch=? AND al.index_gen=? ORDER BY al.revision ASC LIMIT 1
        `).get(branch, indexedMeta.indexGen);
        const parsedImg = typeof firstRow?.body === "string" ? TurnImage.safeParse(parseJson(firstRow.body)) : undefined;
        const parsedOpening = parsedImg?.success ? openingSchema.safeParse(parsedImg.data.native) : undefined;
        if (parsedImg?.success && parsedOpening?.success && parsedOpening.data.opening.output.length > 0) {
          candidates.push({
            revision: 0,
            generation_id: parsedImg.data.checkpoint.generation_id,
            request_id: null,
            kind: "opening",
            input: null,
            native_output: parsedOpening.data.opening.output,
            remix_events: [],
            warnings: [],
          });
        }
      }
    } else {
      const countRow = this.db.prepare(lineage + `
        SELECT COUNT(DISTINCT a.id) AS total
        FROM ancestry a JOIN checkpoint_links l ON l.id=a.id JOIN requests r ON r.checkpoint=a.id
        WHERE r.receipt IS NOT NULL AND l.revision>=? AND json_valid(r.receipt)
          AND json_extract(r.receipt, '$.version')='1.0.0' AND json_extract(r.receipt, '$.receipt.status')='COMMITTED'
          AND (?=0 OR json_extract(r.receipt, '$.receipt.visibility')='player')
      `).get(checkpoint, fromRevision, Number(playerOnly));
      totalEntries = typeof countRow?.total === "number" ? countRow.total : 0;
      if (includeOpening && fromRevision === 0) {
        const firstRow = this.db.prepare(lineage + `
          SELECT c.body FROM ancestry a JOIN checkpoint_links l ON l.id=a.id JOIN checkpoints c ON c.id=a.id
          ORDER BY l.revision ASC LIMIT 1
        `).get(checkpoint);
        const parsedImg = typeof firstRow?.body === "string" ? TurnImage.safeParse(parseJson(firstRow.body)) : undefined;
        const parsedOpening = parsedImg?.success ? openingSchema.safeParse(parsedImg.data.native) : undefined;
        if (parsedImg?.success && parsedOpening?.success && parsedOpening.data.opening.output.length > 0) {
          totalEntries += 1;
          candidates.push({
            revision: 0,
            generation_id: parsedImg.data.checkpoint.generation_id,
            request_id: null,
            kind: "opening",
            input: null,
            native_output: parsedOpening.data.opening.output,
            remix_events: [],
            warnings: [],
          });
        }
      }
    }
    const targetCandidates = limit + 1;
    const maxRowsScanned = 256;
    const seen = new Set<string>();
    let skippedMalformed = 0;
    let cursorRevision = fromRevision;
    let scanned = 0;
    let moreAvailable: { nextFromRevision: number } | undefined;
    const indexedStmt = indexedMeta && branch ? this.db.prepare(`
      SELECT al.checkpoint AS id, al.revision, r.receipt
      FROM active_lineage al JOIN requests r ON r.checkpoint=al.checkpoint
      WHERE al.branch=? AND al.index_gen=? AND al.revision>=?${playerOnly ? " AND al.is_player=1" : ""} AND r.receipt IS NOT NULL
      ORDER BY al.revision ASC LIMIT ?
    `) : undefined;
    const fallbackStmt = !indexedStmt ? this.db.prepare(lineage + `
      SELECT l.id,l.revision,r.receipt
      FROM ancestry a JOIN checkpoint_links l ON l.id=a.id JOIN requests r ON r.checkpoint=a.id
      WHERE r.receipt IS NOT NULL AND l.revision>=?
        AND (?=0 OR NOT json_valid(r.receipt) OR json_extract(r.receipt, '$.receipt.visibility') IS NULL OR json_extract(r.receipt, '$.receipt.visibility')='player')
      ORDER BY l.revision ASC LIMIT ?
    `) : undefined;
    while (candidates.length < targetCandidates && scanned < maxRowsScanned) {
      const needed = targetCandidates - candidates.length;
      const batchLimit = Math.min(Math.max(needed, 8), maxRowsScanned - scanned);
      const rows = indexedStmt && indexedMeta && branch
        ? indexedStmt.all(branch, indexedMeta.indexGen, cursorRevision, batchLimit)
        : fallbackStmt!.all(checkpoint, cursorRevision, Number(playerOnly), batchLimit);
      if (rows.length === 0) break;
      let lastRev = cursorRevision;
      for (const row of rows) {
        scanned += 1;
        const rev = typeof row.revision === "number" ? row.revision : cursorRevision;
        if (rev >= lastRev) lastRev = rev;
        const ckptId = typeof row.id === "string" ? row.id : "";
        if (ckptId && seen.has(ckptId)) continue;
        if (ckptId) seen.add(ckptId);
        if (typeof row.receipt !== "string") { skippedMalformed += 1; continue; }
        let parsedReceipt: ReturnType<typeof DurableReceipt.safeParse>;
        try {
          parsedReceipt = DurableReceipt.safeParse(parseJson(row.receipt));
        } catch {
          skippedMalformed += 1;
          continue;
        }
        if (!parsedReceipt.success) { skippedMalformed += 1; continue; }
        const record = parsedReceipt.data;
        if (record.receipt.revision < fromRevision) continue;
        if (playerOnly && record.receipt.visibility !== "player") continue;
        const input = record.input ?? null;
        const isNativeTurn = record.receipt.native_output.length > 0 || input !== null ||
          record.generic_native_advance !== undefined ||
          record.capability_ids.includes("capability:z5-line");
        const isRemixTurn = record.generic_remix !== undefined || record.bridge !== undefined || !isNativeTurn;
        const rawRemixEvents = isRemixTurn
          ? (record.receipt.event_ids.length > 0 ? record.receipt.event_ids.slice(0, 32)
            : record.generic_remix ? record.generic_remix.proposal.operations.map((op) => op.kind).slice(0, 32) : [])
          : [];
        const rawWarnings = record.receipt.warnings.slice(0, 32);
        const visibleWarnings = playerOnly ? redactPlayerWarnings(rawWarnings) : rawWarnings;
        candidates.push({
          revision: record.receipt.revision,
          generation_id: record.receipt.generation_id,
          request_id: record.receipt.request_id,
          kind: isNativeTurn ? "native" : "remix_only",
          input,
          native_output: record.receipt.native_output,
          remix_events: boundTranscriptStrings(rawRemixEvents, 32, 128, 1024),
          in_fiction_result: record.receipt.in_fiction_result,
          warnings: boundTranscriptStrings(visibleWarnings, 32, 256, 2048),
        });
        if (candidates.length >= targetCandidates) break;
      }
      cursorRevision = lastRev + 1;
      if (rows.length < batchLimit) break;
      if (candidates.length < targetCandidates && scanned >= maxRowsScanned) {
        moreAvailable = { nextFromRevision: cursorRevision };
      }
    }
    return buildTranscriptPage(candidates, { limit, inputOffset, outputOffset, totalEntries, skippedMalformed, moreAvailable });
  }

  isAncestor(checkpoint: string, historical: string): boolean {
    return this.db.prepare(lineage + "SELECT 1 FROM ancestry WHERE id=?").get(checkpoint, historical) !== undefined;
  }

  restoreOrigin(head: TurnImage["snapshot"]["head"]) {
    const row = this.db.prepare("SELECT origin FROM checkpoint_links WHERE branch=? AND generation=? AND origin IS NOT NULL")
      .get(branchKey(head), head.generation_id);
    return typeof row?.origin === "string" ? publicHead.parse(parseJson(row.origin)) : undefined;
  }

  checkpointHistoryValid(image: TurnImage): boolean {
    const { checkpoint, snapshot } = image;
    const brokenLink = this.db.prepare(lineage + `
      SELECT 1 FROM ancestry a
      LEFT JOIN checkpoint_links l ON l.id=a.id
      LEFT JOIN checkpoints c ON c.id=a.id AND c.published=1
      LEFT JOIN checkpoint_links p ON p.id=l.parent
      LEFT JOIN checkpoints prior ON prior.id=l.parent
      LEFT JOIN requests r ON r.checkpoint=a.id
      WHERE l.id IS NULL OR c.id IS NULL OR l.branch IS NOT ?
        OR (l.parent IS NOT NULL AND (p.id IS NULL OR p.revision >= l.revision
           OR (json_type(c.body, '$.snapshot.world') IS NOT json_type(prior.body, '$.snapshot.world')
             AND NOT (json_type(prior.body, '$.snapshot.world') IS NULL
               AND json_type(c.body, '$.snapshot.world') IS 'object'
               AND coalesce(json_extract(r.receipt,'$.world_proposal.operations[0].kind') IN ('bridge.author','bridge.generate'),0)))))
        OR (r.id IS NULL AND l.parent IS NOT NULL AND l.origin IS NULL)
        OR (r.id IS NOT NULL AND (r.receipt IS NULL OR
          json_extract(r.receipt,'$.receipt.post_checkpoint') IS NOT a.id OR
          (l.parent IS NOT NULL AND json_extract(r.receipt,'$.receipt.pre_checkpoint') IS NOT l.parent) OR
          (l.parent IS NULL AND l.revision<>1) OR EXISTS(
            SELECT 1 FROM json_each(r.receipt,'$.receipt.event_ids') e
            WHERE NOT EXISTS(SELECT 1 FROM events WHERE id=e.value AND request=r.id)
          )))
      LIMIT 1
    `).get(checkpoint.checkpoint_id, branchKey(snapshot.head));
    if (brokenLink) return false;
    const receipts = this.db.prepare(lineage +
      "SELECT r.receipt FROM ancestry a JOIN requests r ON r.checkpoint=a.id");
    for (const { receipt } of receipts.iterate(checkpoint.checkpoint_id)) {
      if (typeof receipt !== "string" || !DurableReceipt.safeParse(parseJson(receipt)).success) return false;
    }
    const rows = this.db.prepare(lineage + `
      SELECT c.id,c.body,c.digest,r.id AS request,r.receipt,r.proposal,r.envelope
      FROM ancestry a JOIN checkpoint_links l ON l.id=a.id JOIN checkpoints c ON c.id=a.id
      LEFT JOIN requests r ON r.checkpoint=a.id ORDER BY l.revision
    `).iterate(checkpoint.checkpoint_id);
    try {
      let previous: TurnImage | undefined;
      for (const row of rows) {
        const current = TurnImage.parse(parseJson(z.string().parse(row.body)));
        if (current.checkpoint.checkpoint_id !== row.id || canonicalDigest(current) !== row.digest) return false;
        const record = row.receipt === null ? undefined : DurableReceipt.parse(parseJson(z.string().parse(row.receipt)));
        const receipt = record?.receipt;
        const bodies = receipt ? this.receiptEventBodies(z.string().parse(row.request), receipt.event_ids) : [];
        const durableDigest = row.envelope === "" && row.proposal === null ? undefined : z.string().parse(row.proposal ?? "");
        if (!bodies || !persistedTransitionValid(previous, current, bodies, record, durableDigest)) return false;
        previous = current;
      }
      return previous?.checkpoint.checkpoint_id === checkpoint.checkpoint_id &&
        canonicalDigest(previous) === canonicalDigest(image);
    } catch { return false; }
  }

  savedSession(scope: Access, id: string): SavedSession | undefined {
    const row = this.db.prepare("SELECT body,checkpoint FROM saved_sessions WHERE id=? AND branch=?").get(id, branchKey(scope));
    if (!row || typeof row.body !== "string") return undefined;
    const saved = savedSession.safeParse(parseJson(row.body));
    return saved.success && saved.data.save_id === id && saved.data.checkpoint === row.checkpoint &&
      branchKey(saved.data.head) === branchKey(scope) ? saved.data : undefined;
  }

  savedImage(saved: SavedSession): TurnImage | undefined {
    const row = this.db.prepare("SELECT body,digest FROM checkpoints WHERE id=? AND published=1").get(saved.checkpoint);
    if (!row || typeof row.body !== "string" || row.digest !== saved.digest) return undefined;
    const parsed = TurnImage.safeParse(parseJson(row.body));
    if (!parsed.success) return undefined;
    const image = parsed.data;
    return canonicalDigest(image) === saved.digest && image.checkpoint.checkpoint_id === saved.checkpoint &&
      canonicalDigest(image.snapshot.head) === canonicalDigest(saved.head) ? image : undefined;
  }

  insertSave(saved: SavedSession): void {
    this.db.prepare("INSERT INTO saved_sessions VALUES(?,?,?,?)")
      .run(saved.save_id, branchKey(saved.head), saved.checkpoint, canonicalJson(saved));
  }

  recoveryRequest(id: string) {
    const row = this.db.prepare("SELECT digest,intent,approved,claim,result FROM recovery_requests WHERE id=?").get(id);
    if (!row) return undefined;
    const data = recoveryRow.parse(row);
    return { ...data, intent: data.intent === null ? null : restoreIntent.parse(parseJson(data.intent)),
      result: data.result === null ? null : recoveryResult.parse(parseJson(data.result)) };
  }

  restoreKey(id: string): string | undefined {
    const row = this.db.prepare("SELECT id FROM recovery_requests WHERE approval_id=? AND result IS NULL").get(id);
    return typeof row?.id === "string" ? row.id : undefined;
  }

  bindRecovery(id: string, digest: string, intent?: RestoreIntent): void {
    this.db.prepare("INSERT INTO recovery_requests(id,digest,approval_id,intent) VALUES(?,?,?,?) " +
      "ON CONFLICT(id) DO UPDATE SET approval_id=excluded.approval_id,intent=excluded.intent,approved=0")
      .run(id, digest, intent?.id ?? null, intent ? canonicalJson(intent) : null);
  }

  approveRestore(id: string): void {
    this.db.prepare("UPDATE recovery_requests SET approved=1 WHERE id=? AND result IS NULL").run(id);
  }

  claimRestore(id: string, claim: string | null): void {
    this.db.prepare("UPDATE recovery_requests SET claim=? WHERE id=? AND result IS NULL").run(claim, id);
  }

  completeRecovery(id: string, claim: string | null, result: z.infer<typeof recoveryResult>): void {
    const saved = this.db.prepare("UPDATE recovery_requests SET result=?,approval_id=NULL,intent=NULL,approved=0,claim=NULL " +
      "WHERE id=? AND claim IS ? AND result IS NULL").run(canonicalJson(result), id, claim);
    if (saved.changes !== 1) throw new Error("Recovery request claim changed.");
  }

  stageStory(owner: Access["owner_id"], id: string, purpose: UploadPurpose, story: Buffer, now: number): boolean {
    this.db.prepare("DELETE FROM private_uploads WHERE owner=? AND expires<=?").run(owner, now);
    const staged = this.db.prepare("INSERT INTO private_uploads SELECT ?,?,?,?,? WHERE " +
      "(SELECT COUNT(*) FROM private_uploads WHERE owner=?) < 8").run(id, owner, purpose, story, now + 3_600_000, owner);
    return staged.changes === 1;
  }

  pendingStory(owner: Access["owner_id"], id: string, purpose: UploadPurpose, now: number): Buffer | undefined {
    const row = this.db.prepare("SELECT bytes FROM private_uploads WHERE owner=? AND id=? AND purpose=? AND expires>?")
      .get(owner, id, purpose, now);
    return row?.bytes instanceof Uint8Array ? Buffer.from(row.bytes) : undefined;
  }

  removeUpload(owner: Access["owner_id"], id: string): boolean {
    return this.db.prepare("DELETE FROM private_uploads WHERE owner=? AND id=?").run(owner, id).changes === 1;
  }

  retainStory(scope: Access, story: Buffer): void {
    this.db.prepare("INSERT INTO private_stories VALUES(?,?)").run(branchKey(scope), story);
  }

  privateStoryKey(scope: Access): string {
    const beta = this.betaAdventure(scope);
    return branchKey(beta ? { ...scope, branch_id: beta.original } : scope);
  }

  retainedStoryFor(scope: Access): { key: string; bytes: Buffer } | undefined {
    const key = this.privateStoryKey(scope);
    const row = this.db.prepare("SELECT bytes FROM private_stories WHERE branch=?").get(key);
    return row?.bytes instanceof Uint8Array ? { key, bytes: Buffer.from(row.bytes) } : undefined;
  }

  storyFor(scope: Access): Buffer | undefined {
    return this.retainedStoryFor(scope)?.bytes;
  }

  readStoryProfile(key: string, digest: string, build: string, version: number): string | undefined {
    const row = this.db.prepare(
      "SELECT body,body_sha256 FROM story_profiles WHERE branch=? AND story_sha256=? AND analyzer_build=? AND profile_version=? " +
      "AND length(CAST(body AS BLOB))<=? AND length(CAST(body_sha256 AS BLOB))=64",
    ).get(key, digest, build, version, storyProfileMaxBytes);
    if (typeof row?.body !== "string" || createHash("sha256").update(row.body).digest("hex") !== row.body_sha256) return undefined;
    return row.body;
  }

  writeStoryProfile(key: string, bytes: Buffer, digest: string, build: string, version: number, body: string): boolean {
    if (!this.db.isTransaction) throw new Error("Story profile writes require a transaction.");
    if (Buffer.byteLength(body) > storyProfileMaxBytes || createHash("sha256").update(bytes).digest("hex") !== digest) return false;
    const digestOfBody = createHash("sha256").update(body).digest("hex");
    return this.db.prepare(
      "INSERT INTO story_profiles SELECT branch,?,?,?,?,? FROM private_stories WHERE branch=? AND bytes=? " +
      "ON CONFLICT(branch) DO UPDATE SET story_sha256=excluded.story_sha256, analyzer_build=excluded.analyzer_build, " +
      "profile_version=excluded.profile_version, body=excluded.body, body_sha256=excluded.body_sha256",
    ).run(digest, build, version, body, digestOfBody, key, bytes).changes === 1;
  }

  betaAdventure(scope: Access) {
    const row = this.db.prepare("SELECT original,modified,edit_open FROM beta_adventures WHERE owner=? AND session=? AND (original=? OR modified=?)")
      .get(scope.owner_id, scope.session_id, scope.branch_id, scope.branch_id);
    return row && z.strictObject({ original: sessionRef.shape.branch_id, modified: sessionRef.shape.branch_id, edit_open: z.union([z.literal(0), z.literal(1)]) }).parse(row);
  }

  betaUpload(owner: Access["owner_id"], request: string) {
    const row = this.db.prepare("SELECT session AS session_id, original AS branch_id, upload_digest FROM beta_adventures WHERE owner=? AND upload_request=?")
      .get(owner, request);
    return row && sessionRef.extend({ upload_digest: z.string() }).parse(row);
  }

  insertBetaAdventure(scope: Access, modified: Access["branch_id"], request: string, digest: string): void {
    this.db.prepare("INSERT INTO beta_adventures(owner,session,original,modified,upload_request,upload_digest) VALUES(?,?,?,?,?,?)")
      .run(scope.owner_id, scope.session_id, scope.branch_id, modified, request, digest);
  }

  betaBrowserSession(id: string) {
    const row = this.db.prepare("SELECT owner,csrf,until FROM beta_browser_sessions WHERE id=?").get(id);
    return row && z.strictObject({ owner: HeadExpectation.shape.owner_id, csrf: z.string(), until: z.number() }).parse(row);
  }

  addBetaBrowserSession(id: string, owner: Access["owner_id"], csrf: string, until: number, now: number): boolean {
    this.db.prepare("DELETE FROM beta_browser_sessions WHERE until<=?").run(now);
    return this.db.prepare("INSERT INTO beta_browser_sessions SELECT ?,?,?,? WHERE (SELECT COUNT(*) FROM beta_browser_sessions) < 20")
      .run(id, owner, csrf, until).changes === 1;
  }

  openBetaDraft(scope: Access): void {
    this.db.prepare("UPDATE beta_adventures SET edit_open=1 WHERE owner=? AND session=? AND modified=?")
      .run(scope.owner_id, scope.session_id, scope.branch_id);
  }

  portableHistory(image: TurnImage): PortableEntry[] | undefined {
    if (!this.checkpointHistoryValid(image)) return;
    const rows = this.db.prepare(lineage + "SELECT c.body,c.digest,l.parent,l.origin,r.id AS request,r.receipt " +
      "FROM ancestry a JOIN checkpoints c ON c.id=a.id JOIN checkpoint_links l ON l.id=a.id " +
      "LEFT JOIN requests r ON r.checkpoint=a.id ORDER BY l.revision LIMIT ?")
      .iterate(image.checkpoint.checkpoint_id, portableHistoryLimit + 1);
    const event = this.db.prepare("SELECT body FROM events WHERE request=? AND id=?");
    const history: PortableEntry[] = [];
    let bytes = 0;
    for (const row of rows) {
      const body = z.string().parse(row.body);
      bytes += Buffer.byteLength(body);
      if (history.length >= portableHistoryLimit || bytes > portableBytes) return;
      const snapshot = TurnImage.parse(parseJson(body));
      if (canonicalDigest(snapshot) !== row.digest) throw new Error("Invalid ancestral checkpoint.");
      const receipt = row.receipt === null ? null : DurableReceipt.parse(parseJson(z.string().parse(row.receipt)));
      const entry = portableEntry.parse({ image: snapshot, parent: row.parent, receipt,
        origin: row.origin === null ? null : parseJson(z.string().parse(row.origin)),
        events: receipt?.receipt.event_ids.map((id) => parseJson(z.string().parse(event.get(row.request ?? null, id)?.body))) ?? [],
      });
      bytes += Buffer.byteLength(canonicalJson({ ...entry, image: null }));
      if (bytes > portableBytes) return;
      history.push(entry);
    }
    return history;
  }

  importSession(id: string, digest: string, story: Buffer, data: {
    entries: PortableEntry[]; imported: TurnImage; parent: string; origin: RestoreResult["restored_from"];
  }): z.infer<typeof importedSession> {
    for (const { image, parent, origin, receipt, events } of data.entries) {
      this.insertCheckpoint(image, null);
      this.db.prepare("UPDATE checkpoints SET published=1 WHERE id=?").run(image.checkpoint.checkpoint_id);
      this.appendLineage(image, parent, origin);
      if (!receipt) continue;
      const { owner_id, session_id, branch_id, generation_id, request_id, event_ids } = receipt.receipt;
      const key = canonicalJson({ owner_id, session_id, branch_id, generation_id, request_id });
      this.db.prepare("INSERT INTO requests(id,envelope,receipt,checkpoint) VALUES(?,?,?,?)")
        .run(key, "", canonicalJson(receipt), image.checkpoint.checkpoint_id);
      for (const [index, eventId] of event_ids.entries()) {
        this.db.prepare("INSERT INTO events VALUES(?,?,?)").run(eventId, key, canonicalJson(events[index] ?? null));
      }
    }
    const { imported, parent, origin } = data;
    const scope = imported.snapshot.head;
    this.insertCheckpoint(imported, null);
    this.db.prepare("UPDATE checkpoints SET published=1 WHERE id=?").run(imported.checkpoint.checkpoint_id);
    this.appendLineage(imported, parent, origin);
    this.db.prepare("INSERT INTO heads VALUES(?,?)").run(branchKey(scope), imported.checkpoint.checkpoint_id);
    this.seedActiveLineageBackfill(branchKey(scope), imported.checkpoint.checkpoint_id);
    this.saveFixtureRecord("session", branchKey(scope), true);
    this.retainStory(scope, story);
    const result = importedSession.parse({ status: "IMPORTED", head: publicHead.strip().parse(scope) });
    this.db.prepare("INSERT INTO private_imports VALUES(?,?,?,?)").run(id, branchKey(scope), digest, canonicalJson(result));
    return result;
  }

  priorImport(id: string) {
    const row = this.db.prepare("SELECT digest,result FROM private_imports WHERE id=?").get(id);
    if (typeof row?.digest !== "string" || typeof row.result !== "string") return;
    return { digest: row.digest, result: importedSession.parse(parseJson(row.result)) };
  }

  issueDownload(id: string, scope: Access, save: string, now: number): boolean {
    const branch = branchKey(scope);
    this.db.prepare("DELETE FROM private_downloads WHERE branch=? AND expires<=?").run(branch, now);
    const issued = this.db.prepare("INSERT INTO private_downloads SELECT ?,?,?,? WHERE " +
      "(SELECT COUNT(*) FROM private_downloads WHERE branch=?) < 8").run(id, branch, save, now + 300_000, branch);
    return issued.changes === 1;
  }

  consumeDownload(id: string, scope: Access, save: string, now: number): boolean {
    return this.db.prepare("DELETE FROM private_downloads WHERE id=? AND branch=? AND save=? AND expires>?")
      .run(id, branchKey(scope), save, now).changes === 1;
  }

  privateSessions(owner: Access["owner_id"]): z.infer<typeof sessionRef>[] {
    return this.db.prepare("SELECT json_extract(branch,'$[1]') AS session_id, json_extract(branch,'$[2]') AS branch_id " +
      "FROM private_stories WHERE json_extract(branch,'$[0]')=? ORDER BY branch")
      .all(owner).map((row) => sessionRef.parse(row));
  }

  betaSaves(scope: Access) {
    return this.db.prepare("SELECT body FROM saved_sessions WHERE branch=? ORDER BY rowid DESC LIMIT 50").all(branchKey(scope))
      .map(({ body }) => savedSession.parse(parseJson(z.string().parse(body))));
  }

  privateSaveIds(scope: Access): string[] {
    return this.db.prepare("SELECT id FROM saved_sessions WHERE branch=? ORDER BY id").all(branchKey(scope))
      .map((row) => z.string().parse(row.id));
  }

  deletePrivateSession(scope: Access): boolean {
    const beta = this.betaAdventure(scope);
    const original = beta ? { ...scope, branch_id: beta.original } : scope;
    if (this.db.prepare("DELETE FROM private_stories WHERE branch=?").run(branchKey(original)).changes !== 1) return false;
    if (beta) {
      this.cleanPrivateBranch({ ...scope, branch_id: beta.modified });
      this.db.prepare("DELETE FROM beta_adventures WHERE owner=? AND session=?").run(scope.owner_id, scope.session_id);
    }
    this.cleanPrivateBranch(original);
    return true;
  }

  private cleanPrivateBranch(scope: Access): void {
    const branch = branchKey(scope);
    const { owner_id, session_id, branch_id } = scope;
    this.db.prepare("DELETE FROM private_downloads WHERE branch=?").run(branch);
    this.db.prepare("DELETE FROM private_imports WHERE branch=?").run(branch);
    this.db.prepare("DELETE FROM saved_sessions WHERE branch=?").run(branch);
    this.db.prepare("DELETE FROM active_lineage WHERE branch=?").run(branch);
    this.db.prepare("DELETE FROM active_lineage_meta WHERE branch=?").run(branch);
    this.db.prepare("DELETE FROM heads WHERE branch=?").run(branch);
    this.db.prepare("DELETE FROM fixture_drafts WHERE branch=?").run(branch);
    this.db.prepare("DELETE FROM recovery_requests WHERE json_extract(id,'$[1]')=? AND json_extract(id,'$[2]')=? AND json_extract(id,'$[3]')=?")
      .run(owner_id, session_id, branch_id);
    const requestScope = "json_extract(id,'$.owner_id')=? AND json_extract(id,'$.session_id')=? AND json_extract(id,'$.branch_id')=?";
    this.db.prepare("DELETE FROM events WHERE request IN (SELECT id FROM requests WHERE json_valid(id) AND " + requestScope + ")")
      .run(owner_id, session_id, branch_id);
    this.db.prepare("DELETE FROM requests WHERE json_valid(id) AND " + requestScope).run(owner_id, session_id, branch_id);
    this.db.prepare("DELETE FROM checkpoint_links WHERE branch=?").run(branch);
    this.db.prepare("DELETE FROM checkpoints WHERE json_extract(body,'$.checkpoint.owner_id')=? " +
      "AND json_extract(body,'$.checkpoint.session_id')=? AND json_extract(body,'$.checkpoint.branch_id')=?")
      .run(owner_id, session_id, branch_id);
    this.db.prepare("DELETE FROM fixture_records WHERE area='compilation' AND key IN " +
      "(SELECT key FROM fixture_records WHERE area='source' AND json_extract(body,'$.head.owner_id')=? " +
      "AND json_extract(body,'$.head.session_id')=? AND json_extract(body,'$.head.branch_id')=?)").run(owner_id, session_id, branch_id);
    this.db.prepare("DELETE FROM fixture_records WHERE (area IN ('session','presentation','play_style') AND key=?) OR (area='source' AND " +
      "json_extract(body,'$.head.owner_id')=? AND json_extract(body,'$.head.session_id')=? AND json_extract(body,'$.head.branch_id')=?)")
      .run(branch, owner_id, session_id, branch_id);
    this.db.prepare("DELETE FROM authority WHERE (area IN ('states','generations') AND key=?) " +
      "OR (area IN ('overrides','requestCandidates') AND json_valid(key) AND json_extract(key,'$[0]')=?) " +
      "OR (area IN ('leases','candidates') AND json_extract(value,'$.head.owner_id')=? " +
      "AND json_extract(value,'$.head.session_id')=? AND json_extract(value,'$.head.branch_id')=?)")
      .run(branch, branch, owner_id, session_id, branch_id);
  }

  hasCheckpoint(id: string): boolean {
    return this.db.prepare("SELECT 1 FROM checkpoints WHERE id=? UNION ALL SELECT 1 FROM fixture_drafts WHERE checkpoint=?").get(id, id) !== undefined;
  }

  initialize(image: TurnImage): void {
    this.insertCheckpoint(image, null);
    this.db.prepare("UPDATE checkpoints SET published=1 WHERE id=?").run(image.checkpoint.checkpoint_id);
    const branch = branchKey(image.snapshot.head);
    this.db.prepare("INSERT INTO heads VALUES(?,?)").run(branch, image.checkpoint.checkpoint_id);
    this.appendLineage(image, null);
    const prev = this.db.prepare("SELECT index_gen FROM active_lineage_meta WHERE branch=?").get(branch);
    const prevGen = typeof prev?.index_gen === "number" ? prev.index_gen : 0;
    const nextGen = prevGen + 1;
    const hasStale = prevGen > 0 ? 1 : 0;
    this.db.prepare("INSERT OR REPLACE INTO active_lineage(branch,index_gen,revision,checkpoint,is_player,is_valid,is_valid_player,ord_all,ord_player) VALUES(?,?,?,?,0,0,0,0,0)")
      .run(branch, nextGen, image.checkpoint.revision, image.checkpoint.checkpoint_id);
    this.db.prepare("INSERT INTO active_lineage_meta(branch,index_gen,head,has_opening,player_count,all_count,backfill_checkpoint,indexed_count,min_revision,head_ord_all,head_ord_player,backfill_ord_all,backfill_ord_player,has_stale) VALUES(?,?,?,?,0,0,NULL,1,?,0,0,0,0,?) " +
      "ON CONFLICT(branch) DO UPDATE SET index_gen=excluded.index_gen,head=excluded.head,has_opening=excluded.has_opening,player_count=0,all_count=0,backfill_checkpoint=NULL,indexed_count=1,min_revision=excluded.min_revision,head_ord_all=0,head_ord_player=0,backfill_ord_all=0,backfill_ord_player=0,has_stale=excluded.has_stale")
      .run(branch, nextGen, image.checkpoint.checkpoint_id, Number(this.imageHasOpening(image)), image.checkpoint.revision, hasStale);
  }

  request(id: string) {
    const row = this.db.prepare("SELECT envelope,proposal,stage,claim,receipt,cancelled,committed_candidate,committed_digest FROM requests WHERE id=?").get(id);
    if (!row) return undefined;
    const data = requestRow.parse(row);
    const stage = data.stage === null ? null : Stage.parse(parseJson(data.stage));
    const receipt = data.receipt === null ? null : DurableReceipt.parse(parseJson(data.receipt));
    return { ...data, stage, receipt, disposition: dispositions[data.cancelled] };
  }

  bind(id: string, envelope: string, stage: Stage): void {
    this.db.prepare("INSERT INTO requests(id,envelope,proposal,stage) VALUES(?,?,?,?) ON CONFLICT(id) DO UPDATE SET stage=excluded.stage")
      .run(id, envelope, stage.handle.proposal_digest, canonicalJson(stage));
  }

  bindFreestyleStop(id: string, envelope: string): void {
    // A stopped step has a request identity but produces no candidate, event, or receipt.
    this.db.prepare("INSERT INTO requests(id,envelope,cancelled) VALUES(?,?,?) ON CONFLICT(id) DO NOTHING")
      .run(id, envelope, dispositions.indexOf("freestyle-stopped"));
  }

  claim(id: string, claim: string | null): void {
    this.db.prepare("UPDATE requests SET claim=? WHERE id=? AND receipt IS NULL").run(claim, id);
  }

  cancel(id: string, reason: "cancelled" | "expired" = "cancelled"): void {
    this.db.prepare("UPDATE requests SET cancelled=?,stage=NULL,claim=NULL WHERE id=? AND receipt IS NULL")
      .run(dispositions.indexOf(reason), id);
  }

  insertCheckpoint(image: TurnImage, claim: string | null): void {
    this.db.prepare("INSERT INTO checkpoints VALUES(?,?,?,0,?)")
      .run(image.checkpoint.checkpoint_id, canonicalDigest(image), canonicalJson(image), claim);
  }

  publish(id: string, claim: string, old: TurnImage, image: TurnImage, receipt: DurableReceipt,
    events: readonly CanonicalValue[], stage: Stage, draft: boolean): void {
    const value = this.markPublished(image, claim);
    const branch = branchKey(old.snapshot.head);
    let head;
    if (draft) {
      const removed = this.db.prepare("DELETE FROM fixture_drafts WHERE branch=? AND checkpoint=?")
        .run(branch, old.checkpoint.checkpoint_id);
      if (removed.changes !== 1) throw new Error("Draft base changed.");
      head = this.db.prepare("INSERT INTO heads VALUES(?,?)").run(branch, value);
    } else {
      head = this.db.prepare("UPDATE heads SET checkpoint=? WHERE branch=? AND checkpoint=?")
        .run(value, branch, old.checkpoint.checkpoint_id);
    }
    if (head.changes !== 1) throw new Error("Committed head changed.");
    this.appendLineage(image, draft ? null : old.checkpoint.checkpoint_id);
    for (const [index, event] of events.entries()) {
      const eventId = receipt.receipt.event_ids[index];
      if (!eventId) throw new Error("Missing event ID.");
      this.db.prepare("INSERT INTO events VALUES(?,?,?)").run(eventId, id, canonicalJson(event));
    }
    const saved = this.db.prepare("UPDATE requests SET receipt=?,checkpoint=?,committed_candidate=?,committed_digest=?,claim=NULL,stage=NULL WHERE id=? AND claim=? AND receipt IS NULL")
      .run(canonicalJson(receipt), value, stage.handle.candidate_id, stage.diff_digest, id, claim);
    if (saved.changes !== 1) throw new Error("Request claim changed.");
    const isPlayer = receipt.receipt.visibility === "player" ? 1 : 0;
    if (draft) {
      const prev = this.db.prepare("SELECT index_gen FROM active_lineage_meta WHERE branch=?").get(branch);
      const prevGen = typeof prev?.index_gen === "number" ? prev.index_gen : 0;
      const nextGen = prevGen + 1;
      const hasStale = prevGen > 0 ? 1 : 0;
      this.db.prepare("INSERT OR REPLACE INTO active_lineage(branch,index_gen,revision,checkpoint,is_player,is_valid,is_valid_player,ord_all,ord_player) VALUES(?,?,?,?,?,1,?,1,?)")
        .run(branch, nextGen, image.checkpoint.revision, value, isPlayer, isPlayer, isPlayer);
      this.db.prepare("INSERT INTO active_lineage_meta(branch,index_gen,head,has_opening,player_count,all_count,backfill_checkpoint,indexed_count,min_revision,head_ord_all,head_ord_player,backfill_ord_all,backfill_ord_player,has_stale) VALUES(?,?,?,?,?,1,NULL,1,?,1,?,0,0,?) " +
        "ON CONFLICT(branch) DO UPDATE SET index_gen=excluded.index_gen,head=excluded.head,has_opening=excluded.has_opening,player_count=excluded.player_count,all_count=1,backfill_checkpoint=NULL,indexed_count=1,min_revision=excluded.min_revision,head_ord_all=1,head_ord_player=excluded.head_ord_player,backfill_ord_all=0,backfill_ord_player=0,has_stale=excluded.has_stale")
        .run(branch, nextGen, value, Number(this.imageHasOpening(image)), isPlayer, image.checkpoint.revision, isPlayer, hasStale);
      if (hasStale === 1) this.pruneStaleActiveLineage(branch, nextGen, activeLineageBackfillBatch);
    } else {
      const meta = this.db.prepare("SELECT index_gen,head,head_ord_all,head_ord_player FROM active_lineage_meta WHERE branch=?").get(branch);
      if (meta && meta.head === old.checkpoint.checkpoint_id && typeof meta.index_gen === "number" &&
          typeof meta.head_ord_all === "number" && typeof meta.head_ord_player === "number") {
        const newOrdAll = meta.head_ord_all + 1;
        const newOrdPlayer = meta.head_ord_player + isPlayer;
        this.db.prepare("INSERT OR REPLACE INTO active_lineage(branch,index_gen,revision,checkpoint,is_player,is_valid,is_valid_player,ord_all,ord_player) VALUES(?,?,?,?,?,1,?,?,?)")
          .run(branch, meta.index_gen, image.checkpoint.revision, value, isPlayer, isPlayer, newOrdAll, newOrdPlayer);
        this.db.prepare(
          "UPDATE active_lineage_meta SET head=?,player_count=player_count+?,all_count=all_count+1,indexed_count=indexed_count+1," +
          "min_revision=CASE WHEN min_revision IS NULL OR ?<min_revision THEN ? ELSE min_revision END,head_ord_all=?,head_ord_player=? WHERE branch=?",
        ).run(value, isPlayer, image.checkpoint.revision, image.checkpoint.revision, newOrdAll, newOrdPlayer, branch);
      }
    }
  }

  private markPublished(image: TurnImage, claim: string): string {
    const id = image.checkpoint.checkpoint_id;
    const result = this.db.prepare("UPDATE checkpoints SET published=1,claim=NULL WHERE id=? AND claim=? AND published=0 AND digest=?")
      .run(id, claim, canonicalDigest(image));
    if (result.changes !== 1) throw new Error("Staged checkpoint is missing.");
    return id;
  }

  private appendLineage(image: TurnImage, parent: string | null, origin: RestoreResult["restored_from"] | null = null): void {
    this.db.prepare("INSERT INTO checkpoint_links(id,parent,generation,branch,revision,origin) VALUES(?,?,?,?,?,?)")
      .run(image.checkpoint.checkpoint_id, parent, image.snapshot.head.generation_id, branchKey(image.snapshot.head),
        image.checkpoint.revision, origin ? canonicalJson(origin) : null);
  }

  publishRestore(id: string, claim: string, intent: RestoreIntent, image: TurnImage, result: RestoreResult): void {
    const value = this.markPublished(image, claim);
    const branch = branchKey(image.snapshot.head);
    const head = this.db.prepare("UPDATE heads SET checkpoint=? WHERE branch=? AND checkpoint=?")
      .run(value, branch, intent.base);
    if (head.changes !== 1) throw new Error("Committed head changed.");
    this.appendLineage(image, intent.save.checkpoint, result.restored_from);
    const meta = this.db.prepare("SELECT index_gen,head,head_ord_all,head_ord_player FROM active_lineage_meta WHERE branch=?").get(branch);
    const activeGen = typeof meta?.index_gen === "number" ? meta.index_gen : undefined;
    const saveRow = activeGen !== undefined
      ? this.db.prepare("SELECT revision FROM active_lineage WHERE branch=? AND index_gen=? AND checkpoint=?").get(branch, activeGen, intent.save.checkpoint)
      : undefined;
    if (meta && meta.head === intent.base && activeGen !== undefined && typeof saveRow?.revision === "number" &&
        typeof meta.head_ord_all === "number" && typeof meta.head_ord_player === "number") {
      const abandoned = this.db.prepare(`
        SELECT is_valid, is_valid_player
        FROM active_lineage
        WHERE branch=? AND index_gen=? AND revision>?
        ORDER BY revision ASC LIMIT ?
      `).all(branch, activeGen, saveRow.revision, activeLineageBackfillBatch + 1);
      if (abandoned.length <= activeLineageBackfillBatch) {
        let allRemoved = 0;
        let playerRemoved = 0;
        for (const row of abandoned) {
          if (typeof row.is_valid === "number") allRemoved += row.is_valid;
          if (typeof row.is_valid_player === "number") playerRemoved += row.is_valid_player;
        }
        const newHeadOrdAll = meta.head_ord_all - allRemoved;
        const newHeadOrdPlayer = meta.head_ord_player - playerRemoved;
        this.db.prepare("DELETE FROM active_lineage WHERE branch=? AND index_gen=? AND revision>?").run(branch, activeGen, saveRow.revision);
        this.db.prepare("INSERT OR REPLACE INTO active_lineage(branch,index_gen,revision,checkpoint,is_player,is_valid,is_valid_player,ord_all,ord_player) VALUES(?,?,?,?,0,0,0,?,?)")
          .run(branch, activeGen, image.checkpoint.revision, value, newHeadOrdAll, newHeadOrdPlayer);
        this.db.prepare(
          "UPDATE active_lineage_meta SET head=?,player_count=MAX(0,player_count-?),all_count=MAX(0,all_count-?),indexed_count=MAX(1,indexed_count-?+1),head_ord_all=?,head_ord_player=? WHERE branch=?",
        ).run(value, playerRemoved, allRemoved, abandoned.length, newHeadOrdAll, newHeadOrdPlayer, branch);
      } else {
        this.seedActiveLineageBackfill(branch, value, activeLineageBackfillBatch);
      }
    } else {
      this.seedActiveLineageBackfill(branch, value, activeLineageBackfillBatch);
    }
    this.completeRecovery(id, claim, result);
  }

  collect(now: number): number {
    const staleBranches = this.db.prepare(
      "SELECT branch, index_gen FROM active_lineage_meta WHERE has_stale=1 LIMIT 16",
    ).all();
    let staleBudget = activeLineageBackfillBatch;
    for (const row of staleBranches) {
      if (staleBudget <= 0) break;
      if (typeof row.branch === "string" && typeof row.index_gen === "number") {
        staleBudget -= this.pruneStaleActiveLineage(row.branch, row.index_gen, staleBudget);
      }
    }
    this.db.prepare("DELETE FROM beta_browser_sessions WHERE until<=?").run(now);
    this.db.prepare("DELETE FROM private_uploads WHERE expires<=?").run(now);
    this.db.prepare("DELETE FROM private_downloads WHERE expires<=?").run(now);
    this.db.prepare("UPDATE recovery_requests SET approval_id=NULL,intent=NULL,approved=0 " +
      "WHERE result IS NULL AND claim IS NULL AND json_extract(intent,'$.expires')<=?").run(now);
    const discarded = this.db.prepare("DELETE FROM checkpoints WHERE published=0 AND (claim IS NULL OR claim NOT IN (" +
      "SELECT claim FROM requests WHERE claim IS NOT NULL UNION ALL SELECT claim FROM recovery_requests WHERE claim IS NOT NULL))")
      .run();
    this.db.prepare("UPDATE requests SET cancelled=CASE WHEN json_extract(stage,'$.editor')=1 THEN 2 ELSE cancelled END, stage=NULL WHERE claim IS NULL AND json_extract(stage,'$.handle.expires_at')<=?")
      .run(new Date(now).toISOString());
    this.db.prepare("DELETE FROM authority WHERE area IN ('leases','candidates') AND json_extract(value,'$.expires')<=?").run(now);
    this.db.exec("DELETE FROM authority WHERE area='requestCandidates' AND NOT EXISTS (SELECT 1 FROM authority AS candidate WHERE candidate.area='candidates' AND candidate.key=json_extract(authority.value,'$'))");
    return Number(discarded.changes);
  }
}

/** Synchronous atomic storage boundary for one active coordinator per database. */
export type TurnStore = Pick<SQLiteTurns, "transaction" | "close" | "authority" | "head" | "initialRoot" | "initialize" |
  "receiptTransition" | "draft" | "initializeDraft" | "fixtureRecord" | "saveFixtureRecord" | "fixtureReceipts" | "lineageTranscript" | "hasCheckpoint" | "request" | "bind" | "claim" |
  "bindFreestyleStop" | "cancel" | "insertCheckpoint" | "publish" | "collect" | "isAncestor" | "restoreOrigin" | "checkpointHistoryValid" |
  "savedSession" | "savedImage" | "insertSave" | "recoveryRequest" | "restoreKey" | "bindRecovery" | "approveRestore" |
  "claimRestore" | "completeRecovery" | "publishRestore" | "stageStory" | "pendingStory" | "removeUpload" | "retainStory" | "storyFor" |
  "privateStoryKey" | "retainedStoryFor" | "readStoryProfile" | "writeStoryProfile" |
  "betaAdventure" | "betaUpload" | "insertBetaAdventure" | "openBetaDraft" | "betaSaves" |
  "betaBrowserSession" | "addBetaBrowserSession" |
  "portableHistory" | "importSession" | "priorImport" | "issueDownload" | "consumeDownload" | "privateSessions" | "privateSaveIds" | "deletePrivateSession">;

