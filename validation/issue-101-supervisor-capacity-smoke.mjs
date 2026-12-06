// Synthetic fault injection against the supervisor's journal/admission boundary.
import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import { DockerWorkerSupervisor } from "../engine/dist/native/supervisor-docker.js";
import { payloadDigest } from "../engine/dist/native/supervisor-protocol.js";

const supervisor = await DockerWorkerSupervisor.start("/tmp/zirp-101-capacity-supervisor.sqlite");
// This test-only probe inspects private implementation state; no such control is exposed to a player.
const journal = supervisor.journal;
const image = supervisor.image;
const first = "1".repeat(32);
const second = "2".repeat(32);
const claim = "3".repeat(64);
const payload = Buffer.from(JSON.stringify({ request: { kind: "bootstrap" } }));
const digest = payloadDigest(payload);
assert.equal(journal.reserve(first, digest, claim, image), true);
assert.equal(journal.reserve(second, digest, claim, image), true);
const beforeWait = journal.rows();
const timeout = await supervisor.execute(payload, claim, AbortSignal.timeout(80));
assert.equal(timeout.kind, "timeout");
assert.deepEqual(journal.rows(), beforeWait);

const pending = supervisor.execute(payload, claim, AbortSignal.timeout(4_000));
await delay(40);
// Model an independently detected cleanup/journal fault while the request waits for a slot.
supervisor.broken = true;
assert.equal(journal.beginRemoval(first), true);
assert.equal(journal.finish(first), true);
const denied = await pending;
assert.equal(denied.kind, "unavailable");
assert.deepEqual(journal.rows().map((row) => row.lease), beforeWait.map((row) => row.lease));
assert.equal(journal.beginRemoval(second), true);
assert.equal(journal.finish(second), true);
process.stdout.write(JSON.stringify({ slot_timeout: timeout.kind, failure_while_waiting: denied.kind,
  created_after_failure: false, unconfirmed_intents_from_waiters: 0, injected_failure: true }) + "\n");
