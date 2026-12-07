#!/usr/bin/env python3
"""Wrap the verified Z-machine Remix fixture package for private ChatGPT trials."""

import argparse
import hashlib
import io
import json
import os
import re
import tarfile
import tempfile
import zipfile
from pathlib import Path


PREFIX = "zmachine-if-remix/"
MANIFEST = "plugin/plugin.json"
SOURCE_FILES = frozenset({
    "LICENSE",
    MANIFEST,
    "plugin/references/fixture-mcp.v1.md",
    "plugin/skills/edit-remix-world/SKILL.md",
    "plugin/skills/inspect-remix-session/SKILL.md",
    "plugin/skills/play-remix-story/SKILL.md",
    "plugin/skills/start-remix-session/SKILL.md",
})


class PublishedZipCleanupError(Exception):
    """The verified final ZIP exists, but staging cleanup failed."""


def sha256(content):
    return hashlib.sha256(content).hexdigest()


def read_bounded(path, maximum):
    with path.open("rb") as source:
        content = source.read(maximum + 1)
    if len(content) > maximum:
        raise ValueError("Input exceeds the private fixture packaging limit.")
    return content


def read_source_archive(raw, expected_hash, expected_revision):
    if sha256(raw) != expected_hash:
        raise ValueError("Canonical plugin archive SHA-256 differs.")
    files = {}
    with tarfile.open(fileobj=io.BytesIO(raw), mode="r:") as archive:
        if archive.pax_headers.get("comment") != expected_revision:
            raise ValueError("Canonical plugin archive source revision differs.")
        for member in archive:
            if member.isdir():
                continue
            if not member.isfile() or not member.name.startswith(PREFIX):
                raise ValueError("Unexpected plugin archive entry.")
            path = member.name.removeprefix(PREFIX)
            if path not in SOURCE_FILES or path in files:
                raise ValueError("Unexpected or repeated plugin archive path.")
            with archive.extractfile(member) as source:
                files[path] = source.read()
    if files.keys() != SOURCE_FILES:
        raise ValueError("Canonical plugin archive is incomplete.")
    return files


def verify_registration(raw):
    def unique_keys(pairs):
        keys = {}
        for key, value in pairs:
            if key in keys:
                raise ValueError("Repeated private app registration key.")
            keys[key] = value
        return keys

    registration = json.loads(raw, object_pairs_hook=unique_keys)
    if not isinstance(registration, dict) or set(registration) != {"apps"}:
        raise ValueError("Expected one existing registered app.")
    apps = registration["apps"]
    if not isinstance(apps, dict) or len(apps) != 1:
        raise ValueError("Expected one existing registered app.")
    name, app = next(iter(apps.items()))
    if (not re.fullmatch(r"[A-Za-z0-9_.-]+", name) or not isinstance(app, dict)
            or set(app) != {"id"} or not isinstance(app["id"], str)
            or not re.fullmatch(r"(?:plugin_)?asdk_app_[a-f0-9]{32}", app["id"])):
        raise ValueError("Invalid existing app registration.")


def host_files(source, registration, revision):
    manifest = json.loads(source[MANIFEST])
    if not isinstance(manifest, dict):
        raise ValueError("Unsupported portable fixture manifest.")
    version = manifest.get("version")
    description = manifest.get("description")
    if (manifest.get("name") != "zmachine-if-remix" or not isinstance(version, str)
            or not re.fullmatch(r"[0-9]+\.[0-9]+\.[0-9]+", version)
            or not isinstance(description, str) or not description):
        raise ValueError("Unsupported portable fixture manifest.")
    short_revision = revision[:7]
    metadata = {
        "name": f"zirp-qualification-{short_revision}",
        "version": version,
        "description": description,
        "skills": "./skills/",
        "apps": "./.app.json",
        "interface": {
            "displayName": f"Z-machine Remix QA {short_revision}",
            "shortDescription": "Private interactive fiction",
            "longDescription": "Test the bundled interactive fiction fixture with the existing private connection.",
            "developerName": "Z-machine IF Remix project",
            "category": "Entertainment",
            "capabilities": ["Start a fixture story", "Play and inspect the world", "Review exact editor changes"],
            "defaultPrompt": ["Start the private fixture qualification."],
        },
        "author": {"name": "Z-machine IF Remix project"},
        "keywords": ["interactive-fiction", "qualification"],
    }
    files = {path.removeprefix("plugin/"): content for path, content in source.items() if path != MANIFEST}
    files["references/source-plugin-manifest.json"] = source[MANIFEST]
    files[".codex-plugin/plugin.json"] = (json.dumps(metadata, indent=2) + "\n").encode()
    files[".app.json"] = registration
    return files


