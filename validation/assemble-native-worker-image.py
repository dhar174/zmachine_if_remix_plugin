#!/usr/bin/env python3
"""Assemble the internal Linux amd64 native worker from verified offline inputs."""

import argparse
import base64
import gzip
import hashlib
import io
import json
import re
import tarfile
from pathlib import Path, PurePosixPath

BASE_ID = "sha256:6bf06de8117fff9f34ff54aa84eac04906fef1af102cf31f1f685697afca887d"
BASE_REGISTRY = (
    "docker.io/library/node@sha256:"
    "da569d43a16b0fb87cfd57abdbf55e8bf7175a19683ebca4328bbddb68061a4c"
)
FIXTURE_SHA = "96c80b804d4400ed1cf4f9e383727c4d7a0f2925e1eac4e6bbe15bd455190c2b"
TIMESTAMP = 946684800
CREATED = "2000-01-01T00:00:00Z"
WORKER_PREFIXES = (
    "engine/dist/",
    "experiments/vm-checkpoint/lib/",
    "experiments/vm-io/vendor/ifvms/src/",
)
WORKER_FILES = {
    "LICENSE",
    "engine/package.json",
    "experiments/vm-io/glksim.js",
    "experiments/vm-io/adapters/ifvms-adapter.js",
    "experiments/vm-io/vendor/ifvms/package.json",
    "experiments/vm-io/vendor/ifvms/LICENSE",
    "tests/fixtures/zmachine/fixture.z5",
    "tests/fixtures/zmachine/README.md",
    "tests/fixtures/zmachine/lib/COPYING",
    "tests/fixtures/zmachine/lib/ARTISTIC",
}
MEDIA = "application/vnd.oci.image."


def require(condition, message):
    if not condition:
        raise ValueError(message)


def sha(data):
    return hashlib.sha256(data).hexdigest()


def json_bytes(value):
    return json.dumps(value, sort_keys=True, separators=(",", ":")).encode()


def file_digest(path):
    with path.open("rb") as source:
        return hashlib.file_digest(source, "sha256").hexdigest()


def read_tar_file(archive, member):
    require(member.type in (tarfile.REGTYPE, tarfile.AREGTYPE), f"Expected a regular file: {member.name}")
    with archive.extractfile(member) as data:
        return data.read()


def archive_files(path):
    with path.open("rb") as source:
        material = source.read(8 * 1024 * 1024 + 1)
    require(len(material) <= 8 * 1024 * 1024, f"Input archive exceeds the rehearsal limit: {path.name}")
    files = {}
    size = 0
    with tarfile.open(fileobj=io.BytesIO(material), mode="r:*") as archive:
        for member in archive:
            name = PurePosixPath(member.name)
            require(
                not name.is_absolute() and ".." not in name.parts and name.as_posix() == member.name
                and "\\" not in member.name and name.parts and member.name not in files,
                f"Unexpected or duplicate archive path: {member.name}",
            )
            size += member.size
            require(size <= 24 * 1024 * 1024, f"Expanded rehearsal input exceeds the limit: {path.name}")
            files[member.name] = read_tar_file(archive, member)
    return files, material


def stage_service(archive, digest):
    files, material = archive_files(archive)
    require(sha(material) == digest, "Service archive digest differs from the expected digest")
    inventory = json.loads(files.pop("package-files.json"))
    manifest = files["service-package.v1.json"]
    profile = json.loads(manifest)
    revision = inventory["source_revision"]
    require(re.fullmatch("[a-f0-9]{40}", revision), "Expected a full service source revision")
    require(inventory["format"] == "zirp-service-files-v1" and inventory["manifest_sha256"] == sha(manifest),
            "Service file inventory has the wrong format or manifest identity")
    require(profile["format"] == "zirp-service-package-v1" and profile["profile"] == "native-z5",
            "Service package is outside the native fixture profile")
    expected = [{"path": name, "size": len(data), "sha256": sha(data)} for name, data in sorted(files.items())]
    require(inventory["files"] == expected, "Service file inventory does not match its archive")
    require(WORKER_FILES <= files.keys(), "Service package is missing the worker inputs or notices")
    require(sha(files["tests/fixtures/zmachine/fixture.z5"]) == FIXTURE_SHA, "Unexpected seeded fixture")
    worker = {name: data for name, data in files.items()
              if name in WORKER_FILES or (name.startswith(WORKER_PREFIXES) and name.endswith(".js"))}
    require({"engine/dist/native/supervisor-reporter.js", "engine/dist/native/worker.js"} <= worker.keys(),
            "Service package is missing the compiled supervisor or native worker")
    lock = json.loads(files["engine/package-lock.json"])
    return revision, worker, lock["packages"]["node_modules/zod"], files["notices/npm/node_modules/zod/LICENSE"]


def stage_zod(path, worker, dependency, expected_notice):
    files, material = archive_files(path)
    integrity = "sha512-" + base64.b64encode(hashlib.sha512(material).digest()).decode()
    require(integrity == dependency["integrity"], "Zod archive integrity differs from the service lock")
    package = json.loads(files["package/package.json"])
    require(package["name"] == "zod" and package["version"] == dependency["version"], "Unexpected Zod package")
    require(files["package/LICENSE"] == expected_notice, "Zod license differs from the service notice")
    for name, data in files.items():
        require(name.startswith("package/"), f"Zod archive member is outside the package: {name}")
        worker["engine/node_modules/zod/" + name.removeprefix("package/")] = data


