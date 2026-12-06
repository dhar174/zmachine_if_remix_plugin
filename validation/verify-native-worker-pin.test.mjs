import assert from "node:assert/strict";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { verifyWorkerPin } from "./verify-native-worker-pin.mjs";

const sha256 = (value) => createHash("sha256").update(value).digest("hex");
const domain = "zirp.native-worker-pin.v1\n";
const service = Buffer.from("synthetic service package");
const worker = Buffer.from("synthetic worker package");
const identity = {
  version: 1, source_revision: "1".repeat(40), service_sha256: sha256(service), worker_sha256: sha256(worker),
  worker_image: "sha256:" + "2".repeat(64), adapter_build: "3".repeat(64),
};
const encode = (value) => Buffer.from(domain + JSON.stringify(value) + "\n");

function prepare(t) {
  const scratch = mkdtempSync(join(tmpdir(), "zirp-test-worker-pin-"));
  t.after(() => rmSync(scratch, { recursive: true, force: true }));
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const signer = publicKey.export({ type: "spki", format: "der" });
  const paths = Object.fromEntries(["manifest", "signature", "signer", "service", "worker"].map((name) => [name, join(scratch, name)]));
  const signManifest = (bytes) => {
    writeFileSync(paths.manifest, bytes);
    writeFileSync(paths.signature, sign(null, bytes, privateKey));
  };
  signManifest(encode(identity));
  writeFileSync(paths.signer, signer);
  writeFileSync(paths.service, service);
  writeFileSync(paths.worker, worker);
  const inputs = { ...paths, trustedSigner: sha256(signer), source: identity.source_revision };
  return { inputs, signManifest };
}

test("derive the existing pin only for the trusted signer, chosen revision and exact artifacts", async (t) => {
  const { inputs } = prepare(t);
  assert.deepEqual(await verifyWorkerPin(inputs), {
    version: 1, image: identity.worker_image, adapter_build: identity.adapter_build,
  });
});

test("reject an untrusted signer, modified signature input, or unexpected signed source", async (t) => {
  const { inputs, signManifest } = prepare(t);
  await assert.rejects(verifyWorkerPin({ ...inputs, trustedSigner: "4".repeat(64) }), /Untrusted worker pin signer/u);
  writeFileSync(inputs.manifest, encode({ ...identity, adapter_build: "4".repeat(64) }));
  await assert.rejects(verifyWorkerPin(inputs), /Invalid worker pin signature/u);
  signManifest(encode({ ...identity, source_revision: "4".repeat(40) }));
  await assert.rejects(verifyWorkerPin(inputs), /Unexpected worker pin manifest or source revision/u);
});

test("reject other signed domains and noncanonical, extra, or invalid fields", async (t) => {
  const { inputs, signManifest } = prepare(t);
  signManifest(Buffer.from(encode(identity).toString().replace(domain, "different-purpose\n")));
  await assert.rejects(verifyWorkerPin(inputs), /Unexpected worker pin signature domain/u);
  signManifest(encode({ ...identity, extra: true }));
  await assert.rejects(verifyWorkerPin(inputs), /Unexpected worker pin manifest/u);
  signManifest(encode({ ...identity, worker_image: "operator/worker:latest" }));
  await assert.rejects(verifyWorkerPin(inputs), /Unexpected worker pin manifest/u);
  signManifest(Buffer.from(encode(identity).toString().replace('"version":1', '"version":1,"version":1')));
  await assert.rejects(verifyWorkerPin(inputs), /Unexpected worker pin manifest/u);
});

test("reject changes to either archive and oversized signing input", async (t) => {
  const { inputs } = prepare(t);
  writeFileSync(inputs.service, Buffer.from("altered service"));
  await assert.rejects(verifyWorkerPin(inputs), /Service archive digest differs/u);
  writeFileSync(inputs.service, service);
  writeFileSync(inputs.worker, Buffer.from("altered worker"));
  await assert.rejects(verifyWorkerPin(inputs), /Worker archive digest differs/u);
  writeFileSync(inputs.manifest, Buffer.alloc(4097));
  await assert.rejects(verifyWorkerPin(inputs), /Invalid signed pin input file/u);
});
