import hashlib
import json
from pathlib import Path
import tempfile
import unittest

from research.forward_p249_p266_shadow_r1 import load_admitted_same_run_core


class SameRunCoreTest(unittest.TestCase):
    def setUp(self):
        self.fixture = {
            "schema": "research.forward_p249_p266_shadow_r1",
            "parent": "P249/P266/P278",
            "workload_id": "FORWARD_P249_P266_SHADOW_R1",
            "status": "FORWARD_OBSERVING",
            "source_health": {
                "unresolved_forward_gap": None,
                "latest_scored_common_session": "2026-12-14",
                "completed_session_request_date": "2026-12-14",
            },
            "forward": {
                "economic_continuity_verified": True,
                "latest_close": "2026-12-14",
                "observations": [{"date": "2026-12-14"}],
                "p249_core_net": {"days": 1},
                "p249_plus_p266_net": {"days": 1},
            },
        }
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.path = Path(tmp.name) / "core.json"

    def write(self):
        raw = json.dumps(self.fixture).encode()
        self.path.write_bytes(raw)
        return hashlib.sha256(raw).hexdigest()

    def test_exact_artifact_at_same_cutoff(self):
        self.assertEqual(load_admitted_same_run_core(self.path, self.write(), "2026-12-14"), self.fixture)

    def test_rejects_byte_substitution(self):
        digest = self.write()
        self.path.write_bytes(self.path.read_bytes() + b"\n")
        with self.assertRaisesRegex(RuntimeError, "DIGEST_MISMATCH"):
            load_admitted_same_run_core(self.path, digest, "2026-12-14")

    def test_rejects_another_cutoff(self):
        with self.assertRaisesRegex(RuntimeError, "CUTOFF_MISMATCH"):
            load_admitted_same_run_core(self.path, self.write(), "2026-12-15")

    def test_rejects_held_core_even_with_valid_digest(self):
        self.fixture["source_health"]["unresolved_forward_gap"] = {"first_unresolved_session": "2026-12-14"}
        with self.assertRaisesRegex(RuntimeError, "NOT_ADMITTED"):
            load_admitted_same_run_core(self.path, self.write(), "2026-12-14")

    def test_rejects_wrong_workload(self):
        self.fixture["workload_id"] = "ANOTHER_RESEARCH_WORKLOAD"
        with self.assertRaisesRegex(RuntimeError, "NOT_ADMITTED"):
            load_admitted_same_run_core(self.path, self.write(), "2026-12-14")
