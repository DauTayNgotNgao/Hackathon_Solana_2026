"""Thay snapshot trong thư mục tạm, không cần Windows để giả lập lỗi khóa."""

from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

from demo import step5_report as report


class TestPublish(unittest.TestCase):
    def setUp(self):
        temp = TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.target = Path(temp.name) / "program_risk.json"
        self.target.write_bytes(b"A")
        self.error = PermissionError("locked")
        self.error.winerror = 5

    def tearDown(self):
        self.assertFalse(set(self.target.parent.iterdir()) - {self.target})

    def test_first_try(self):
        with patch.object(report.time, "sleep") as wait:
            report.publish_snapshot(self.target, {"id": "B"})
        wait.assert_not_called()
        self.assertEqual(self.target.read_bytes(), b'{"id":"B"}')

    def test_retry_same_temp(self):
        paths = []
        replace = Path.replace

        def attempt(source, target):
            paths.append(source)
            if len(paths) == 1:
                raise self.error
            return replace(source, target)

        with patch.object(Path, "replace", attempt), patch.object(report.time, "sleep") as wait:
            report.publish_snapshot(self.target, {"id": "B"})
        wait.assert_called_once_with(0.05)
        self.assertEqual(len(paths), 2)
        self.assertEqual(paths[0], paths[1])
        self.assertEqual(paths[0].parent, self.target.parent)
        self.assertEqual(self.target.read_bytes(), b'{"id":"B"}')

    def test_persistent_failure(self):
        with patch.object(Path, "replace", side_effect=self.error) as replace, patch.object(report.time, "sleep") as wait:
            with self.assertRaises(PermissionError) as caught:
                report.publish_snapshot(self.target, {})
        self.assertIn("bản trước", caught.exception.__notes__[0])
        self.assertEqual((replace.call_count, wait.call_count), (4, 3))
        self.assertEqual(self.target.read_bytes(), b"A")

    def test_denied_first_publish(self):
        self.target.unlink()
        with patch.object(Path, "replace", side_effect=self.error), patch.object(report.time, "sleep") as wait:
            with self.assertRaises(PermissionError) as caught:
                report.publish_snapshot(self.target, {})
        self.assertIn("chưa có", caught.exception.__notes__[0])
        wait.assert_not_called()
        self.assertFalse(self.target.exists())

    def test_unrelated_error(self):
        with patch.object(Path, "replace", side_effect=NotADirectoryError), patch.object(report.time, "sleep") as wait:
            with self.assertRaises(NotADirectoryError):
                report.publish_snapshot(self.target, {})
        wait.assert_not_called()
        self.assertEqual(self.target.read_bytes(), b"A")

    def test_newer_snapshot_during_wait(self):
        def publish_other(_):
            self.target.write_bytes(b"new generation C")

        with patch.object(Path, "replace", side_effect=self.error) as replace, patch.object(report.time, "sleep", publish_other):
            with self.assertRaisesRegex(RuntimeError, "đã thay đổi"):
                report.publish_snapshot(self.target, {})
        replace.assert_called_once()
        self.assertEqual(self.target.read_bytes(), b"new generation C")
