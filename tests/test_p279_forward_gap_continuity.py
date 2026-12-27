"""Two focused funded-forward continuity cases, no network or broker access."""
from __future__ import annotations

import io
import json
import os
import tempfile
import unittest
from contextlib import redirect_stdout
from unittest.mock import patch

import pandas as pd

from research import p279_p249_p266_forward_shadow_observer_r1 as observer


class TestForwardGapContinuity(unittest.TestCase):
    def _run(self, prices: dict[str, list[float | None]], drop_full_session: str | None = None,
             retry_frame: pd.DataFrame | None = None) -> dict:
        dates = pd.to_datetime([
            "2026-09-09", "2026-09-10", "2026-09-11",
            "2026-09-14", "2026-09-15",
        ])
        close = pd.DataFrame(prices, index=dates, dtype=float)
        if drop_full_session is not None:
            close = close.drop(pd.Timestamp(drop_full_session))
        frozen = {
            "p64": {}, "p36": {}, "p266": {},
            "p249_core": {"A": 0.5, "B": 0.5},
            "p249_plus_p266": {"A": 0.5, "B": 0.5},
        }
        out = io.StringIO()
        cwd = os.getcwd()
        with tempfile.TemporaryDirectory() as tmp:
            try:
                os.chdir(tmp)
                with (
                    patch.object(observer, "ALL", ["A", "B"]),
                    patch.object(observer, "DECISION_AT", pd.Timestamp("2026-09-10T07:25:00Z")),
                    patch.object(observer, "_completed_market_data_date", return_value=pd.Timestamp("2026-09-15").date()),
                    patch.object(observer.yf, "download", return_value=close,
                                 side_effect=[close, retry_frame] if retry_frame is not None else None),
                    patch.object(observer, "_portfolio_weights", return_value=frozen),
                    redirect_stdout(out),
                ):
                    observer.main()
                with open("artifacts/p279_p249_p266_forward_shadow_observer_r1.json", encoding="utf-8") as fh:
                    return json.load(fh)
            finally:
                os.chdir(cwd)

    def test_recovered_same_source_final_session_matches_uninterrupted_funded_path(self):
        prices = {"A": [100, 101, 102, 103, 104], "B": [50, 51, 52, 53, 54]}
        dates = pd.to_datetime(["2026-09-11", "2026-09-14", "2026-09-15"])
        retry_frame = pd.DataFrame({"A": prices["A"][-3:], "B": prices["B"][-3:]}, index=dates)
        uninterrupted = self._run(prices)
        recovered = self._run(prices, "2026-09-15", retry_frame)
        self.assertEqual(recovered["status"], "FORWARD_OBSERVING")
        self.assertEqual(recovered["source_health"]["final_session_retry"]["status"],
                         "RECOVERED_FINAL_EXCHANGE_SESSION")
        self.assertEqual(recovered["forward"], uninterrupted["forward"])

    def test_final_session_retry_appends_only_the_missing_session(self):
        dates = pd.to_datetime(["2026-09-10", "2026-09-11", "2026-09-14", "2026-09-15"])
        close = pd.DataFrame({"A": [100., 101., 102.], "B": [51., 52., 53.]}, index=dates[:3])
        tail = pd.DataFrame({"A": [101., 102., 103.], "B": [52., 53., 54.]}, index=dates[1:])
        with patch.object(observer, "ALL", ["A", "B"]), patch.object(observer.yf, "download", return_value=tail) as read:
            actual, evidence = observer._retry_missing_final_session(close, dates, dates[-1].date())
        read.assert_called_once_with(["A", "B"], start="2026-09-11", end="2026-09-16",
                                     auto_adjust=True, progress=False, threads=False)
        pd.testing.assert_frame_equal(actual.iloc[:-1], close)
        self.assertEqual(actual.loc[dates[-1]].to_dict(), {"A": 103., "B": 54.})
        self.assertEqual(evidence["status"], "RECOVERED_FINAL_EXCHANGE_SESSION")
        self.assertEqual(evidence["verified_overlap_count"], 2)

    def test_final_session_retry_refuses_changed_adjustment_vintage_partial_or_future(self):
        dates = pd.to_datetime(["2026-09-10", "2026-09-11", "2026-09-14", "2026-09-15"])
        close = pd.DataFrame({"A": [100., 101., 102.], "B": [51., 52., 53.]}, index=dates[:3])
        tail = pd.DataFrame({"A": [101., 102., 103.], "B": [52., 53., 54.]}, index=dates[1:])
        revised = tail.copy()
        revised.iloc[0, 0] += 0.000001
        partial = tail.copy()
        partial.iloc[-1, 0] = float("nan")
        extra = pd.concat([tail, tail.iloc[[-1]].set_axis(pd.to_datetime(["2026-09-16"]))])
        for incoming, reason in [(revised, "RETRY_ADJUSTED_OVERLAP_MISMATCH"),
                                 (partial, "RETRY_INCOMPLETE_UNIVERSE"),
                                 (extra, "RETRY_SESSION_SET_MISMATCH"),
                                 (tail.iloc[:-1], "RETRY_SESSION_SET_MISMATCH")]:
            with self.subTest(reason=reason):
                with patch.object(observer, "ALL", ["A", "B"]), patch.object(observer.yf, "download", return_value=incoming):
                    actual, evidence = observer._retry_missing_final_session(close, dates, dates[-1].date())
                self.assertIs(actual, close)
                self.assertEqual(evidence["status"], reason)

    def test_no_retry_for_interior_gaps_or_a_complete_window(self):
        dates = pd.to_datetime(["2026-09-10", "2026-09-11", "2026-09-14", "2026-09-15"])
        close = pd.DataFrame({"A": [100., 101., 102., 103.], "B": [51., 52., 53., 54.]}, index=dates)
        with patch.object(observer, "ALL", ["A", "B"]), patch.object(observer.yf, "download") as read:
            for input_close in [close, close.drop(dates[1]), close.drop(dates[[1,-1]])]:
                actual, evidence = observer._retry_missing_final_session(input_close, dates, dates[-1].date())
                self.assertIs(actual, input_close)
                self.assertFalse(evidence["attempted"])
            read.assert_not_called()

    def test_missing_held_close_freezes_all_later_nav_until_backfilled(self):
        result = self._run({"A": [100, 101, 102, 103, 104], "B": [100, 101, None, 103, 104]})
        self.assertEqual(result["status"], "SOURCE_GAP_UNRESOLVED")
        self.assertFalse(result["forward"]["economic_continuity_verified"])
        self.assertEqual(result["source_health"]["unresolved_forward_gap"]["first_unresolved_session"], "2026-09-11")
        self.assertEqual(result["source_health"]["unresolved_forward_gap"]["missing_held_symbols"], ["B"])
        self.assertEqual([r["date"] for r in result["forward"]["observations"]], ["2026-09-10"])
        self.assertEqual(result["forward"]["latest_close"], "2026-09-10")
        self.assertEqual(result["forward"]["monthly_hold_drift_diagnostic"]["status"], "SOURCE_GAP_UNRESOLVED_NO_ECONOMIC_CURRENT")
        self.assertEqual(result["forward"]["monthly_hold_drift_diagnostic"]["first_unresolved_session"], "2026-09-11")

    def test_unpinned_exchange_calendar_dependency_fails_closed(self):
        with patch("importlib.metadata.version", return_value="0.0"):
            with self.assertRaisesRegex(RuntimeError, "P249_EXCHANGE_CALENDAR_DEPENDENCY_MISMATCH"):
                observer._expected_forward_sessions(
                    pd.Timestamp("2026-09-10"), pd.Timestamp("2026-09-15").date()
                )

    def test_all_symbol_exchange_session_omission_freezes_prospective_path(self):
        result = self._run(
            {"A": [100, 101, 102, 103, 104], "B": [100, 101, 102, 103, 104]},
            drop_full_session="2026-09-11",
        )
        self.assertEqual(result["status"], "SOURCE_GAP_UNRESOLVED")
        self.assertFalse(result["forward"]["economic_continuity_verified"])
        gap = result["source_health"]["unresolved_forward_gap"]
        self.assertEqual(gap["reason"], "MISSING_EXCHANGE_SESSION_ALL_SYMBOLS")
        self.assertEqual(gap["first_unresolved_session"], "2026-09-11")
        self.assertEqual([row["date"] for row in result["forward"]["observations"]], ["2026-09-10"])
        self.assertFalse(result["source_health"]["all_expected_exchange_sessions_present"])

    def test_economic_current_publisher_rejects_gap_and_incomplete_receipts(self):
        from copy import deepcopy
        from research.forward_p249_p266_shadow_r1 import current_publication_admitted
        valid = {
            "schema": "research.forward_p249_p266_shadow_r1",
            "parent": "P249/P266/P278",
            "workload_id": "FORWARD_P249_P266_SHADOW_R1",
            "status": "FORWARD_OBSERVING",
            "source_health": {"unresolved_forward_gap": None, "latest_scored_common_session": "2026-09-10"},
            "forward": {
                "economic_continuity_verified": True, "latest_close": "2026-09-10",
                "observations": [{"date": "2026-09-10"}],
                "p249_core_net": {"days": 1}, "p249_plus_p266_net": {"days": 1},
            },
        }
        self.assertTrue(current_publication_admitted(valid))
        gap = deepcopy(valid)
        gap["status"] = "SOURCE_GAP_UNRESOLVED"
        gap["source_health"]["unresolved_forward_gap"] = {"first_unresolved_session": "2026-09-11"}
        gap["forward"]["economic_continuity_verified"] = False
        self.assertFalse(current_publication_admitted(gap))
        missing = deepcopy(valid)
        del missing["source_health"]["unresolved_forward_gap"]
        self.assertFalse(current_publication_admitted(missing))
        partial = deepcopy(valid)
        partial["forward"]["observations"] = []
        self.assertFalse(current_publication_admitted(partial))

    def test_complete_held_closes_continue_scoring(self):
        result = self._run({"A": [100, 101, 102, 103, 104], "B": [100, 101, 102, 103, 104]})
        self.assertEqual(result["status"], "FORWARD_OBSERVING")
        self.assertTrue(result["forward"]["economic_continuity_verified"])
        self.assertIsNone(result["source_health"]["unresolved_forward_gap"])
        self.assertEqual(len(result["forward"]["observations"]), 4)
        self.assertEqual(result["forward"]["latest_close"], "2026-09-15")


    def test_implicit_target_reset_turnover_uses_exact_scored_returns(self):
        dates = pd.to_datetime(["2026-09-10", "2026-09-11"])
        daily = pd.DataFrame({"A": [0.10, 0.0], "B": [-0.10, 0.0]}, index=dates)
        weights = {"A": 0.5, "B": 0.5}
        states = {"2026-09": {"p249_core": weights, "p249_plus_p266": weights}}
        rows = [
            {"date": "2026-09-10", "holding_month": "2026-09",
             "p249_core_gross": 0.0, "p249_plus_p266_gross": 0.0},
            {"date": "2026-09-11", "holding_month": "2026-09",
             "p249_core_gross": 0.0, "p249_plus_p266_gross": 0.0},
        ]
        audit = observer._implicit_target_reset_turnover_audit(rows, daily, states)
        self.assertEqual(audit["status"], "DIAGNOSTIC_ONLY_UNCHARGED_IMPLICIT_RESETS")
        self.assertEqual(audit["transitions"], 1)
        for arm in ("p249_core", "p249_plus_p266"):
            self.assertAlmostEqual(audit["arms"][arm]["intramonth_one_way_turnover"], 0.05)
            self.assertEqual(audit["arms"][arm]["intramonth_reset_count"], 1)
            self.assertEqual(audit["arms"][arm]["month_boundary_count"], 0)
        self.assertTrue(audit["not_actual_trades_or_funded_monthly_hold"])

    def test_month_boundary_turnover_is_separate_from_intramonth_reset(self):
        dates = pd.to_datetime(["2026-09-30", "2026-10-01"])
        daily = pd.DataFrame({"A": [0.0, 0.0], "B": [0.0, 0.0]}, index=dates)
        states = {
            "2026-09": {"p249_core": {"A": 0.5, "B": 0.5},
                        "p249_plus_p266": {"A": 0.5, "B": 0.5}},
            "2026-10": {"p249_core": {"A": 0.75, "B": 0.25},
                        "p249_plus_p266": {"A": 0.75, "B": 0.25}},
        }
        rows = [
            {"date": "2026-09-30", "holding_month": "2026-09",
             "p249_core_gross": 0.0, "p249_plus_p266_gross": 0.0},
            {"date": "2026-10-01", "holding_month": "2026-10",
             "p249_core_gross": 0.0, "p249_plus_p266_gross": 0.0},
        ]
        audit = observer._implicit_target_reset_turnover_audit(rows, daily, states)
        for arm in ("p249_core", "p249_plus_p266"):
            self.assertAlmostEqual(audit["arms"][arm]["month_boundary_one_way_turnover"], 0.25)
            self.assertEqual(audit["arms"][arm]["month_boundary_count"], 1)
            self.assertEqual(audit["arms"][arm]["intramonth_reset_count"], 0)

    def test_turnover_audit_rejects_nonchronological_and_unfunded_source(self):
        dates = pd.to_datetime(["2026-09-10", "2026-09-11"])
        daily = pd.DataFrame({"A": [0.0, 0.0], "B": [0.0, 0.0]}, index=dates)
        weights = {"A": 0.5, "B": 0.5}
        states = {"2026-09": {"p249_core": weights, "p249_plus_p266": weights}}
        row = {"date": "2026-09-10", "holding_month": "2026-09",
               "p249_core_gross": 0.0, "p249_plus_p266_gross": 0.0}
        with self.assertRaisesRegex(ValueError, "NONCHRONOLOGICAL"):
            observer._implicit_target_reset_turnover_audit([row, row], daily, states)
        invalid = dict(row, p249_core_gross=-1.0)
        following = dict(row, date="2026-09-11")
        with self.assertRaisesRegex(ValueError, "INVALID_WEALTH"):
            observer._implicit_target_reset_turnover_audit([invalid, following], daily, states)


    def test_monthly_drift_differs_from_daily_target_reset_without_new_source(self):
        dates = pd.to_datetime(["2026-09-10", "2026-09-11"])
        daily = pd.DataFrame({"A": [0.10, 0.10], "B": [-0.10, -0.10]}, index=dates)
        weights = {"A": 0.5, "B": 0.5}
        states = {"2026-09": {"p249_core": weights, "p249_plus_p266": weights}}
        rows = [
            {"date": "2026-09-10", "holding_month": "2026-09",
             "p249_core_gross": 0.0, "p249_core_net": 0.0,
             "p249_plus_p266_gross": 0.0, "p249_plus_p266_net": 0.0,
             "cost_detail": {"p249_core_cost_bp": 0.0}},
            {"date": "2026-09-11", "holding_month": "2026-09",
             "p249_core_gross": 0.0, "p249_core_net": 0.0,
             "p249_plus_p266_gross": 0.0, "p249_plus_p266_net": 0.0,
             "cost_detail": None},
        ]
        result = observer._monthly_hold_drift_diagnostic(rows, daily, states)
        self.assertEqual(result["status"], "SAME_SOURCE_MONTHLY_HOLD_DRIFT_DIAGNOSTIC")
        self.assertAlmostEqual(result["arms"]["p249_core"]["terminal_nav"], 1.01)
        self.assertAlmostEqual(result["original_constant_target_relative_wealth_bp"], 0.0)
        self.assertEqual(result["arms"]["p249_core"]["monthly_rebalances_including_initial"], 1)

    def test_monthly_drift_rebalances_once_and_preserves_frozen_fee(self):
        dates = pd.to_datetime(["2026-09-30", "2026-10-01"])
        daily = pd.DataFrame({"A": [0.0, 0.0], "B": [0.0, 0.0]}, index=dates)
        states = {
            "2026-09": {"p249_core": {"A": 0.5, "B": 0.5},
                        "p249_plus_p266": {"A": 0.5, "B": 0.5}},
            "2026-10": {"p249_core": {"A": 0.75, "B": 0.25},
                        "p249_plus_p266": {"A": 0.75, "B": 0.25}},
        }
        rows = [
            {"date": "2026-09-30", "holding_month": "2026-09",
             "p249_core_gross": 0.0, "p249_core_net": -0.001,
             "p249_plus_p266_gross": 0.0, "p249_plus_p266_net": -0.001,
             "cost_detail": {"p249_core_cost_bp": 10.0}},
            {"date": "2026-10-01", "holding_month": "2026-10",
             "p249_core_gross": 0.0, "p249_core_net": -0.002,
             "p249_plus_p266_gross": 0.0, "p249_plus_p266_net": -0.002,
             "cost_detail": {"p249_core_cost_bp": 20.0}},
        ]
        result = observer._monthly_hold_drift_diagnostic(rows, daily, states)
        arm = result["arms"]["p249_core"]
        self.assertAlmostEqual(arm["terminal_nav"], 0.999 * 0.998)
        self.assertEqual(arm["monthly_rebalances_including_initial"], 2)
        self.assertAlmostEqual(arm["realized_month_boundary_one_way_turnover_including_initial"], 1.25)

    def test_monthly_drift_rejects_missing_or_inconsistent_source(self):
        daily = pd.DataFrame({"A": [0.0]}, index=pd.to_datetime(["2026-09-10"]))
        weights = {"A": 1.0}
        states = {"2026-09": {"p249_core": weights, "p249_plus_p266": weights}}
        row = {"date": "2026-09-10", "holding_month": "2026-09",
               "p249_core_gross": 0.0, "p249_core_net": 0.0,
               "p249_plus_p266_gross": 0.0, "p249_plus_p266_net": 0.0,
               "cost_detail": None}
        with self.assertRaisesRegex(ValueError, "MISSING_MONTH_COST"):
            observer._monthly_hold_drift_diagnostic([row], daily, states)
        bad = dict(row, cost_detail={}, p249_core_gross=0.1)
        with self.assertRaisesRegex(ValueError, "FIRST_DAY_SOURCE_MISMATCH"):
            observer._monthly_hold_drift_diagnostic([bad], daily, states)



if __name__ == "__main__":
    unittest.main()
