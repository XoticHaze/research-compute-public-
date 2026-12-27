import hashlib
import json
import os
import tempfile
import unittest
from datetime import datetime, timezone
from pathlib import Path
from unittest.mock import patch

from research.p438_alpaca_sip_ingress_r1 import read_private_panel


class P438PrivateIngressTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.path = Path(self.tmp.name) / "panel.json"
        self.now = datetime(2026, 9, 9, 1, tzinfo=timezone.utc)
        self.syms = ["A", "B"]
        self.signal = "2026-09-04"
        self.panel = {
            "schema": "research.p438_alpaca_sip_panel.v1", "price_basis": "raw",
            "calendar": {"request": {"start_date": self.signal, "end_date": "2026-09-08"},
                         "calendar": [{"date": "2026-09-04"}, {"date": "2026-09-08"}]},
            "stock_bars": {
                "request": {"feed": "sip", "timeframe": "1Day", "symbols": self.syms,
                            "start": "2026-09-04T00:00:00-04:00", "end": "2026-09-08T23:59:59-04:00"},
                "bars": {s: [{"symbol": s, "timestamp": d + "T04:00:00Z",
                             "open": 10, "high": 12, "low": 9, "close": 11, "volume": 5}
                             for d in ("2026-09-04", "2026-09-08")] for s in self.syms}}}

    def read(self, *, digest=None, hosted=""):
        raw = json.dumps(self.panel).encode()
        self.path.write_bytes(raw)
        with patch.dict(os.environ, {"GITHUB_ACTIONS": hosted}):
            return read_private_panel(self.path, digest or hashlib.sha256(raw).hexdigest(),
                                      self.syms, self.signal, now=self.now)

    def test_complete_exact_panel(self):
        px = self.read()
        self.assertEqual(list(px["A"]), [11, 11])
        self.assertEqual(px["A"].index[-1].date().isoformat(), "2026-09-08")

    def test_digest_and_hosted_boundaries(self):
        with self.assertRaisesRegex(ValueError, "DIGEST"):
            self.read(digest="0"*64)
        with self.assertRaisesRegex(RuntimeError, "FORBIDDEN"):
            self.read(hosted="true")

    def test_no_dropped_or_mixed_session(self):
        self.panel["stock_bars"]["bars"]["B"].pop()
        with self.assertRaisesRegex(ValueError, "SESSION_SET_MISMATCH"):
            self.read()

    def test_no_iex_substitution(self):
        self.panel["stock_bars"]["request"]["feed"] = "iex"
        with self.assertRaisesRegex(ValueError, "REQUEST_MISMATCH"):
            self.read()

    def test_no_unsettled_current_day(self):
        self.now = datetime(2026, 9, 8, 20, tzinfo=timezone.utc)
        with self.assertRaisesRegex(ValueError, "INVALID_SESSION"):
            self.read()

if __name__ == "__main__":
    unittest.main()
