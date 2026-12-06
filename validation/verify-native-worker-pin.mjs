import { spawnSync } from "node:child_process";
import { createHash, createPublicKey, verify } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import { open } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const domain = "zirp.native-worker-pin.v1\n";
const digest = /^[a-f0-9]{64}$/u;
const sourceRevision = /^[a-f0-9]{40}$/u;
const imageIdentity = /^sha256:[a-f0-9]{64}$/u;
const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");
const imageType = "application/vnd.oci.image.";
const tarBlock = 512;
const maxServiceBytes = 8 * 1024 * 1024;
const maxImageBytes = 256 * 1024 * 1024;

function readBounded(path, max) {
  const info = statSync(path);
  if (!info.isFile() || info.size > max) throw new Error("Invalid signed pin input file.");
  const bytes = readFileSync(path);
  if (bytes.length > max) throw new Error("Invalid signed pin input file.");
  return bytes;
}

function requireArchive(condition, message = "Invalid canonical package archive.") {
  if (!condition) throw new Error(message);
}

async function readAt(file, offset, size) {
  const { buffer, bytesRead } = await file.read(Buffer.alloc(size), 0, size, offset);
  requireArchive(bytesRead === size);
  return buffer;
}

function tarText(header, offset, length) {
  const value = header.toString("latin1", offset, offset + length).split("\0", 1)[0];
  requireArchive(header.subarray(offset + value.length, offset + length).every((byte) => byte === 0));
  return value;
}

async function archiveEntries(file, length, entryLimit, allowsPath) {
  const files = new Map();
  for (let offset = 0; offset + tarBlock <= length;) {
    const header = await readAt(file, offset, tarBlock);
    if (header.every((byte) => byte === 0)) {
      const end = length - offset;
      requireArchive(end >= 2 * tarBlock && end <= 10240);
      requireArchive((await readAt(file, offset, end)).every((byte) => byte === 0));
      return files;
    }
    const name = tarText(header, 0, 100);
    const prefix = tarText(header, 345, 155);
    const path = prefix ? prefix + "/" + name : name;
    const sizeText = header.toString("latin1", 124, 136);
    const checksumText = header.toString("latin1", 148, 156);
    requireArchive(header.toString("latin1", 257, 265) === "ustar\0" + "00" &&
      header[156] === 0x30 && name.length > 0 &&
      /^[0-7]{11}\0$/u.test(sizeText) && /^[0-7]{6}\0 $/u.test(checksumText));
    header.fill(0x20, 148, 156);
    requireArchive(parseInt(checksumText, 8) === header.reduce((sum, byte) => sum + byte, 0));
    requireArchive(allowsPath(path) && !files.has(path) && files.size < entryLimit);
    const size = parseInt(sizeText, 8);
    const data = offset + tarBlock;
    offset = data + Math.ceil(size / tarBlock) * tarBlock;
    requireArchive(offset <= length);
    files.set(path, { data, size });
  }
  throw new Error("Invalid canonical package archive.");
}

async function inspectArchive(path, digest, bounds, inspect) {
  const info = statSync(path);
  requireArchive(info.isFile() && info.size <= bounds.bytes);
  const file = await open(path, "r");
  try {
    const opened = await file.stat();
    requireArchive(opened.isFile() && opened.size === info.size);
    const hash = createHash("sha256");
    for await (const chunk of file.createReadStream({ autoClose: false })) hash.update(chunk);
    requireArchive(hash.digest("hex") === digest, bounds.digestError);
    requireArchive(info.size % tarBlock === 0);
    const files = await archiveEntries(file, info.size, bounds.entries, bounds.allowsPath);
    return await inspect(file, files);
  } finally {
    await file.close();
  }
}

async function archiveJson(file, entry, digest) {
  requireArchive(entry && entry.size > 0 && entry.size <= 64 * 1024);
  const bytes = await readAt(file, entry.data, entry.size);
  if (digest) requireArchive("sha256:" + sha256(bytes) === digest);
  return JSON.parse(bytes.toString("utf8"));
}