def load_base(path):
    require(path.stat().st_size <= 256 * 1024 * 1024, "Base image export exceeds the rehearsal limit")
    with tarfile.open(path, "r:*") as archive:
        manifest, = json.loads(read_tar_file(archive, archive.getmember("manifest.json")))
        config_bytes = read_tar_file(archive, archive.getmember(manifest["Config"]))
        require("sha256:" + sha(config_bytes) == BASE_ID, "Base image is outside the selected Linux amd64 runtime")
        config = json.loads(config_bytes)
        require(config["os"] == "linux" and config["architecture"] == "amd64", "Unexpected base platform")
        layers = []
        for name, digest in zip(manifest["Layers"], config["rootfs"]["diff_ids"], strict=True):
            member = archive.getmember(name)
            limit = 192 * 1024 * 1024
            require(member.size <= limit, "Base layer exceeds the rehearsal limit")
            layer = read_tar_file(archive, member)
            if layer.startswith(b"\x1f\x8b"):
                with gzip.GzipFile(fileobj=io.BytesIO(layer)) as compressed:
                    layer = compressed.read(limit + 1)
                require(len(layer) <= limit, "Expanded base layer exceeds the rehearsal limit")
            require("sha256:" + sha(layer) == digest, "Base layer differs from its uncompressed digest")
            layers.append(layer)
    return config, layers


def tar_member(archive, path, content):
    info = tarfile.TarInfo(path)
    info.mtime = TIMESTAMP
    info.mode = 0o755 if content is None else 0o644
    if content is None:
        info.type = tarfile.DIRTYPE
        archive.addfile(info)
    else:
        info.size = len(content)
        archive.addfile(info, io.BytesIO(content))


def worker_layer(files):
    paths = {}
    for name, data in files.items():
        path = PurePosixPath("fixture", name)
        for parent in path.parents:
            if parent.parts:
                paths.setdefault(parent.as_posix(), None)
        paths[path.as_posix()] = data
    buffer = io.BytesIO()
    with tarfile.open(fileobj=buffer, mode="w", format=tarfile.USTAR_FORMAT) as archive:
        for path, content in sorted(paths.items()):
            tar_member(archive, path, content)
    return buffer.getvalue()


def descriptor(kind, data):
    return {"mediaType": MEDIA + kind, "size": len(data), "digest": "sha256:" + sha(data)}


def blob_path(asset):
    return "blobs/sha256/" + asset["digest"].removeprefix("sha256:")


def write_image(output, config, layers, revision):
    config["created"] = CREATED
    config["config"].setdefault("Labels", {})["org.zirp.source"] = revision
    config["config"]["Labels"]["org.zirp.worker.archive"] = "zirp-worker-image-v1"
    config["rootfs"]["diff_ids"].append("sha256:" + sha(layers[-1]))
    config["history"].append({"created": CREATED, "created_by": "Add verified native fixture worker"})
    manifest = {
        "schemaVersion": 2,
        "mediaType": MEDIA + "manifest.v1+json",
        "config": descriptor("config.v1+json", json_bytes(config)),
        "layers": [descriptor("layer.v1.tar", layer) for layer in layers],
    }
    tag = "zirp-native-worker:" + revision[:12]
    manifest_descriptor = {
        **descriptor("manifest.v1+json", json_bytes(manifest)),
        "platform": {"os": "linux", "architecture": "amd64"},
        "annotations": {
            "io.containerd.image.name": "docker.io/library/" + tag,
            "org.opencontainers.image.ref.name": revision[:12],
        },
    }
    index = {"schemaVersion": 2, "mediaType": MEDIA + "index.v1+json", "manifests": [manifest_descriptor]}
    blobs = [(manifest_descriptor, json_bytes(manifest)), (manifest["config"], json_bytes(config))]
    blobs.extend(zip(manifest["layers"], layers, strict=True))
    # Docker save/load uses this index alongside the OCI layout. Both refer to the same blobs.
    docker_manifest = [{"Config": blob_path(manifest["config"]), "RepoTags": [tag],
                        "Layers": [blob_path(layer) for layer in manifest["layers"]]}]
    with output.open("xb") as stream:
        try:
            with tarfile.open(fileobj=stream, mode="w", format=tarfile.USTAR_FORMAT) as archive:
                tar_member(archive, "oci-layout", b'{"imageLayoutVersion":"1.0.0"}')
                tar_member(archive, "index.json", json_bytes(index))
                tar_member(archive, "manifest.json", json_bytes(docker_manifest))
                for asset, data in sorted(blobs, key=lambda blob: blob[0]["digest"]):
                    tar_member(archive, blob_path(asset), data)
        except BaseException:
            stream.close()
            output.unlink()
            raise
    return {
        "source_revision": revision,
        "base_registry": BASE_REGISTRY,
        "base_image": BASE_ID,
        "worker_archive_sha256": file_digest(output),
        "worker_image": manifest["config"]["digest"],
        "worker_manifest": manifest_descriptor["digest"],
        "worker_layer": manifest["layers"][-1]["digest"],
        "tag": tag,
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("service_archive", type=Path)
    parser.add_argument("base_export", type=Path)
    parser.add_argument("zod_archive", type=Path)
    parser.add_argument("--service-sha256", required=True)
    parser.add_argument("--output", required=True, type=Path)
    inputs = parser.parse_args()
    require(re.fullmatch("[a-f0-9]{64}", inputs.service_sha256), "Expected a lowercase service SHA-256")
    revision, worker, dependency, notice = stage_service(inputs.service_archive, inputs.service_sha256)
    stage_zod(inputs.zod_archive, worker, dependency, notice)
    config, layers = load_base(inputs.base_export)
    layers.append(worker_layer(worker))
    receipt = write_image(inputs.output, config, layers, revision)
    print(json.dumps({**receipt, "service_archive_sha256": inputs.service_sha256}))


if __name__ == "__main__":
    main()
