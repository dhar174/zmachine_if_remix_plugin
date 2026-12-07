"""Regression checks for the private qualification wrapper."""

import io
import runpy
import tarfile
import tempfile
import unittest
import zipfile
from contextlib import contextmanager
from pathlib import Path
from unittest.mock import patch


SCRIPT = Path(__file__).with_name("build-private-chatgpt-plugin.py").resolve()
CHECKOUT = SCRIPT.parents[1]
BUILDER = runpy.run_path(str(SCRIPT))
REGISTRATION_ID = "asdk_app_" + "0" * 32


class PrivateChatGPTPluginTest(unittest.TestCase):
    def test_archive_hash_and_source_must_both_match(self):
        buffer = io.BytesIO()
        revision = "a" * 40
        with tarfile.open(fileobj=buffer, mode="w", format=tarfile.PAX_FORMAT,
                          pax_headers={"comment": revision}) as archive:
            for path in sorted(BUILDER["SOURCE_FILES"]):
                content = path.encode()
                member = tarfile.TarInfo(BUILDER["PREFIX"] + path)
                member.size = len(content)
                archive.addfile(member, io.BytesIO(content))
        raw = buffer.getvalue()
        digest = BUILDER["sha256"](raw)
        self.assertEqual(set(BUILDER["read_source_archive"](raw, digest, revision)), BUILDER["SOURCE_FILES"])
        with self.assertRaisesRegex(ValueError, "archive SHA-256 differs"):
            BUILDER["read_source_archive"](raw, "0" * 64, revision)
        with self.assertRaisesRegex(ValueError, "source revision differs"):
            BUILDER["read_source_archive"](raw, digest, "0" * 40)

    def test_duplicate_keys_are_rejected_before_embedding_raw_registration(self):
        app = f'{{"id":"{REGISTRATION_ID}"}}'
        valid = f'{{"apps":{{"fixture":{app}}}}}'
        BUILDER["verify_registration"](valid.encode())
        cases = [
            f'{{"apps":"discarded","apps":{{"fixture":{app}}}}}',
            f'{{"apps":{{"fixture":{{"id":"discarded","id":"{REGISTRATION_ID}"}}}}}}',
        ]
        for registration in cases:
            with self.subTest(registration=registration):
                with self.assertRaisesRegex(ValueError, "Repeated private app registration key"):
                    BUILDER["verify_registration"](registration.encode())

    def test_unverified_bytes_leave_no_output_or_staging_directory(self):
        with tempfile.TemporaryDirectory() as directory:
            output = Path(directory) / "candidate.zip"
            with self.assertRaises(zipfile.BadZipFile):
                BUILDER["write_verified_zip"](output, b"not a zip", {})
            self.assertEqual(list(output.parent.iterdir()), [])

    def test_verified_bytes_are_published_without_replacing_existing_output(self):
        files = {".app.json": b"synthetic registration", "skills/fixture/SKILL.md": b"synthetic skill"}
        payload = BUILDER["build_zip"](files)
        self.assertEqual(payload, BUILDER["build_zip"](dict(reversed(list(files.items())))))
        with tempfile.TemporaryDirectory() as directory:
            output = Path(directory) / "candidate.zip"
            output.write_bytes(b"existing")
            with self.assertRaises(FileExistsError):
                BUILDER["write_verified_zip"](output, payload, files)
            self.assertEqual(output.read_bytes(), b"existing")
            self.assertEqual(list(output.parent.iterdir()), [output])

            output.unlink()
            BUILDER["write_verified_zip"](output, payload, files)
            self.assertEqual(output.read_bytes(), payload)
            self.assertEqual(list(output.parent.iterdir()), [output])

    def test_checkout_output_is_rejected_before_creating_the_zip(self):
        with tempfile.TemporaryDirectory(dir=CHECKOUT) as directory:
            output = Path(directory) / "candidate.zip"
            with self.assertRaisesRegex(ValueError, "outside Git checkouts and worktrees"):
                BUILDER["write_verified_zip"](output, b"unused", {})
            self.assertEqual(list(output.parent.iterdir()), [])

    def test_linked_worktree_and_its_child_output_are_rejected(self):
        with tempfile.TemporaryDirectory() as directory:
            worktree = Path(directory)
            (worktree / ".git").write_text("gitdir: /synthetic/worktrees/second", encoding="utf-8")
            output = worktree / "child" / "candidate.zip"
            output.parent.mkdir()
            with self.assertRaisesRegex(ValueError, "outside Git checkouts and worktrees"):
                BUILDER["write_verified_zip"](output, b"unused", {})
            self.assertEqual(list(output.parent.iterdir()), [])

    def test_post_publish_cleanup_error_reports_verified_output(self):
        files = {"skills/fixture/SKILL.md": b"synthetic skill"}
        payload = BUILDER["build_zip"](files)
        temporary_directory = tempfile.TemporaryDirectory

        @contextmanager
        def failing_cleanup(*args, **kwargs):
            with temporary_directory(*args, **kwargs) as directory:
                yield directory
            raise PermissionError("injected staging cleanup failure")

        with temporary_directory() as directory:
            output = Path(directory) / "candidate.zip"
            with patch.object(tempfile, "TemporaryDirectory", failing_cleanup):
                with self.assertRaises(BUILDER["PublishedZipCleanupError"]):
                    BUILDER["write_verified_zip"](output, payload, files)
            self.assertEqual(output.read_bytes(), payload)


if __name__ == "__main__":
    unittest.main()
