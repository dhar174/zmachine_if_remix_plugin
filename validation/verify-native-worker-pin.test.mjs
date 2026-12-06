import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, rmdirSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { verifyWorkerPin } from "./verify-native-worker-pin.mjs";

const sha256 = (value) => createHash("sha256").update(value).digest("hex");
const domain = "zirp.native-worker-pin.v1\n";
const source = "1".repeat(40);
let service;
let worker;
let identity;
let workerManifest;
let otherService;
let otherWorker;
let otherImage;
const encode = (value) => Buffer.from(domain + JSON.stringify(value) + "\n");

before(() => {
  const root = mkdtempSync(join(tmpdir(), "zirp-test-worker-archive-"));
  const paths = ["service-0.tar", "worker-0.tar", "service-1.tar", "worker-1.tar"].map((name) => join(root, name));
  try {
    const program = fileURLToPath(new URL("./assemble-native-worker-image.py", import.meta.url));
    const command = spawnSync(process.platform === "win32" ? "python" : "python3", ["-c", [
      "import json, runpy, sys, tarfile",
      "from pathlib import Path",
      "tools = runpy.run_path(sys.argv[1])",
      "layer = tools['worker_layer']({'file.txt': b'synthetic'})",
      "result = []",
      "for index, rev in enumerate(sys.argv[3:]):",
      "    root = Path(sys.argv[2])",
      "    with tarfile.open(root / f'service-{index}.tar', 'w', format=tarfile.USTAR_FORMAT) as archive:",
      "        body = json.dumps({'format': 'zirp-service-files-v1', 'source_revision': rev}).encode()",
      "        tools['tar_member'](archive, 'package-files.json', body)",
      "    config = {'os': 'linux', 'architecture': 'amd64', 'config': {}, 'rootfs': {'type': 'layers', 'diff_ids': []}, 'history': []}",
      "    result.append(tools['write_image'](root / f'worker-{index}.tar', config, [layer], rev))",
      "print(json.dumps(result))",
    ].join("\n"), program, root, source, "4".repeat(40)], { encoding: "utf8", timeout: 5000, windowsHide: true });
    assert.ifError(command.error);
    assert.equal(command.status, 0, command.stderr);
    assert.equal(command.stderr, "");
    const [assembly, otherAssembly] = JSON.parse(command.stdout);
    [service, worker, otherService, otherWorker] = paths.map((path) => readFileSync(path));
    assert.equal(sha256(worker), assembly.worker_archive_sha256);
    assert.equal(sha256(otherWorker), otherAssembly.worker_archive_sha256);
    workerManifest = assembly.worker_manifest;
    otherImage = otherAssembly.worker_image;
    identity = {
      version: 1, source_revision: source, service_sha256: sha256(service), worker_sha256: sha256(worker),
      worker_image: assembly.worker_image, adapter_build: "3".repeat(64),
    };
  } finally {
    for (const path of paths) {
      try { unlinkSync(path); } catch (error) { if (error.code !== "ENOENT") throw error; }
    }
    rmdirSync(root);
  }
});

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
  const { inputs, signManifest } = prepare(t);
  assert.deepEqual(await verifyWorkerPin(inputs), {
    version: 1, image: identity.worker_image, adapter_build: identity.adapter_build,
  });
  signManifest(encode({ ...identity, worker_image: workerManifest }));
  assert.equal((await verifyWorkerPin(inputs)).image, workerManifest);
});

test("reject a correctly signed archive paired with an unrelated immutable image", async (t) => {
  const { inputs, signManifest } = prepare(t);
  signManifest(encode({ ...identity, worker_image: otherImage }));
  await assert.rejects(verifyWorkerPin(inputs), /Signed worker image is not the image described by the archive/u);
});

test("reject a correctly signed archive if an uncompressed layer differs from its descriptor", async (t) => {
  const { inputs, signManifest } = prepare(t);
  const changed = Buffer.from(worker);
  const position = changed.indexOf("synthetic");
  assert.ok(position >= 0);
  changed[position] ^= 1;
  writeFileSync(inputs.worker, changed);
  signManifest(encode({ ...identity, worker_sha256: sha256(changed) }));
  await assert.rejects(verifyWorkerPin(inputs), /Invalid canonical package archive/u);
});

test("reject a correctly signed service or worker archive from a different source revision", async (t) => {
  const { inputs, signManifest } = prepare(t);
  writeFileSync(inputs.service, otherService);
  signManifest(encode({ ...identity, service_sha256: sha256(otherService) }));
  await assert.rejects(verifyWorkerPin(inputs), /Service archive source revision differs/u);
  writeFileSync(inputs.service, service);
  writeFileSync(inputs.worker, otherWorker);
  signManifest(encode({ ...identity, worker_sha256: sha256(otherWorker), worker_image: otherImage }));
  await assert.rejects(verifyWorkerPin(inputs), /Worker archive source revision differs/u);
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
  const other = Buffer.from(worker);
  other[0] ^= 1;
  writeFileSync(inputs.worker, other);
  await assert.rejects(verifyWorkerPin(inputs), /Worker archive digest differs/u);
  writeFileSync(inputs.manifest, Buffer.alloc(4097));
  await assert.rejects(verifyWorkerPin(inputs), /Invalid signed pin input file/u);
});
