import { spawnSync } from "node:child_process";
import { createHash, createPublicKey, verify } from "node:crypto";
import { createReadStream, readFileSync, statSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const domain = "zirp.native-worker-pin.v1\n";
const digest = /^[a-f0-9]{64}$/u;
const sourceRevision = /^[a-f0-9]{40}$/u;
const imageIdentity = /^sha256:[a-f0-9]{64}$/u;
const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");

function readBounded(path, max) {
  const info = statSync(path);
  if (!info.isFile() || info.size > max) throw new Error("Invalid signed pin input file.");
  const bytes = readFileSync(path);
  if (bytes.length > max) throw new Error("Invalid signed pin input file.");
  return bytes;
}

async function archiveDigest(path) {
  if (!statSync(path).isFile()) throw new Error("Expected a regular package archive.");
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest("hex");
}

function signedIdentity(bytes, signature, keyBytes, trustedSigner, expectedRevision) {
  if (!digest.test(trustedSigner) || !sourceRevision.test(expectedRevision)) {
    throw new Error("Supply the independently trusted signer digest and source revision.");
  }
  const key = createPublicKey({ key: keyBytes, type: "spki", format: "der" });
  if (key.asymmetricKeyType !== "ed25519" || sha256(key.export({ type: "spki", format: "der" })) !== trustedSigner) {
    throw new Error("Untrusted worker pin signer.");
  }
  if (signature.length !== 64 || !verify(null, bytes, key, signature)) throw new Error("Invalid worker pin signature.");
  const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  if (!text.startsWith(domain)) throw new Error("Unexpected worker pin signature domain.");
  const record = JSON.parse(text.slice(domain.length));
  if (record === null || typeof record !== "object" || Array.isArray(record)) {
    throw new Error("Invalid worker pin manifest.");
  }
  const identity = {
    version: record.version,
    source_revision: record.source_revision,
    service_sha256: record.service_sha256,
    worker_sha256: record.worker_sha256,
    worker_image: record.worker_image,
    adapter_build: record.adapter_build,
  };
  if (identity.version !== 1 || identity.source_revision !== expectedRevision ||
      ![identity.service_sha256, identity.worker_sha256, identity.adapter_build].every((value) =>
        typeof value === "string" && digest.test(value)) ||
      typeof identity.worker_image !== "string" || !imageIdentity.test(identity.worker_image) ||
      !bytes.equals(Buffer.from(domain + JSON.stringify(identity) + "\n"))) {
    throw new Error("Unexpected worker pin manifest or source revision.");
  }
  return identity;
}

export async function verifyWorkerPin({ manifest, signature, signer, trustedSigner, source, service, worker }) {
  const identity = signedIdentity(readBounded(manifest, 4096), readBounded(signature, 64),
    readBounded(signer, 128), trustedSigner, source);
  if (await archiveDigest(service) !== identity.service_sha256) throw new Error("Service archive digest differs.");
  if (await archiveDigest(worker) !== identity.worker_sha256) throw new Error("Worker archive digest differs.");
  return { version: 1, image: identity.worker_image, adapter_build: identity.adapter_build };
}

function assertLocalImage(image) {
  if (process.platform !== "linux" || process.arch !== "x64") throw new Error("Use the intended Linux amd64 coordinator.");
  const result = spawnSync("/usr/bin/docker", ["--config", "/nonexistent/zirp-docker-config", "--host",
    "unix:///var/run/docker.sock", "image", "inspect", "--format", "{{.Id}} {{.Os}} {{.Architecture}}", image],
  { env: { PATH: "/usr/bin:/bin" }, encoding: "utf8", timeout: 5000, maxBuffer: 4096 });
  if (result.error || result.status !== 0 || result.stderr || result.stdout.trim() !== image + " linux amd64") {
    throw new Error("The signed Linux amd64 image is unavailable from the local Docker daemon.");
  }
}

async function main() {
  const { values } = parseArgs({
    options: {
      manifest: { type: "string" }, signature: { type: "string" }, signer: { type: "string" },
      "trusted-signer": { type: "string" }, source: { type: "string" },
      service: { type: "string" }, worker: { type: "string" },
    },
  });
  const { manifest, signature, signer, "trusted-signer": trustedSigner, source, service, worker } = values;
  if (![manifest, signature, signer, trustedSigner, source, service, worker].every(Boolean)) {
    throw new Error("Supply --manifest, --signature, --signer, --trusted-signer, --source, --service and --worker.");
  }
  const pin = await verifyWorkerPin({ manifest, signature, signer, trustedSigner, source, service, worker });
  assertLocalImage(pin.image);
  process.stdout.write(JSON.stringify(pin) + "\n");
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}
