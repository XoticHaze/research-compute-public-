from __future__ import annotations

"""Private Alpaca SIP ingress for the frozen P438 raw-close observer.

The caller supplies the authenticated connector's calendar and bar responses.
No provider keys, raw licensed data, or derived results are sent to public CI.
"""
import hashlib
import json
import os
from datetime import datetime, time, timedelta, timezone
from pathlib import Path
from zoneinfo import ZoneInfo

import numpy as np
import pandas as pd

NY = ZoneInfo("America/New_York")
SCHEMA = "research.p438_alpaca_sip_panel.v1"


def read_private_panel(path, sha256, symbols, signal, *, now=None):
    if os.getenv("GITHUB_ACTIONS", "").lower() == "true":
        raise RuntimeError("P438_ALPACA_PRIVATE_INGRESS_FORBIDDEN_IN_GITHUB_ACTIONS")
    raw = Path(path).read_bytes()
    if hashlib.sha256(raw).hexdigest() != sha256:
        raise ValueError("P438_ALPACA_PANEL_DIGEST_MISMATCH")
    panel = json.loads(raw)
    now = (now or datetime.now(timezone.utc)).astimezone(NY)
    cutoff = now.date() if now.time() >= time(18, 30) else now.date() - timedelta(days=1)
    if panel.get("schema") != SCHEMA or panel.get("price_basis") != "raw":
        raise ValueError("P438_ALPACA_PANEL_SCHEMA_OR_PRICE_BASIS")
    calendar = panel["calendar"]
    if calendar["request"] != {"start_date": signal, "end_date": now.date().isoformat()}:
        raise ValueError("P438_ALPACA_CALENDAR_REQUEST_MISMATCH")
    dates = [pd.Timestamp(x["date"]).date() for x in calendar["calendar"]]
    if dates != sorted(set(dates)) or not dates or dates[0].isoformat() != signal or dates[-1] > now.date():
        raise ValueError("P438_ALPACA_CALENDAR_INVALID")
    expected = {d for d in dates if d <= cutoff}
    if not expected:
        raise ValueError("P438_ALPACA_NO_COMPLETED_SESSIONS")
    response = panel["stock_bars"]
    request = response["request"]
    if (request.get("feed") != "sip" or request.get("timeframe") != "1Day"
            or set(request.get("symbols", [])) != set(symbols)
            or pd.Timestamp(request["start"]).date().isoformat() != signal
            or pd.Timestamp(request["end"]).date() < max(expected)):
        raise ValueError("P438_ALPACA_REQUEST_MISMATCH")
    if set(response["bars"]) != set(symbols):
        raise ValueError("P438_ALPACA_SYMBOL_MISMATCH")
    result = {}
    for sym in symbols:
        seen = {}
        for row in response["bars"][sym]:
            stamp = pd.Timestamp(row["timestamp"])
            if stamp.tzinfo is None:
                raise ValueError("P438_ALPACA_TIMESTAMP_MISSING_ZONE")
            session = stamp.tz_convert(NY)
            d = session.date()
            if (session.time() != time(0) or d not in expected or d in seen
                    or row["symbol"] != sym):
                raise ValueError(f"P438_ALPACA_INVALID_SESSION:{sym}:{d}")
            vals = np.array([row[k] for k in ("open", "high", "low", "close", "volume")], dtype=float)
            o, h, l, c, v = vals
            if not np.isfinite(vals).all() or min(o,h,l,c) <= 0 or v < 0 or h < max(o,l,c) or l > min(o,h,c):
                raise ValueError(f"P438_ALPACA_INVALID_OHLCV:{sym}:{d}")
            seen[d] = c
        if set(seen) != expected:
            raise ValueError(f"P438_ALPACA_SESSION_SET_MISMATCH:{sym}")
        result[sym] = pd.Series(seen, dtype=float).sort_index()
        result[sym].index = pd.to_datetime(result[sym].index, utc=True)
    return result
