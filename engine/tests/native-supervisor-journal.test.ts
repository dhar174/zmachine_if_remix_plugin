import assert from "node:assert/strict";
import { mkdtempSync, rmdirSync, unlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { SupervisorJournal } from "../src/native/supervisor-journal.ts";
import type { ProcessIdentity } from "../src/native/supervisor-journal.ts";

const identity = (pid: number): ProcessIdentity => ({ pid, start: String(pid), boot: "boot", namespace: "pid:[1]" });
const lease = (digit: string) => digit.repeat(32);
const digest = "d".repeat(64);
const image = "sha256:" + "f".repeat(64);
const container = "c".repeat(64);

void test("journal bounds active launches and fences competing recovery across restart", () => {
  const directory = mkdtempSync(join(tmpdir(), "zirp-101-journal-"));
  const path = join(directory, "journal.sqlite");
  const alive = new Set([1, 2, 3]);
  const gone = (actor: ProcessIdentity) => !alive.has(actor.pid);
  const original = new SupervisorJournal(path, identity(1), gone);
  const first = new SupervisorJournal(path, identity(2), gone);
  const second = new SupervisorJournal(path, identity(3), gone);
  try {
    assert.equal(original.reserve(lease("a"), digest, digest, image), true);
    assert.equal(original.reserve(lease("b"), digest, digest, image), true);
    assert.equal(original.reserve(lease("c"), digest, digest, image), false);
    assert.equal(first.releaseUnstarted(lease("b")), false);
    assert.equal(original.releaseUnstarted(lease("b")), true);
    assert.equal(first.get(lease("b")), undefined);
    assert.equal(original.reserve(lease("b"), digest, digest, image), true);
    assert.equal(original.attach(lease("a"), container), true);
    assert.equal(original.releaseUnstarted(lease("a")), false);
    assert.equal(first.claimRecovery(lease("a"), lease("1")), false);
    alive.delete(1);
    assert.equal(first.claimRecovery(lease("a"), lease("1")), true);
    assert.equal(second.claimRecovery(lease("a"), lease("2")), false);
    assert.equal(original.beginRemoval(lease("a")), false);
    assert.equal(original.finish(lease("a")), false);
    alive.delete(2);
    assert.equal(second.claimRecovery(lease("a"), lease("2")), true);
    assert.equal(first.finish(lease("a"), lease("1")), false);
    assert.equal(second.finish(lease("a"), lease("2")), true);
    assert.equal(second.get(lease("a"))?.state, "reaped");
    assert.equal(second.claimRecovery(lease("a"), lease("3")), false);
    assert.equal(second.reserve(lease("c"), digest, digest, image), true);
  } finally {
    original.close(); first.close(); second.close();
    unlinkSync(path); rmdirSync(directory);
  }
});

void test("unknown creation remains discoverable and can be rechecked after cleanup", () => {
  const directory = mkdtempSync(join(tmpdir(), "zirp-101-journal-"));
  const path = join(directory, "journal.sqlite");
  const owner = new SupervisorJournal(path, identity(1), () => true);
  const recovery = new SupervisorJournal(path, identity(2), (actor) => actor.pid === 1);
  try {
    assert.equal(owner.reserve(lease("a"), digest, digest, image), true);
    assert.equal(owner.get(lease("a"))?.container, null);
    assert.equal(recovery.claimRecovery(lease("a"), lease("1")), true);
    assert.equal(recovery.finish(lease("a"), lease("1")), true);
    assert.equal(recovery.get(lease("a"))?.confirmed, 0);
    assert.equal(recovery.claimRecovery(lease("a"), lease("2")), true);
    assert.equal(recovery.finish(lease("a"), lease("1")), false);
    assert.equal(recovery.finish(lease("a"), lease("2")), true);
    assert.equal(recovery.get(lease("a"))?.state, "reaped");
  } finally {
    owner.close(); recovery.close(); unlinkSync(path); rmdirSync(directory);
  }
});

void test("a verified late worker survives claimant loss as a confirmed removal target", () => {
  const directory = mkdtempSync(join(tmpdir(), "zirp-101-journal-"));
  const path = join(directory, "journal.sqlite");
  const alive = new Set([2, 3]);
  const gone = (actor: ProcessIdentity) => !alive.has(actor.pid);
  const owner = new SupervisorJournal(path, identity(1), gone);
  const first = new SupervisorJournal(path, identity(2), gone);
  const replacement = new SupervisorJournal(path, identity(3), gone);
  try {
    assert.equal(owner.reserve(lease("a"), digest, digest, image), true);
    assert.equal(first.claimRecovery(lease("a"), lease("1")), true);
    assert.equal(first.recordRemovalTarget(lease("a"), container, lease("2")), false);
    assert.equal(first.recordRemovalTarget(lease("a"), container, lease("1")), true);
    alive.delete(2);
    assert.equal(replacement.claimRecovery(lease("a"), lease("2")), true);
    assert.equal(replacement.get(lease("a"))?.container, container);
    assert.equal(replacement.get(lease("a"))?.confirmed, 1);
    assert.equal(replacement.recordRemovalTarget(lease("a"), digest, lease("2")), false);
    assert.equal(first.finish(lease("a"), lease("1")), false);
    assert.equal(replacement.finish(lease("a"), lease("2")), true);
    assert.equal(replacement.claimRecovery(lease("a"), lease("3")), false);
  } finally {
    owner.close(); first.close(); replacement.close(); unlinkSync(path); rmdirSync(directory);
  }
});