async function verifyServiceArchive(path, expectedDigest, expectedRevision) {
  return inspectArchive(path, expectedDigest, {
    bytes: maxServiceBytes, entries: 1024, digestError: "Service archive digest differs.",
    allowsPath: (name) => /^[a-zA-Z0-9@._+/-]+$/u.test(name) &&
      name.split("/").every((part) => part && part !== "." && part !== ".."),
  }, async (file, files) => {
    const inventory = await archiveJson(file, files.get("package-files.json"));
    requireArchive(inventory?.format === "zirp-service-files-v1" && inventory.source_revision === expectedRevision,
      "Service archive source revision differs.");
  });
}

function blobEntry(files, descriptor, type) {
  requireArchive(descriptor?.mediaType === imageType + type && typeof descriptor.digest === "string" &&
    imageIdentity.test(descriptor.digest));
  const path = "blobs/sha256/" + descriptor.digest.slice(7);
  const entry = files.get(path);
  requireArchive(entry && entry.size > 0 && entry.size === descriptor.size);
  return { ...entry, path };
}

async function verifyWorkerArchive(path, expectedDigest, expectedImage, expectedRevision) {
  return inspectArchive(path, expectedDigest, {
    bytes: maxImageBytes, entries: 32, digestError: "Worker archive digest differs.",
    allowsPath: (name) => /^(?:oci-layout|index\.json|manifest\.json|blobs\/sha256\/[a-f0-9]{64})$/u.test(name),
  }, async (file, files) => {
    const layout = await archiveJson(file, files.get("oci-layout"));
    const index = await archiveJson(file, files.get("index.json"));
    requireArchive(layout?.imageLayoutVersion === "1.0.0" && index?.schemaVersion === 2 &&
      index.mediaType === imageType + "index.v1+json" && Array.isArray(index.manifests) && index.manifests.length === 1);
    const [descriptor] = index.manifests;
    requireArchive(descriptor?.platform?.os === "linux" && descriptor.platform.architecture === "amd64");
    const manifest = await archiveJson(file, blobEntry(files, descriptor, "manifest.v1+json"), descriptor.digest);
    requireArchive(manifest?.schemaVersion === 2 && manifest.mediaType === imageType + "manifest.v1+json" &&
      Array.isArray(manifest.layers) && manifest.layers.length > 0);
    const configEntry = blobEntry(files, manifest.config, "config.v1+json");
    const config = await archiveJson(file, configEntry, manifest.config.digest);
    requireArchive(config?.os === "linux" && config.architecture === "amd64" && config.rootfs?.type === "layers" &&
      Array.isArray(config.rootfs.diff_ids) && config.rootfs.diff_ids.length === manifest.layers.length);
    requireArchive(expectedImage === manifest.config.digest || expectedImage === descriptor.digest,
      "Signed worker image is not the image described by the archive.");
    requireArchive(config.config?.Labels?.["org.zirp.source"] === expectedRevision, "Worker archive source revision differs.");
    const layers = manifest.layers.map((layer, index) => {
      requireArchive(layer?.digest === config.rootfs.diff_ids[index]);
      return blobEntry(files, layer, "layer.v1.tar");
    });
    const docker = await archiveJson(file, files.get("manifest.json"));
    requireArchive(Array.isArray(docker) && docker.length === 1 && docker[0]?.Config === configEntry.path &&
      Array.isArray(docker[0].Layers) &&
      JSON.stringify(docker[0].Layers) === JSON.stringify(layers.map(({ path }) => path)));
    for (const [index, layer] of layers.entries()) {
      const hash = createHash("sha256");
      const stream = file.createReadStream({ start: layer.data, end: layer.data + layer.size - 1, autoClose: false });
      for await (const chunk of stream) hash.update(chunk);
      requireArchive("sha256:" + hash.digest("hex") === manifest.layers[index].digest);
    }
  });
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
  await verifyServiceArchive(service, identity.service_sha256, identity.source_revision);
  await verifyWorkerArchive(worker, identity.worker_sha256, identity.worker_image, identity.source_revision);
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
