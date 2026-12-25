from runpy import run_path
from pathlib import Path
import unittest, os
from tempfile import TemporaryDirectory
from unittest.mock import patch

with patch.dict(os.environ, {"FOLIO_SITE_DOMAIN": "example.com"}):
    decision = run_path(str(Path(__file__).with_name("editorial-feedback.py")))[
        "decision"
    ]


class PublicationSignal(unittest.TestCase):
    def test_signal_tracks_publication_and_manifest_and_is_idempotent(self):
        signal = run_path(str(Path(__file__).with_name("translation-signal.py")))["signal"]
        with TemporaryDirectory() as tmp:
            folder = Path(tmp)
            manifest = folder / "public" / "editions.json"
            marker = folder / "translation.signal"
            signal(folder, b"first")
            self.assertFalse(marker.exists())
            manifest.parent.mkdir()
            manifest.write_text("{}")
            signal(folder, b"first")
            initial = marker.read_bytes()
            modified = marker.stat().st_mtime_ns
            signal(folder, b"first")
            self.assertEqual(marker.stat().st_mtime_ns, modified)
            signal(folder, b"second")
            self.assertNotEqual(initial, marker.read_bytes())
            revised = marker.read_bytes()
            manifest.write_text('{"episode":1}')
            signal(folder, b"second")
            self.assertNotEqual(revised, marker.read_bytes())
            self.assertRegex(marker.read_text().strip(), "^[a-f0-9]{64}$")


class Feedback(unittest.TestCase):
    def test_traffic(self):
        self.assertIsNone(decision({"seen_a": 199}, False))
        self.assertIsNone(decision({"seen_a": 200, "open_a": 12}, False))
        self.assertEqual(decision({"seen_a": 200, "open_a": 11}, False), "experiment")
        self.assertEqual(
            decision({"chapter_view": 100, "turn1": 3, "prompt2": 14}, False), "prompt2"
        )

    def test_experiment(self):
        m = dict(seen_a=200, open_a=12, seen_b=200, open_b=60)
        self.assertEqual(decision(m, True), "winner")
        self.assertEqual(decision(dict(m, open_b=14), True), "retain")
        self.assertIsNone(decision(dict(m, seen_b=199), True))
        self.assertIsNone(decision(dict(m, open_b=210), True))


if __name__ == "__main__":
    unittest.main()
