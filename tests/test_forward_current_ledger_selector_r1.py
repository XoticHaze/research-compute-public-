from pathlib import Path
import json
import tempfile
import unittest
from research.forward_market_scoreboard_r1 import _load_prospective_ledger

NAME = "forward_prospective_cohort_ledger_r1.json"


def put(root, rel, day):
    target = root / rel / NAME
    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_text(json.dumps({"market_data_asof": day}), encoding="utf-8")


class CurrentLedgerTest(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.root = Path(self.temp.name)
        self.addCleanup(self.temp.cleanup)

    def test_current_run_is_not_shadowed_by_prior(self):
        put(self.root, "prior-current", "2026-10-23")
        put(self.root, "prospective-current", "2026-11-09")
        self.assertEqual(_load_prospective_ledger(self.root)["market_data_asof"], "2026-11-09")

    def test_both_missing_and_empty_current_fail_closed_in_report_layout(self):
        put(self.root, "prior-current", "2026-10-23")
        with self.assertRaisesRegex(ValueError, "CURRENT_PROSPECTIVE_LEDGER_NOT_MATERIALIZED"):
            _load_prospective_ledger(self.root)
        (self.root / "prospective-current").mkdir()
        with self.assertRaisesRegex(ValueError, "CURRENT_PROSPECTIVE_LEDGER_NOT_MATERIALIZED"):
            _load_prospective_ledger(self.root)

    def test_duplicate_conflict_is_not_a_newest_filename_heuristic(self):
        put(self.root, "prospective-current", "2026-11-09")
        put(self.root, "prospective-current/downloaded", "2026-10-23")
        with self.assertRaisesRegex(ValueError, "CONFLICTING_SCOREBOARD_INPUT"):
            _load_prospective_ledger(self.root)

    def test_identical_transport_duplicate_remains_eligible(self):
        put(self.root, "prospective-current", "2026-11-09")
        put(self.root, "prospective-current/downloaded", "2026-11-09")
        self.assertEqual(_load_prospective_ledger(self.root)["market_data_asof"], "2026-11-09")

    def test_only_actual_legacy_input_is_eligible_without_report_layout(self):
        put(self.root, "independent-archive", "2026-11-09")
        self.assertEqual(_load_prospective_ledger(self.root)["market_data_asof"], "2026-11-09")

    def test_malformed_current_fails_despite_valid_prior(self):
        put(self.root, "prior-current", "2026-10-23")
        put(self.root, "prospective-current", "2026-11-09")
        (self.root / "prospective-current" / NAME).write_text("[]", encoding="utf-8")
        with self.assertRaisesRegex(ValueError, "INVALID_SCOREBOARD_INPUT"):
            _load_prospective_ledger(self.root)