def build_zip(files):
    stream = io.BytesIO()
    with zipfile.ZipFile(stream, "w") as archive:
        for path, content in sorted(files.items()):
            entry = zipfile.ZipInfo(path, date_time=(1980, 1, 1, 0, 0, 0))
            entry.create_system = 3
            entry.external_attr = 0o100644 << 16
            archive.writestr(entry, content, compress_type=zipfile.ZIP_STORED)
    return stream.getvalue()


def write_verified_zip(output, payload, files):
    parent = output.parent.resolve()
    checkout = Path(__file__).resolve().parents[1]
    if parent.is_relative_to(checkout) or any((item / ".git").exists() for item in (parent, *parent.parents)):
        raise ValueError("Private ChatGPT ZIP must be written outside Git checkouts and worktrees.")

    published = False
    try:
        with tempfile.TemporaryDirectory(prefix=".zirp-private-zip-", dir=parent) as directory:
            staged = Path(directory) / "candidate.zip"
            descriptor = os.open(staged, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600)
            with os.fdopen(descriptor, "wb") as archive:
                archive.write(payload)
            if staged.read_bytes() != payload:
                raise ValueError("Written ChatGPT archive differs.")
            with zipfile.ZipFile(staged) as archive:
                if (archive.namelist() != sorted(files) or archive.testzip() is not None
                        or any(archive.read(path) != content for path, content in files.items())):
                    raise ValueError("Written ChatGPT archive failed verification.")

            # The same-directory link publishes verified bytes without replacing an existing path.
            os.link(staged, parent / output.name)
            published = True
    except OSError as error:
        if published:
            raise PublishedZipCleanupError from error
        raise


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("canonical_archive", type=Path)
    parser.add_argument("existing_registration", type=Path, help="Private .app.json for the existing connection")
    parser.add_argument("--source", required=True, help="Full candidate revision")
    parser.add_argument("--archive-sha256", required=True, help="Independently verified canonical archive SHA-256")
    parser.add_argument("--output", required=True, type=Path, help="New ZIP path inside the private trial stage")
    args = parser.parse_args()
    if not re.fullmatch(r"[a-f0-9]{40}", args.source) or not re.fullmatch(r"[a-f0-9]{64}", args.archive_sha256):
        parser.error("Provide the full lowercase source revision and archive SHA-256.")
    try:
        source = read_source_archive(
            read_bounded(args.canonical_archive, 2 * 1024 * 1024), args.archive_sha256, args.source
        )
        registration = read_bounded(args.existing_registration, 8 * 1024)
        verify_registration(registration)
        files = host_files(source, registration, args.source)
        payload = build_zip(files)
        write_verified_zip(args.output, payload, files)
        print(json.dumps({"source_revision": args.source, "canonical_archive_sha256": args.archive_sha256,
                          "chatgpt_zip_sha256": sha256(payload), "verified_bytes": True}))
    except PublishedZipCleanupError:
        parser.exit(2, "The verified private ZIP was published. Temporary cleanup failed. Inspect the restricted output directory.\n")
    except (OSError, ValueError, tarfile.TarError, zipfile.BadZipFile):
        parser.exit(1, "Private ChatGPT package verification failed. Check the expected digest, archive, registration and output path.\n")


if __name__ == "__main__":
    main()
