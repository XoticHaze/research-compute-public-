import unittest
from unittest.mock import patch
import pandas as pd
from research import p46_forward_observer_r2 as p46


def price_panel(dates):
    columns = pd.MultiIndex.from_product((("Open", "High", "Low", "Close", "Volume"), p46.U))
    raw = pd.DataFrame(index=pd.DatetimeIndex(dates), columns=columns, dtype=float)
    for s in p46.U:
        raw[("Open", s)] = 100.0
        raw[("High", s)] = 102.0
        raw[("Low", s)] = 99.0
        raw[("Close", s)] = 101.0
        raw[("Volume", s)] = 100.0
    return raw


class P46CompletedBarAdmission(unittest.TestCase):
    def test_before_cutoff_incomplete_corrupt_candle_never_reaches_scoring(self):
        raw = price_panel(["2026-12-14", "2026-12-15"])
        raw.loc["2026-12-15", ("High", "SPY")] = 100.190632
        with patch.object(p46.yf, "download", return_value=raw):
            at = pd.Timestamp("2026-12-15T14:33:51Z")
            bars, common_skipped, provider_skipped = p46._yahoo_normalized(at)
            close, downstream, cutoff = p46._completed_common_close_panel(bars, at)
        self.assertEqual((common_skipped, provider_skipped, downstream, cutoff), (1, 5, 0, "2026-12-14"))
        self.assertEqual((len(bars), len(close)), (5, 1))
        self.assertTrue((bars.close == 101).all())

    def test_same_bad_candle_at_settlement_is_never_admitted(self):
        raw = price_panel(["2026-12-14", "2026-12-15"])
        raw.loc["2026-12-15", ("High", "SPY")] = 100.190632
        with patch.object(p46.yf, "download", return_value=raw):
            with self.assertRaisesRegex(ValueError, "P46_PUBLIC_YAHOO_ADJUSTED_OHLC_SOURCE_INVALID.*HIGH_BELOW_OHLC"):
                p46._yahoo_normalized(pd.Timestamp("2026-12-15T23:30:00Z"))

    def test_corrupt_yesterday_does_not_become_incomplete(self):
        raw = price_panel(["2026-12-14", "2026-12-15"])
        raw.loc["2026-12-14", ("Low", "GLD")] = 100.9
        with patch.object(p46.yf, "download", return_value=raw):
            with self.assertRaisesRegex(ValueError, "P46_PUBLIC_YAHOO_ADJUSTED_OHLC_SOURCE_INVALID.*2026-12-14"):
                p46._yahoo_normalized(pd.Timestamp("2026-12-15T14:33:51Z"))

    def test_no_future_label_fallback(self):
        raw = price_panel(["2026-12-14", "2026-12-16"])
        with patch.object(p46.yf, "download", return_value=raw):
            with self.assertRaisesRegex(ValueError, "P46_PUBLIC_YAHOO_FUTURE_SESSION_LABEL"):
                p46._yahoo_normalized(pd.Timestamp("2026-12-15T14:33:51Z"))

    def test_eligible_today_is_retained_at_exact_settlement_and_cutoff_is_ET(self):
        raw = price_panel(["2026-07-14", "2026-07-15"])
        with patch.object(p46.yf, "download", return_value=raw):
            at = pd.Timestamp("2026-07-15T22:30:00Z")
            bars, common_skipped, provider_skipped = p46._yahoo_normalized(at)
            _, downstream, cutoff = p46._completed_common_close_panel(bars, at)
            before, _, _ = p46._yahoo_normalized(at-pd.Timedelta(milliseconds=1))
        self.assertEqual((len(bars), common_skipped, provider_skipped, downstream, cutoff), (10,0,0,0,"2026-07-15"))
        self.assertEqual(len(before), 5)

    def test_incomplete_symbol_count_is_visible_without_false_common_row(self):
        raw = price_panel(["2026-12-14", "2026-12-15"])
        raw.loc["2026-12-15", ("Open", "QQQ")] = float("nan")
        with patch.object(p46.yf, "download", return_value=raw):
            bars, common_skipped, provider_skipped = p46._yahoo_normalized(pd.Timestamp("2026-12-15T14:33:51Z"))
        self.assertEqual((len(bars), common_skipped, provider_skipped), (5,0,4))
