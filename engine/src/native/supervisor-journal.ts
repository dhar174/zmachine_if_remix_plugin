import { readFileSync, readlinkSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { z } from "zod";

const processIdentity = z.strictObject({
  pid: z.int().positive(), start: z.string().regex(/^\d+$/u), boot: z.string().min(1), namespace: z.string().min(1),
});
export type ProcessIdentity = z.infer<typeof processIdentity>;
const row = z.object({
  lease: z.string().regex(/^[a-f0-9]{32}$/u), digest: z.string().regex(/^[a-f0-9]{64}$/u),
  claim_digest: z.string().regex(/^[a-f0-9]{64}$/u), image: z.string().regex(/^sha256:[a-f0-9]{64}$/u),
  owner: z.string(), recovery: z.string().nullable(), token: z.string().nullable(),
  container: z.string().regex(/^[a-f0-9]{64}$/u).nullable(),
  state: z.enum(["intent", "running", "removing", "reaped"]), confirmed: z.union([z.literal(0), z.literal(1)]),
});
export type JournalRow = z.infer<typeof row>;

function startTime(stat: string): string {
  const closing = stat.lastIndexOf(")");
  if (closing < 0) throw new Error("Cannot read process identity.");
  const start = stat.slice(closing + 1).trim().split(/\s+/u)[19];
  if (!start || !/^\d+$/u.test(start)) throw new Error("Cannot read process start time.");
  return start;
}

export function currentProcessIdentity(): ProcessIdentity {
  const self = readFileSync("/proc/self/stat", "utf8");
  if (Number(self.slice(0, self.indexOf(" "))) !== process.pid) throw new Error("Process namespace does not match procfs.");
  return processIdentity.parse({ pid: process.pid, start: startTime(self),
    boot: readFileSync("/proc/sys/kernel/random/boot_id", "utf8").trim(),
    namespace: readlinkSync("/proc/self/ns/pid") });
}

/** True only after the old process is known unable to act in this namespace. */
export function processGone(old: ProcessIdentity, current: ProcessIdentity): boolean {
  try { if (JSON.stringify(currentProcessIdentity()) !== JSON.stringify(current)) return false; }
  catch { return false; }
  if (old.boot !== current.boot) return true;
  if (old.namespace !== current.namespace) return false;
  try {
    const stat = readFileSync(`/proc/${old.pid}/stat`, "utf8");
    return startTime(stat) !== old.start;
  } catch (error) {
    if (!(error instanceof Error) || !("code" in error) || error.code !== "ENOENT") return false;
    try { process.kill(old.pid, 0); return false; }
    catch (failure) { return failure instanceof Error && "code" in failure && failure.code === "ESRCH"; }
  }
}

/** Durable intent precedes Docker creation; recovery claims are atomic and fenced. */
export class SupervisorJournal {
  private readonly db: DatabaseSync;
  private readonly self: ProcessIdentity;
  private readonly isGone: (identity: ProcessIdentity, self: ProcessIdentity) => boolean;

  constructor(path: string, identity: ProcessIdentity = currentProcessIdentity(),
    isGone: (identity: ProcessIdentity, self: ProcessIdentity) => boolean = processGone) {
    this.self = processIdentity.parse(identity);
    this.isGone = isGone;
    this.db = new DatabaseSync(path);
    try {
      this.db.exec("PRAGMA busy_timeout=1000; PRAGMA journal_mode=DELETE; PRAGMA synchronous=FULL; PRAGMA secure_delete=ON");
      if (this.db.prepare("PRAGMA journal_mode").get()?.journal_mode !== "delete" ||
          this.db.prepare("PRAGMA synchronous").get()?.synchronous !== 2) throw new Error("Unsupported supervisor journal settings.");
      this.db.exec(`CREATE TABLE IF NOT EXISTS launches (
        lease TEXT PRIMARY KEY, digest TEXT NOT NULL, claim_digest TEXT NOT NULL, image TEXT NOT NULL,
        owner TEXT NOT NULL, recovery TEXT, token TEXT, container TEXT,
        state TEXT NOT NULL CHECK(state IN ('intent','running','removing','reaped')),
        confirmed INTEGER NOT NULL DEFAULT 0 CHECK(confirmed IN (0,1)), created INTEGER NOT NULL
      ) STRICT`);
    } catch (error) { this.db.close(); throw error; }
  }

  close() { this.db.close(); }

  private atomic<T>(action: () => T): T {
    this.db.exec("BEGIN IMMEDIATE");
    try { const result = action(); this.db.exec("COMMIT"); return result; }
    catch (error) { if (this.db.isTransaction) this.db.exec("ROLLBACK"); throw error; }
  }

  get(lease: string): JournalRow | undefined {
    const value = this.db.prepare("SELECT * FROM launches WHERE lease=?").get(lease);
    return value ? row.parse(value) : undefined;
  }

  rows(): JournalRow[] { return this.db.prepare("SELECT * FROM launches ORDER BY created,lease").all().map((value) => row.parse(value)); }

  reserve(lease: string, digest: string, claimDigest: string, image: string): boolean {
    row.pick({ lease: true, digest: true, claim_digest: true, image: true }).parse({ lease, digest, claim_digest: claimDigest, image });
    return this.atomic(() => {
      const active = this.db.prepare("SELECT COUNT(*) AS count FROM launches WHERE state<>'reaped'").get()?.count;
      const uncertain = this.db.prepare("SELECT COUNT(*) AS count FROM launches WHERE state='reaped' AND confirmed=0").get()?.count;
      if (typeof active !== "number" || typeof uncertain !== "number" || active >= 2 || uncertain >= 1024) return false;
      this.db.prepare("INSERT INTO launches(lease,digest,claim_digest,image,owner,state,created) VALUES(?,?,?,?,?,'intent',?)")
        .run(lease, digest, claimDigest, image, JSON.stringify(this.self), Date.now());
      return true;
    });
  }

  /** Only the original owner may discard an intent that never dispatched a create. */
  releaseUnstarted(lease: string): boolean {
    return this.atomic(() => Number(this.db.prepare("DELETE FROM launches WHERE lease=? AND owner=? " +
      "AND state='intent' AND recovery IS NULL AND container IS NULL AND confirmed=0")
      .run(lease, JSON.stringify(this.self)).changes) === 1);
  }

  attach(lease: string, container: string): boolean {
    if (!/^[a-f0-9]{64}$/u.test(container)) return false;
    return this.atomic(() => Number(this.db.prepare("UPDATE launches SET container=?,confirmed=1,state='running' " +
      "WHERE lease=? AND owner=? AND recovery IS NULL AND state='intent'").run(container, lease, JSON.stringify(this.self)).changes) === 1);
  }

  beginRemoval(lease: string): boolean {
    return this.atomic(() => Number(this.db.prepare("UPDATE launches SET state='removing' WHERE lease=? AND owner=? " +
      "AND recovery IS NULL AND state IN ('intent','running')").run(lease, JSON.stringify(this.self)).changes) === 1);
  }

  claimRecovery(lease: string, token: string): boolean {
    if (!/^[a-f0-9]{32}$/u.test(token)) return false;
    return this.atomic(() => {
      const item = this.get(lease);
      if (!item || item.state === "reaped" && item.confirmed === 1) return false;
      const actor = processIdentity.parse(JSON.parse(item.recovery ?? item.owner) as unknown);
      const recheckingOwnUncertain = item.state === "reaped" && JSON.stringify(actor) === JSON.stringify(this.self);
      if (!recheckingOwnUncertain && !this.isGone(actor, this.self)) return false;
      const changed = this.db.prepare("UPDATE launches SET recovery=?,token=?,state='removing' " +
        "WHERE lease=? AND owner=? AND recovery IS ? AND token IS ? AND state=?")
        .run(JSON.stringify(this.self), token, lease, item.owner, item.recovery, item.token, item.state);
      return Number(changed.changes) === 1;
    });
  }

  private ownsRemoval(item: JournalRow | undefined, token?: string): item is JournalRow {
    if (!item || item.state !== "removing") return false;
    const self = JSON.stringify(this.self);
    return token === undefined ? item.owner === self && item.recovery === null :
      item.recovery === self && item.token === token;
  }

  /** Record a verified worker ID before removing it so a replacement can confirm cleanup. */
  recordRemovalTarget(lease: string, container: string, token?: string): boolean {
    if (!/^[a-f0-9]{64}$/u.test(container)) return false;
    return this.atomic(() => {
      const item = this.get(lease);
      if (!this.ownsRemoval(item, token) || (item.container !== null && item.container !== container)) return false;
      const changed = this.db.prepare("UPDATE launches SET container=?,confirmed=1 WHERE lease=? AND state='removing' " +
        "AND recovery IS ? AND token IS ?").run(container, lease, item.recovery, item.token);
      return Number(changed.changes) === 1;
    });
  }

  finish(lease: string, token?: string): boolean {
    return this.atomic(() => {
      const item = this.get(lease);
      if (!this.ownsRemoval(item, token)) return false;
      const changed = this.db.prepare("UPDATE launches SET state='reaped' WHERE lease=? AND state='removing' AND recovery IS ? AND token IS ?")
        .run(lease, item.recovery, item.token);
      // Confirmed creations cannot appear later under the same unique lease. Keep a bounded history.
      this.db.exec("DELETE FROM launches WHERE lease IN (SELECT lease FROM launches WHERE state='reaped' AND confirmed=1 ORDER BY created DESC,lease DESC LIMIT -1 OFFSET 1024)");
      return Number(changed.changes) === 1;
    });
  }
}
