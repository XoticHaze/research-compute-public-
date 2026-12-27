from __future__ import annotations

"""Prospective maturity resolver for sanitized forward-model cohorts.

The ledger is deliberately downstream of frozen model/admission authority. It never
changes a signal, horizon, sizing rule, or promotion gate. It records a cohort when a
sanitized adapter first appears, resolves only after its exact +1 execution / frozen
holding horizon is observable, and rejects a newly discovered cohort if its designated
outcome was already knowable at first registration. Synthetic chronology proofs are
cutoff-aware so the late-registration guard is exercised without future leakage.
"""

import argparse
import hashlib
import json
import math
import re
import tempfile
from datetime import date, datetime, time as dt_time, timedelta, timezone
from pathlib import Path
from zoneinfo import ZoneInfo
from time import sleep
from typing import Any, Callable

import pandas as pd

SCHEMA = "research.forward_prospective_cohort_ledger_r1"
ADAPTER_SCHEMA = "foundry.forward_program_adapter.v1"
SUPPORTED = {"HOMEBUILDERS", "SEMICONDUCTOR_SHARED_RIDGE"}
SEMICONDUCTOR_VARIANT_START_SIGNAL_DATE = "2026-09-30"
SEMICONDUCTOR_VOL_LOOKBACK_SESSIONS = 20
SEMICONDUCTOR_VOL_MIN_SESSIONS = 15
# The published native universe has 13 names; a positive-signal subset is not
# an equal-weight 13-name investable benchmark, even when its average is finite.
FROZEN_SEMICONDUCTOR_UNIVERSE = frozenset((
    "AMAT", "APH", "KLAC", "LRCX", "TXN", "NXPI", "ADI",
    "NVDA", "AMD", "MU", "AVGO", "MRVL", "MCHP",
))

SESSION_SETTLE_ET = dt_time(18, 30)


def _completed_market_data_date(now_utc: datetime) -> date:
    """Return the latest date allowed to contribute a completed US daily bar.

    Before 18:30 America/New_York, exclude the current calendar date even if a
    provider exposes an intraday/partial daily candle. Weekends and holidays are
    harmless because downstream market data naturally falls back to the last
    actual trading session.
    """
    eastern = now_utc.astimezone(ZoneInfo("America/New_York"))
    return eastern.date() if eastern.time() >= SESSION_SETTLE_ET else eastern.date() - timedelta(days=1)


CONTRACTS: dict[str, dict[str, Any]] = {
    "HOMEBUILDERS": {
        "source_ref": "100e356239b2399c054c1a41a18e4e9a5d07d33a",
        "execution_delay_sessions": 1,
        "stock_round_trip_cost_bps": 25.0,
        "benchmarks": ["ITB", "QQQ"],
        "minimum_resolved_for_promotion": None,
    },
    "SEMICONDUCTOR_SHARED_RIDGE": {
        "source_ref": "e73ec9b15180e208de541ce5d5304888e5550433",
        "execution_delay_sessions": 1,
        "holding_horizon_sessions": 20,
        "stock_round_trip_cost_bps": 25.0,
        "industry_round_trip_cost_bps": 10.0,
        "benchmarks": ["CASH", "SMH", "QQQ", "EQUAL_WEIGHT_13"],
        "minimum_resolved_for_promotion": 20,
    },
}


def _sha(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def _read_json(path: Path | None) -> dict[str, Any] | None:
    if path is None or not path.is_file():
        return None
    # Prior first-seen state is immutable chronology, not a last-wins JSON
    # dictionary. Share the same strict parser as incoming adapters.
    payload = json.loads(path.read_text(encoding="utf-8"),
                         object_pairs_hook=_reject_adapter_duplicate_keys,
                         parse_constant=_reject_adapter_nonfinite_constant)
    if not isinstance(payload, dict):
        raise RuntimeError("FORWARD_PRIOR_ROOT_NOT_OBJECT")
    return payload


def _reject_adapter_duplicate_keys(pairs: list[tuple[str, Any]]) -> dict[str, Any]:
    result: dict[str, Any] = {}
    for key, value in pairs:
        if key in result:
            raise RuntimeError("FORWARD_ADAPTER_DUPLICATE_JSON_KEY")
        result[key] = value
    return result


def _reject_adapter_nonfinite_constant(value: str) -> None:
    raise RuntimeError("FORWARD_ADAPTER_NONFINITE_JSON_CONSTANT")


def _canonical_signal_date(raw: Any) -> str:
    if not isinstance(raw, str) or not re.fullmatch(r"[0-9]{4}-[0-9]{2}-[0-9]{2}", raw):
        raise RuntimeError("FORWARD_ADAPTER_SIGNAL_DATE_INVALID: exact YYYY-MM-DD required")
    try:
        return date.fromisoformat(raw).isoformat()
    except ValueError as exc:
        raise RuntimeError("FORWARD_ADAPTER_SIGNAL_DATE_INVALID: impossible calendar date") from exc


def _adapter(path: Path) -> tuple[dict[str, Any], str]:
    raw = path.read_bytes()
    x = json.loads(raw, object_pairs_hook=_reject_adapter_duplicate_keys,
                   parse_constant=_reject_adapter_nonfinite_constant)
    if not isinstance(x, dict):
        raise RuntimeError("FORWARD_ADAPTER_ROOT_NOT_OBJECT")
    if x.get("schema") != ADAPTER_SCHEMA:
        raise RuntimeError(f"unexpected adapter schema path={path}")
    program = str(x.get("program_id") or "")
    if program not in SUPPORTED:
        raise RuntimeError(f"unsupported adapter program={program}")
    boundaries = x.get("boundaries") or {}
    for key in ("broker_action", "live_trading_change", "runtime_mutation", "promotion_authority"):
        if boundaries.get(key) is not False:
            raise RuntimeError(f"adapter boundary must remain false program={program} key={key}")
    return x, _sha(raw)


def _cohort_id(program: str, signal_date: str, adapter_sha256: str) -> str:
    return f"{program}:{signal_date}:{adapter_sha256[:16]}"


def _new_cohort(adapter: dict[str, Any], adapter_sha256: str, registered_at: str) -> dict[str, Any] | None:
    program = str(adapter["program_id"])
    # Never borrow a valid frozen cohort identity from a malformed suffix.
    signal_date = _canonical_signal_date(adapter.get("signal_date"))
    contract = CONTRACTS[program]
    signal = adapter.get("signal") or {}

    if program == "HOMEBUILDERS":
        # Frozen cohort membership must be one unique, nonempty ticker per row.
        # Duplicate names otherwise double-count one security in forward science.
        raw_symbols = signal.get("admitted_symbols") or []
        if not isinstance(raw_symbols, list) or not raw_symbols or any(
            not isinstance(symbol, str)
            or re.fullmatch(r"[A-Z][A-Z0-9.-]*", symbol) is None
            for symbol in raw_symbols
        ):
            raise RuntimeError("FORWARD_HOMEBUILDERS_SYMBOL_INVALID")
        symbols = list(raw_symbols)
        if not symbols:
            return None
        if len(symbols) != len(set(symbols)):
            raise RuntimeError("FORWARD_HOMEBUILDERS_DUPLICATE_SYMBOL")
        raw_horizons = signal.get("duration_horizon_sessions_by_symbol")
        if not isinstance(raw_horizons, dict) or set(raw_horizons) != set(symbols):
            raise RuntimeError("FORWARD_HOMEBUILDERS_HORIZON_MEMBERSHIP_MISMATCH")
        horizons: dict[str, int] = {}
        for symbol in symbols:
            value = raw_horizons[symbol]
            # bool/int coercion and fractional/zero/negative horizons can
            # silently create an impossible entry/exit chronology.
            if (
                isinstance(value, bool)
                or not isinstance(value, (int, float))
                or not math.isfinite(value)
                or value < 1
                or int(value) != value
            ):
                raise RuntimeError("FORWARD_HOMEBUILDERS_HORIZON_INVALID")
            horizons[symbol] = int(value)
        # A positive integer can still violate the frozen adaptive-duration
        # envelope; an arbitrary long horizon must not silently join science.
        timing = adapter.get("timing") or {}
        allowed_source = timing.get("candidate_holding_horizons_sessions")
        if (
            not isinstance(allowed_source, list)
            or not allowed_source
            or any(
                isinstance(h, bool) or not isinstance(h, int) or h < 1
                for h in allowed_source
            )
        ):
            raise RuntimeError("FORWARD_HOMEBUILDERS_ALLOWED_HORIZON_ENVELOPE_INVALID")
        allowed_horizons = set(allowed_source)
        if any(horizon not in allowed_horizons for horizon in horizons.values()):
            raise RuntimeError("FORWARD_HOMEBUILDERS_HORIZON_OUTSIDE_FROZEN_ENVELOPE")
        # Partial forecast maps silently shrink forward calibration sample size,
        # even while the same funded symbols contribute realized observations.
        prediction_source = signal.get("predicted_fixed20_net25_bps")
        if not isinstance(prediction_source, dict) or set(prediction_source) != set(symbols):
            raise RuntimeError("FORWARD_HOMEBUILDERS_PREDICTION_SYMBOL_MISMATCH")
        predictions: dict[str, float] = {}
        for symbol in symbols:
            try:
                value = prediction_source[symbol]
                if isinstance(value, bool):
                    raise ValueError("boolean prediction")
                prediction = float(value)
            except (TypeError, ValueError, OverflowError) as exc:
                raise RuntimeError("FORWARD_HOMEBUILDERS_PREDICTION_INVALID") from exc
            if not math.isfinite(prediction):
                raise RuntimeError("FORWARD_HOMEBUILDERS_PREDICTION_INVALID")
            predictions[symbol] = prediction
        return {
            "cohort_id": _cohort_id(program, signal_date, adapter_sha256),
            "program_id": program,
            "signal_date": signal_date,
            "source_adapter_sha256": adapter_sha256,
            "source_ref": contract["source_ref"],
            "first_registered_at": registered_at,
            "status": "REGISTERED",
            "execution_delay_sessions": 1,
            "symbols": symbols,
            "horizon_sessions_by_symbol": {s: horizons[s] for s in symbols},
            "admission_score_fixed20_net25_bps": {s: predictions[s] for s in symbols},
            "benchmarks": ["ITB", "QQQ"],
            "stock_round_trip_cost_bps": 25.0,
            "resolution": None,
        }

    positive = [str(x) for x in signal.get("positive_symbols") or []]
    validation = adapter.get("validation") or {}
    if not positive or validation.get("scientific_forward_credit") is not True:
        return None
    # A foreign/missing ticker-book key silently changes funded participation:
    # the old normalizer divided by *all* keys while scoring positive only.
    if any(not isinstance(x, str) or not x.strip() for x in signal.get("positive_symbols") or []):
        raise RuntimeError("FORWARD_COHORT_POSITIVE_SYMBOL_INVALID")
    if len(positive) != len(set(positive)):
        raise RuntimeError("FORWARD_COHORT_DUPLICATE_POSITIVE_SYMBOL")
    book = ((adapter.get("paper_action") or {}).get("ticker_book") or {})
    weight_source = book.get("cohort_target_weights_nav")
    if not isinstance(weight_source, dict) or set(weight_source) != set(positive):
        raise RuntimeError("FORWARD_COHORT_TICKER_BOOK_SYMBOL_MISMATCH")
    raw_weights: dict[str, float] = {}
    for symbol in positive:
        value = weight_source[symbol]
        if isinstance(value, bool):
            raise RuntimeError("FORWARD_COHORT_TICKER_BOOK_WEIGHT_INVALID")
        try:
            weight = float(value)
        except (TypeError, ValueError, OverflowError) as exc:
            raise RuntimeError("FORWARD_COHORT_TICKER_BOOK_WEIGHT_INVALID") from exc
        if not math.isfinite(weight) or weight <= 0:
            raise RuntimeError("FORWARD_COHORT_TICKER_BOOK_WEIGHT_INVALID")
        raw_weights[symbol] = weight
    gross = sum(raw_weights.values())
    if not math.isfinite(gross) or gross <= 0:
        raise RuntimeError("FORWARD_COHORT_TICKER_BOOK_GROSS_INVALID")
    ticker_weights = {k: v / gross for k, v in raw_weights.items()}
    prediction_source = signal.get("predicted_fixed20_net_value_bps")
    # The native adapter freezes the entire 13-name forecast universe,
    # including non-funded names. Keep the funded positive projection exact;
    # validate every declared prediction without accepting a foreign/partial map.
    full_native = adapter.get("schema") == ADAPTER_SCHEMA or "universe_count" in signal
    expected_predictions = FROZEN_SEMICONDUCTOR_UNIVERSE if full_native else set(positive)
    if (
        not isinstance(prediction_source, dict)
        or set(prediction_source) != expected_predictions
        or not set(positive).issubset(expected_predictions)
        or (full_native and (
            type(signal.get("universe_count")) is not int
            or signal["universe_count"] != len(FROZEN_SEMICONDUCTOR_UNIVERSE)
            or type(signal.get("positive_count")) is not int
            or signal["positive_count"] != len(positive)
        ))
    ):
        raise RuntimeError("FORWARD_COHORT_PREDICTION_SYMBOL_MISMATCH")
    predictions: dict[str, float] = {}
    for symbol in prediction_source:
        raw_prediction = prediction_source[symbol]
        if isinstance(raw_prediction, bool):
            raise RuntimeError("FORWARD_COHORT_PREDICTION_INVALID")
        try:
            prediction = float(raw_prediction)
        except (TypeError, ValueError, OverflowError) as exc:
            raise RuntimeError("FORWARD_COHORT_PREDICTION_INVALID") from exc
        if not math.isfinite(prediction):
            raise RuntimeError("FORWARD_COHORT_PREDICTION_NONFINITE")
        predictions[symbol] = prediction
    raw_breadth = signal.get("positive_breadth", 0.0)
    if isinstance(raw_breadth, bool):
        raise RuntimeError("FORWARD_COHORT_POSITIVE_BREADTH_INVALID")
    try:
        positive_breadth = float(raw_breadth)
    except (TypeError, ValueError, OverflowError) as exc:
        raise RuntimeError("FORWARD_COHORT_POSITIVE_BREADTH_INVALID") from exc
    if not math.isfinite(positive_breadth):
        raise RuntimeError("FORWARD_COHORT_POSITIVE_BREADTH_INVALID")
    return {
        "cohort_id": _cohort_id(program, signal_date, adapter_sha256),
        "program_id": program,
        "signal_date": signal_date,
        "source_adapter_sha256": adapter_sha256,
        "source_ref": contract["source_ref"],
        "first_registered_at": registered_at,
        "status": "REGISTERED",
        "execution_delay_sessions": 1,
        "holding_horizon_sessions": 20,
        "symbols": positive,
        "ticker_book_weights_within_cohort": ticker_weights,
        "expression_variant_eligibility": (
            "PROSPECTIVE_VARIANTS_ELIGIBLE"
            if signal_date >= SEMICONDUCTOR_VARIANT_START_SIGNAL_DATE
            else "PRE_VARIANT_START_NO_RETROSPECTIVE_CREDIT"
        ),
        "expression_variant_start_signal_date": SEMICONDUCTOR_VARIANT_START_SIGNAL_DATE,
        "expression_variants": None,
        "predicted_fixed20_net_value_bps": {s: predictions[s] for s in positive},
        "positive_breadth": positive_breadth,
        "benchmarks": ["CASH", "SMH", "QQQ", "EQUAL_WEIGHT_13"],
        "stock_round_trip_cost_bps": 25.0,
        "industry_round_trip_cost_bps": 10.0,
        "resolution": None,
    }


def _normalize_series(series: pd.Series) -> pd.Series:
    # A duplicate, missing or invalid daily bar is source ambiguity, not an
    # invitation to choose last-wins or silently shorten a frozen H20 tape.
    if not isinstance(series, pd.Series) or series.empty:
        raise RuntimeError("SOURCE_PRICE_INVALID: empty or non-series input")
    try:
        idx = pd.to_datetime(series.index, errors="raise")
        if getattr(idx, "tz", None) is not None:
            idx = idx.tz_convert(None)
        idx = pd.DatetimeIndex(idx).normalize()
        x = pd.to_numeric(series, errors="raise").astype(float).copy()
    except (TypeError, ValueError, OverflowError) as exc:
        raise RuntimeError("SOURCE_PRICE_INVALID: unparseable clock or close") from exc
    if idx.isna().any():
        raise RuntimeError("SOURCE_PRICE_INVALID: null session date")
    if idx.has_duplicates:
        raise RuntimeError("SOURCE_DUPLICATE_SESSION: duplicate adjusted close date")
    if x.isna().any() or not x.map(math.isfinite).all() or (x <= 0).any():
        raise RuntimeError("SOURCE_PRICE_INVALID: missing, nonfinite or nonpositive adjusted close")
    x.index = idx
    return x.sort_index()


def _download_close(symbol: str, start: date, end: date) -> pd.Series:
    import yfinance as yf

    frame = pd.DataFrame()
    failures: list[str] = []
    for attempt, delay_seconds in enumerate((0, 3, 9), 1):
        if delay_seconds:
            sleep(delay_seconds)
        try:
            frame = yf.download(
                symbol,
                start=start.isoformat(),
                end=(end + timedelta(days=1)).isoformat(),
                auto_adjust=True,
                progress=False,
                threads=False,
            )
        except Exception as exc:
            failures.append(f"attempt={attempt}:{type(exc).__name__}:{exc}")
            frame = pd.DataFrame()
        if not frame.empty:
            break
        failures.append(f"attempt={attempt}:empty")
    if frame.empty:
        detail = " | ".join(failures[-6:])
        raise RuntimeError(f"no market data symbol={symbol} after bounded retries; {detail}")
    close = frame["Close"]
    if isinstance(close, pd.DataFrame):
        if close.shape[1] != 1:
            raise RuntimeError(f"ambiguous close columns symbol={symbol}")
        close = close.iloc[:, 0]
    return _normalize_series(close)


def _common_calendar(prices: dict[str, pd.Series], symbols: list[str]) -> pd.DatetimeIndex:
    if not symbols:
        return pd.DatetimeIndex([])
    # An intersection can compress +1/fixed20 when a single constituent or
    # benchmark misses an interior session, even if latest dates still match.
    reference = prices[symbols[0]].index
    for symbol in symbols[1:]:
        if not prices[symbol].index.equals(reference):
            raise RuntimeError(f"SOURCE_CALENDAR_INCOMPLETE: {symbol} session dates differ")
    return pd.DatetimeIndex(reference)


def _ret_bps(series: pd.Series, entry: pd.Timestamp, exit_: pd.Timestamp) -> float:
    return float((series.loc[exit_] / series.loc[entry] - 1.0) * 10000.0)


def _prediction_metrics(predicted: list[float], realized: list[float]) -> dict[str, Any]:
    if not predicted or len(predicted) != len(realized):
        return {
            "count": 0,
            "rank_ic_spearman": None,
            "prediction_mae_bps": None,
            "calibration_intercept_bps": None,
            "calibration_slope": None,
        }
    px = pd.Series(predicted, dtype=float)
    ry = pd.Series(realized, dtype=float)
    rank_ic = None
    if len(px) >= 3 and px.nunique() > 1 and ry.nunique() > 1:
        rank_ic = float(px.rank(method="average").corr(ry.rank(method="average")))
    mae = float((ry - px).abs().mean())
    slope = None
    intercept = None
    if len(px) >= 3 and float(((px - px.mean()) ** 2).sum()) > 0:
        slope = float(((px - px.mean()) * (ry - ry.mean())).sum() / ((px - px.mean()) ** 2).sum())
        intercept = float(ry.mean() - slope * px.mean())
    return {
        "count": int(len(px)),
        "rank_ic_spearman": None if rank_ic is None else round(rank_ic, 6),
        "prediction_mae_bps": round(mae, 4),
        "calibration_intercept_bps": None if intercept is None else round(intercept, 4),
        "calibration_slope": None if slope is None else round(slope, 6),
    }


def _source_health(prices: dict[str, pd.Series], required: list[str]) -> dict[str, Any]:
    latest_by_symbol: dict[str, str | None] = {}
    for symbol in required:
        series = prices.get(symbol)
        latest_by_symbol[symbol] = (
            None
            if series is None or series.empty
            else pd.Timestamp(series.index.max()).date().isoformat()
        )
    dated = [value for value in latest_by_symbol.values() if value]
    source_max = max(dated) if dated else None
    lagging = sorted(
        symbol for symbol, value in latest_by_symbol.items()
        if source_max is not None and value != source_max
    )
    return {
        "provider": "yfinance_adjusted_close",
        "source_max_date": source_max,
        "latest_by_symbol": latest_by_symbol,
        "lagging_symbols_vs_source_max": lagging,
        "all_symbols_share_latest_date": not lagging and len(dated) == len(required),
    }


def _first_entry(calendar: pd.DatetimeIndex, signal_date: str, delay: int) -> tuple[int, pd.Timestamp] | None:
    after = [i for i, ts in enumerate(calendar) if ts.date().isoformat() > signal_date]
    if len(after) < delay:
        return None
    idx = after[delay - 1]
    return idx, calendar[idx]


def _prices_for(cohort: dict[str, Any], asof: date, loader: Callable[[str, date, date], pd.Series]) -> dict[str, pd.Series]:
    program = cohort["program_id"]
    symbols = list(cohort["symbols"])
    if program == "HOMEBUILDERS":
        required = symbols + ["ITB", "QQQ"]
    else:
        required = symbols + ["SMH", "QQQ"]
    start = date.fromisoformat(cohort["signal_date"]) - timedelta(
        days=45 if program == "SEMICONDUCTOR_SHARED_RIDGE" else 10
    )
    out: dict[str, pd.Series] = {}
    for symbol in dict.fromkeys(required):
        out[symbol] = _normalize_series(loader(symbol, start, asof))
    return out


def _late_first_registration(cohort: dict[str, Any], entry_ts: pd.Timestamp) -> dict[str, Any] | None:
    # Check the original timestamp on every advance, including existing cohorts:
    # a late cohort can be first stored before the entry bar appears in the tape.
    registered = pd.Timestamp(cohort["first_registered_at"])
    if registered.tzinfo is None:
        raise RuntimeError("forward first_registered_at must be timezone-aware")
    entry_open = pd.Timestamp(
        f"{entry_ts.date().isoformat()} 09:30:00", tz="America/New_York"
    ).tz_convert("UTC")
    if registered.tz_convert("UTC") < entry_open:
        return None
    return {
        **cohort,
        "status": "LATE_REGISTRATION_REJECTED",
        "resolution": {
            "reason": "first ledger registration was not before next-session regular market open",
            "entry_date": entry_ts.date().isoformat(),
            "entry_open_utc": entry_open.isoformat(),
        },
    }


def _resolve_homebuilders(cohort: dict[str, Any], prices: dict[str, pd.Series], is_new: bool) -> dict[str, Any]:
    symbols = list(cohort["symbols"])
    calendar = _common_calendar(prices, symbols + ["ITB", "QQQ"])
    entry = _first_entry(calendar, cohort["signal_date"], int(cohort["execution_delay_sessions"]))
    if entry is None:
        return {**cohort, "status": "AWAITING_ENTRY_SESSION", "resolution": None}
    entry_i, entry_ts = entry
    late = _late_first_registration(cohort, entry_ts)
    if late is not None:
        return late
    horizons = cohort["horizon_sessions_by_symbol"]
    matured = {s: entry_i + int(horizons[s]) < len(calendar) for s in symbols}
    if is_new and any(matured.values()):
        return {
            **cohort,
            "status": "LATE_REGISTRATION_REJECTED",
            "resolution": {
                "reason": "designated prospective outcome was already observable at first ledger registration",
                "entry_date": entry_ts.date().isoformat(),
            },
        }

    rows: list[dict[str, Any]] = []
    for symbol in symbols:
        horizon = int(horizons[symbol])
        exit_i = entry_i + horizon
        if exit_i >= len(calendar):
            mark_ts = calendar[-1]
            gross = _ret_bps(prices[symbol], entry_ts, mark_ts)
            net = gross - float(cohort["stock_round_trip_cost_bps"])
            itb = _ret_bps(prices["ITB"], entry_ts, mark_ts)
            qqq = _ret_bps(prices["QQQ"], entry_ts, mark_ts)
            rows.append({
                "symbol": symbol,
                "status": "OPEN",
                "horizon_sessions": horizon,
                "entry_date": entry_ts.date().isoformat(),
                "sessions_completed": max(0, len(calendar) - 1 - entry_i),
                "current_mark": {
                    "nonterminal": True,
                    "mark_date": mark_ts.date().isoformat(),
                    "gross_return_bps": round(gross, 4),
                    "net_if_flattened_now_bps": round(net, 4),
                    "itb_return_bps": round(itb, 4),
                    "qqq_return_bps": round(qqq, 4),
                    "matched_excess_vs_itb_bps": round(net - itb, 4),
                    "opportunity_excess_vs_qqq_bps": round(net - qqq, 4),
                    "net_positive": bool(net > 0),
                },
                "admission_score_fixed20_net25_bps": cohort.get("admission_score_fixed20_net25_bps", {}).get(symbol),
            })
            continue
        exit_ts = calendar[exit_i]
        gross = _ret_bps(prices[symbol], entry_ts, exit_ts)
        net = gross - float(cohort["stock_round_trip_cost_bps"])
        itb = _ret_bps(prices["ITB"], entry_ts, exit_ts)
        qqq = _ret_bps(prices["QQQ"], entry_ts, exit_ts)
        rows.append({
            "symbol": symbol,
            "status": "RESOLVED",
            "horizon_sessions": horizon,
            "entry_date": entry_ts.date().isoformat(),
            "exit_date": exit_ts.date().isoformat(),
            "gross_return_bps": round(gross, 4),
            "net_return_bps": round(net, 4),
            "itb_return_bps": round(itb, 4),
            "qqq_return_bps": round(qqq, 4),
            "excess_vs_itb_bps": round(net - itb, 4),
            "excess_vs_qqq_bps": round(net - qqq, 4),
            "net_positive": bool(net > 0),
            "admission_score_fixed20_net25_bps": cohort.get("admission_score_fixed20_net25_bps", {}).get(symbol),
        })

    resolved = [r for r in rows if r["status"] == "RESOLVED"]
    status = "RESOLVED" if len(resolved) == len(rows) else ("PARTIALLY_RESOLVED" if resolved else "OPEN")
    summary = None
    if resolved:
        summary = {
            "resolved_observations": len(resolved),
            "positive_observations": sum(1 for r in resolved if r["net_positive"]),
            "mean_net_return_bps": round(sum(r["net_return_bps"] for r in resolved) / len(resolved), 4),
            "mean_excess_vs_itb_bps": round(sum(r["excess_vs_itb_bps"] for r in resolved) / len(resolved), 4),
            "mean_excess_vs_qqq_bps": round(sum(r["excess_vs_qqq_bps"] for r in resolved) / len(resolved), 4),
        }
    current_rows = []
    for row in rows:
        if row["status"] == "RESOLVED":
            current_rows.append({
                "predicted": row.get("admission_score_fixed20_net25_bps"),
                "net": row.get("net_return_bps"),
                "excess": row.get("excess_vs_itb_bps"),
                "positive": row.get("net_positive"),
            })
        else:
            mark = row.get("current_mark") or {}
            current_rows.append({
                "predicted": row.get("admission_score_fixed20_net25_bps"),
                "net": mark.get("net_if_flattened_now_bps"),
                "excess": mark.get("matched_excess_vs_itb_bps"),
                "positive": mark.get("net_positive"),
            })
    usable = [row for row in current_rows if row["predicted"] is not None and row["net"] is not None]
    current_metrics = _prediction_metrics(
        [float(row["predicted"]) for row in usable],
        [float(row["net"]) for row in usable],
    )
    excess_values = [float(row["excess"]) for row in current_rows if row["excess"] is not None]
    current_metrics.update({
        "nonterminal": status != "RESOLVED",
        "mean_matched_excess_vs_itb_bps": None if not excess_values else round(sum(excess_values) / len(excess_values), 4),
        "net_positive_hit_rate": None if not current_rows else round(sum(bool(row["positive"]) for row in current_rows) / len(current_rows), 6),
    })
    required = symbols + ["ITB", "QQQ"]
    return {
        **cohort,
        "status": status,
        "source_health": _source_health(prices, required),
        "resolution": {
            "common_entry_date": entry_ts.date().isoformat(),
            "common_market_latest_date": calendar[-1].date().isoformat() if len(calendar) else None,
            "observations": rows,
            "summary": summary,
            "current_mark_metrics": current_metrics,
        },
    }



def _normalize_weights(raw: dict[str, float], symbols: list[str]) -> dict[str, float]:
    cleaned = {s: float(raw.get(s, 0.0)) for s in symbols if float(raw.get(s, 0.0)) > 0}
    total = sum(cleaned.values())
    if total <= 0:
        raise RuntimeError("weight expression has zero gross weight")
    return {s: cleaned.get(s, 0.0) / total for s in symbols}


def _linear_rank_weights(
    predictions: dict[str, float],
    symbols: list[str],
) -> dict[str, float]:
    ordered = sorted(
        symbols,
        key=lambda s: (float(predictions.get(s, float("-inf"))), s),
    )
    if any(s not in predictions for s in symbols):
        missing = [s for s in symbols if s not in predictions]
        raise RuntimeError(f"linear-rank variant missing predictions: {missing}")
    rank = {symbol: float(i + 1) for i, symbol in enumerate(ordered)}
    return _normalize_weights(rank, symbols)


def _inverse_vol_weights(
    prices: dict[str, pd.Series],
    symbols: list[str],
    signal_date: str,
    rank_weights: dict[str, float] | None = None,
) -> dict[str, float]:
    cutoff = pd.Timestamp(signal_date)
    raw: dict[str, float] = {}
    for symbol in symbols:
        series = prices[symbol]
        history = series[series.index <= cutoff].pct_change(fill_method=None).dropna()
        history = history.tail(SEMICONDUCTOR_VOL_LOOKBACK_SESSIONS)
        if len(history) < SEMICONDUCTOR_VOL_MIN_SESSIONS:
            raise RuntimeError(
                f"rank-inverse-vol variant insufficient pre-signal history symbol={symbol} "
                f"rows={len(history)}"
            )
        vol = float(history.std(ddof=1))
        if not (vol > 0):
            raise RuntimeError(f"rank-inverse-vol variant invalid volatility symbol={symbol}")
        multiplier = 1.0 if rank_weights is None else float(rank_weights[symbol])
        raw[symbol] = multiplier / vol
    return _normalize_weights(raw, symbols)


def _attach_semiconductor_expression_variants(
    cohort: dict[str, Any],
    prices: dict[str, pd.Series],
) -> dict[str, Any]:
    if cohort.get("expression_variant_eligibility") != "PROSPECTIVE_VARIANTS_ELIGIBLE":
        return cohort
    if cohort.get("expression_variants"):
        return cohort
    symbols = list(cohort["symbols"])
    predictions = {
        str(k): float(v)
        for k, v in (cohort.get("predicted_fixed20_net_value_bps") or {}).items()
    }
    equal = {s: 1.0 / len(symbols) for s in symbols}
    linear_rank = _linear_rank_weights(predictions, symbols)
    rank_inverse_vol = _inverse_vol_weights(
        prices,
        symbols,
        str(cohort["signal_date"]),
        rank_weights=linear_rank,
    )
    incumbent = _normalize_weights(
        {
            str(k): float(v)
            for k, v in (cohort.get("ticker_book_weights_within_cohort") or {}).items()
        },
        symbols,
    )
    return {
        **cohort,
        "expression_variants": {
            "incumbent_frozen_book": {
                "weights_within_cohort": incumbent,
                "rule": "existing frozen ticker-book weights",
                "scientific_forward_credit": True,
            },
            "equal_weight": {
                "weights_within_cohort": equal,
                "rule": "equal weight across positive admitted symbols",
                "scientific_forward_credit": True,
            },
            "linear_prediction_rank": {
                "weights_within_cohort": linear_rank,
                "rule": "weights proportional to ascending positive prediction rank; largest prediction gets largest rank",
                "scientific_forward_credit": True,
            },
            "rank_x_inverse_vol": {
                "weights_within_cohort": rank_inverse_vol,
                "rule": (
                    "linear prediction-rank weight multiplied by inverse trailing "
                    f"{SEMICONDUCTOR_VOL_LOOKBACK_SESSIONS}-session pre-signal volatility"
                ),
                "scientific_forward_credit": True,
            },
        },
        "expression_variant_freeze": {
            "signal_date": str(cohort["signal_date"]),
            "volatility_information_cutoff": str(cohort["signal_date"]),
            "outcomes_observed_for_weight_construction": False,
            "retrospective_credit": False,
        },
    }


def _expression_variant_metrics(
    cohort: dict[str, Any],
    symbol_returns_bps: dict[str, float],
    smh_bps: float,
    qqq_bps: float,
    equal_weight_universe_bps: float,
    stock_cost_bps: float,
) -> dict[str, Any] | None:
    variants = cohort.get("expression_variants") or {}
    if not variants:
        return None
    industry_cost_bps = float(cohort["industry_round_trip_cost_bps"])
    out: dict[str, Any] = {}
    for name, spec in variants.items():
        weights = {
            str(k): float(v)
            for k, v in (spec.get("weights_within_cohort") or {}).items()
        }
        gross = sum(
            float(weights.get(symbol, 0.0)) * float(value)
            for symbol, value in symbol_returns_bps.items()
        )
        net = gross - float(stock_cost_bps)
        out[name] = {
            "ticker_book_gross_return_bps": round(gross, 4),
            "ticker_book_net_return_bps": round(net, 4),
            "excess_vs_smh_bps": round(net - smh_bps, 4),
            "excess_vs_smh_net_bps": round(net - (smh_bps - industry_cost_bps), 4),
            "comparison_cost_basis": {
                "excess_vs_smh_bps": "MIXED_TICKER_NET_MINUS_SMH_GROSS_LEGACY",
                "excess_vs_smh_net_bps": "MATCHED_TICKER_NET_MINUS_SMH_NET",
                "excess_vs_qqq_bps": "MIXED_TICKER_NET_MINUS_QQQ_GROSS_NO_QQQ_FEE",
                "excess_vs_equal_weight_universe_bps": "MIXED_TICKER_NET_MINUS_EQUAL_WEIGHT_GROSS",
                "excess_vs_equal_weight_universe_net_bps": "MATCHED_TICKER_NET_MINUS_EQUAL_WEIGHT_NET",
            },
            "excess_vs_qqq_bps": round(net - qqq_bps, 4),
            "excess_vs_equal_weight_universe_bps": round(
                net - equal_weight_universe_bps, 4
            ),
            "excess_vs_equal_weight_universe_net_bps": round(
                net - (equal_weight_universe_bps - stock_cost_bps), 4
            ),
            "scientific_forward_credit": bool(spec.get("scientific_forward_credit")),
        }
    return out



def _resolve_semiconductor(cohort: dict[str, Any], prices: dict[str, pd.Series], is_new: bool) -> dict[str, Any]:
    symbols = list(cohort["symbols"])
    calendar = _common_calendar(prices, symbols + ["SMH", "QQQ"])
    entry = _first_entry(calendar, cohort["signal_date"], int(cohort["execution_delay_sessions"]))
    if entry is None:
        return {**cohort, "status": "AWAITING_ENTRY_SESSION", "resolution": None}
    entry_i, entry_ts = entry
    late = _late_first_registration(cohort, entry_ts)
    if late is not None:
        return late
    horizon = int(cohort["holding_horizon_sessions"])
    exit_i = entry_i + horizon
    if is_new and exit_i < len(calendar):
        return {
            **cohort,
            "status": "LATE_REGISTRATION_REJECTED",
            "resolution": {
                "reason": "designated prospective outcome was already observable at first ledger registration",
                "entry_date": entry_ts.date().isoformat(),
            },
        }
    if exit_i >= len(calendar):
        mark_ts = calendar[-1]
        stock_cost = float(cohort["stock_round_trip_cost_bps"])
        predicted = cohort.get("predicted_fixed20_net_value_bps", {})
        marks: dict[str, dict[str, Any]] = {}
        for symbol in symbols:
            gross = _ret_bps(prices[symbol], entry_ts, mark_ts)
            net = gross - stock_cost
            pred = predicted.get(symbol)
            marks[symbol] = {
                "predicted_fixed20_net_value_bps": pred,
                "gross_return_bps": round(gross, 4),
                "net_if_flattened_now_bps": round(net, 4),
                "sign_hit_current": bool(net > 0),
                "partial_prediction_error_bps_nonterminal": None if pred is None else round(net - float(pred), 4),
            }
        smh = _ret_bps(prices["SMH"], entry_ts, mark_ts)
        qqq = _ret_bps(prices["QQQ"], entry_ts, mark_ts)
        ew = sum(float(row["gross_return_bps"]) for row in marks.values()) / len(marks)
        weights = cohort["ticker_book_weights_within_cohort"]
        ticker_gross = sum(float(weights.get(symbol, 0.0)) * float(marks[symbol]["gross_return_bps"]) for symbol in symbols)
        ticker_net = ticker_gross - stock_cost
        usable = [
            (float(row["predicted_fixed20_net_value_bps"]), float(row["net_if_flattened_now_bps"]))
            for row in marks.values()
            if row["predicted_fixed20_net_value_bps"] is not None
        ]
        metrics = _prediction_metrics([x[0] for x in usable], [x[1] for x in usable])
        variant_marks = _expression_variant_metrics(
            cohort,
            {symbol: float(row["gross_return_bps"]) for symbol, row in marks.items()},
            smh,
            qqq,
            ew,
            stock_cost,
        )
        metrics.update({
            "nonterminal": True,
            "mark_date": mark_ts.date().isoformat(),
            "ticker_positive_hit_rate": round(sum(bool(row["sign_hit_current"]) for row in marks.values()) / len(marks), 6),
            "ticker_book_net_if_flattened_now_bps": round(ticker_net, 4),
            "ticker_book_matched_excess_vs_smh_bps": round(ticker_net - smh, 4),
            "ticker_book_matched_excess_vs_smh_net_if_flattened_now_bps": round(
                ticker_net - (smh - float(cohort["industry_round_trip_cost_bps"])), 4
            ),
            "ticker_book_opportunity_excess_vs_qqq_bps": round(ticker_net - qqq, 4),
            "ticker_book_excess_vs_equal_weight_universe_bps": round(ticker_net - ew, 4),
            "ticker_book_excess_vs_equal_weight_universe_net_if_flattened_now_bps": round(
                ticker_net - (ew - stock_cost), 4
            ),
            "comparison_cost_basis": {
                "ticker_book_matched_excess_vs_smh_bps": "MIXED_TICKER_NET_MINUS_SMH_GROSS_LEGACY",
                "ticker_book_matched_excess_vs_smh_net_if_flattened_now_bps": "MATCHED_BOTH_NET_IF_FLATTENED_NOW",
                "ticker_book_opportunity_excess_vs_qqq_bps": "MIXED_TICKER_NET_MINUS_QQQ_GROSS_NO_QQQ_FEE",
                "ticker_book_excess_vs_equal_weight_universe_bps": "MIXED_TICKER_NET_MINUS_EQUAL_WEIGHT_GROSS",
                "ticker_book_excess_vs_equal_weight_universe_net_if_flattened_now_bps": "MATCHED_BOTH_NET_IF_FLATTENED_NOW",
            },
            "smh_net_if_flattened_now_bps": round(
                smh - float(cohort["industry_round_trip_cost_bps"]), 4
            ),
            "equal_weight_universe_net_if_flattened_now_bps": round(ew - stock_cost, 4),
            "smh_return_bps": round(smh, 4),
            "qqq_return_bps": round(qqq, 4),
            "equal_weight_universe_return_bps": round(ew, 4),
            "calibration_interpretation": "partial-horizon diagnostic only; terminal fixed20 calibration remains authoritative",
        })
        required = symbols + ["SMH", "QQQ"]
        return {
            **cohort,
            "status": "OPEN",
            "source_health": _source_health(prices, required),
            "resolution": {
                "entry_date": entry_ts.date().isoformat(),
                "horizon_sessions": horizon,
                "sessions_completed": max(0, len(calendar) - 1 - entry_i),
                "common_market_latest_date": calendar[-1].date().isoformat() if len(calendar) else None,
                "current_ticker_marks": marks,
                "current_mark_metrics": metrics,
                "expression_variant_marks": variant_marks,
            },
        }

    exit_ts = calendar[exit_i]
    stock_cost = float(cohort["stock_round_trip_cost_bps"])
    realized: dict[str, dict[str, Any]] = {}
    for symbol in symbols:
        gross = _ret_bps(prices[symbol], entry_ts, exit_ts)
        net = gross - stock_cost
        pred = cohort.get("predicted_fixed20_net_value_bps", {}).get(symbol)
        realized[symbol] = {
            "gross_return_bps": round(gross, 4),
            "net_return_bps": round(net, 4),
            "predicted_net_value_bps": pred,
            "prediction_error_bps": None if pred is None else round(net - float(pred), 4),
            "sign_hit": bool(net > 0),
        }

    weights = cohort["ticker_book_weights_within_cohort"]
    ticker_gross = sum(float(weights.get(s, 0.0)) * realized[s]["gross_return_bps"] for s in symbols)
    ticker_net = ticker_gross - stock_cost
    smh = _ret_bps(prices["SMH"], entry_ts, exit_ts)
    qqq = _ret_bps(prices["QQQ"], entry_ts, exit_ts)
    ew13 = sum(realized[s]["gross_return_bps"] for s in symbols) / len(symbols)
    ew13_net = ew13 - stock_cost
    industry_net = smh - float(cohort["industry_round_trip_cost_bps"])
    abs_errors = [abs(float(v["prediction_error_bps"])) for v in realized.values() if v["prediction_error_bps"] is not None]
    usable = [
        (float(v["predicted_net_value_bps"]), float(v["net_return_bps"]))
        for v in realized.values()
        if v["predicted_net_value_bps"] is not None
    ]
    terminal_metrics = _prediction_metrics([x[0] for x in usable], [x[1] for x in usable])
    variant_results = _expression_variant_metrics(
        cohort,
        {symbol: float(row["gross_return_bps"]) for symbol, row in realized.items()},
        smh,
        qqq,
        ew13,
        stock_cost,
    )
    required = symbols + ["SMH", "QQQ"]

    return {
        **cohort,
        "status": "RESOLVED",
        "source_health": _source_health(prices, required),
        "resolution": {
            "entry_date": entry_ts.date().isoformat(),
            "exit_date": exit_ts.date().isoformat(),
            "horizon_sessions": horizon,
            "ticker_observations": realized,
            "ticker_book_gross_return_bps": round(ticker_gross, 4),
            "ticker_book_net_return_bps": round(ticker_net, 4),
            "industry_book_smh_net_return_bps": round(industry_net, 4),
            "benchmarks": {
                "cash_return_bps": 0.0,
                "smh_buy_and_hold_return_bps": round(smh, 4),
                "qqq_buy_and_hold_return_bps": round(qqq, 4),
                "equal_weight_13_return_bps": round(ew13, 4),
                "equal_weight_13_net_return_bps": round(ew13_net, 4),
                "smh_buy_and_hold_net_return_bps": round(industry_net, 4),
            },
            "ticker_book_excess_vs_smh_bps": round(ticker_net - smh, 4),
            "ticker_book_excess_vs_smh_net_bps": round(ticker_net - industry_net, 4),
            "comparison_cost_basis": {
                "ticker_book_excess_vs_smh_bps": "MIXED_TICKER_NET_MINUS_SMH_GROSS_LEGACY",
                "ticker_book_excess_vs_smh_net_bps": "MATCHED_TICKER_NET_MINUS_SMH_NET",
                "ticker_book_excess_vs_qqq_bps": "MIXED_TICKER_NET_MINUS_QQQ_GROSS_NO_QQQ_FEE",
                "ticker_book_excess_vs_equal_weight_13_bps": "MIXED_TICKER_NET_MINUS_EQUAL_WEIGHT_GROSS",
                "ticker_book_excess_vs_equal_weight_13_net_bps": "MATCHED_TICKER_NET_MINUS_EQUAL_WEIGHT_NET",
            },
            "ticker_book_excess_vs_qqq_bps": round(ticker_net - qqq, 4),
            "ticker_book_excess_vs_equal_weight_13_bps": round(ticker_net - ew13, 4),
            "ticker_book_excess_vs_equal_weight_13_net_bps": round(ticker_net - ew13_net, 4),
            "ticker_book_excess_vs_cash_bps": round(ticker_net, 4),
            "ticker_positive_hit_rate": round(sum(1 for v in realized.values() if v["sign_hit"]) / len(realized), 6),
            "prediction_mae_bps": None if not abs_errors else round(sum(abs_errors) / len(abs_errors), 4),
            "rank_ic_spearman": terminal_metrics["rank_ic_spearman"],
            "calibration_intercept_bps": terminal_metrics["calibration_intercept_bps"],
            "calibration_slope": terminal_metrics["calibration_slope"],
            "expression_variant_results": variant_results,
        },
    }


def _advance_cohort(cohort: dict[str, Any], is_new: bool, asof: date, loader: Callable[[str, date, date], pd.Series]) -> dict[str, Any]:
    if cohort.get("status") in {"RESOLVED", "LATE_REGISTRATION_REJECTED"}:
        return cohort
    prices = _prices_for(cohort, asof, loader)
    if cohort["program_id"] == "HOMEBUILDERS":
        return _resolve_homebuilders(cohort, prices, is_new)
    cohort = _attach_semiconductor_expression_variants(cohort, prices)
    return _resolve_semiconductor(cohort, prices, is_new)


def _summary(cohorts: list[dict[str, Any]]) -> dict[str, Any]:
    out: dict[str, Any] = {}
    for program in sorted(SUPPORTED):
        rows = [c for c in cohorts if c["program_id"] == program]
        resolved = [c for c in rows if c["status"] == "RESOLVED"]
        out[program] = {
            "registered_cohorts": len(rows),
            "resolved_cohorts": len(resolved),
            "open_cohorts": sum(c["status"] in {"REGISTERED", "AWAITING_ENTRY_SESSION", "OPEN", "PARTIALLY_RESOLVED"} for c in rows),
            "late_registration_rejections": sum(c["status"] == "LATE_REGISTRATION_REJECTED" for c in rows),
            "minimum_resolved_for_promotion": CONTRACTS[program]["minimum_resolved_for_promotion"],
            "promotion_authority": False,
        }
        if program == "HOMEBUILDERS":
            obs = []
            for c in rows:
                obs.extend(((c.get("resolution") or {}).get("observations") or []))
            done = [r for r in obs if r.get("status") == "RESOLVED"]
            out[program]["resolved_observations"] = len(done)
            out[program]["positive_hit_rate"] = None if not done else round(sum(bool(r["net_positive"]) for r in done) / len(done), 6)
            out[program]["mean_excess_vs_itb_bps"] = None if not done else round(sum(float(r["excess_vs_itb_bps"]) for r in done) / len(done), 4)
        else:
            if resolved:
                out[program]["mean_ticker_book_excess_vs_smh_bps"] = round(
                    sum(float(c["resolution"]["ticker_book_excess_vs_smh_bps"]) for c in resolved) / len(resolved), 4
                )
                out[program]["mean_ticker_positive_hit_rate"] = round(
                    sum(float(c["resolution"]["ticker_positive_hit_rate"]) for c in resolved) / len(resolved), 6
                )
            else:
                out[program]["mean_ticker_book_excess_vs_smh_bps"] = None
                out[program]["mean_ticker_positive_hit_rate"] = None
    return out


def _matched_after_cost_projections(cohorts: list[dict[str, Any]]) -> dict[str, dict[str, Any]]:
    """Read-only matched-cost view of immutable resolved Ridge outcomes.

    A previously RESOLVED cohort is never rerun or rewritten merely because
    new reporting fields were introduced. This projection uses only frozen
    published returns and the cohort's original cost contract.
    """
    out: dict[str, dict[str, Any]] = {}
    for cohort in cohorts:
        if cohort.get("program_id") != "SEMICONDUCTOR_SHARED_RIDGE" or cohort.get("status") != "RESOLVED":
            continue
        identity = str(cohort["cohort_id"])
        result = cohort.get("resolution") or {}
        benchmarks = result.get("benchmarks") or {}
        members = cohort.get("symbols")
        # The legacy terminal resolver averages only positive selected names,
        # despite naming that return equal_weight_13. Do not upgrade that
        # selected-positive average to a full-13 matched control for a partial
        # breadth cohort. Preserve its immutable original terminal result.
        if (not isinstance(members, list) or len(members) != 13
                or any(type(s) is not str for s in members)
                or set(members) != FROZEN_SEMICONDUCTOR_UNIVERSE):
            out[identity] = {
                "status": "FULL_13_EQUAL_WEIGHT_CONTROL_NOT_OBSERVED",
                "positive_member_count": len(members) if isinstance(members, list) else None,
                "original_resolution_mutated": False,
                "alpha_or_promotion_authority": False,
            }
            continue
        keys = (
            (result, "ticker_book_net_return_bps"),
            (benchmarks, "equal_weight_13_return_bps"),
            (benchmarks, "smh_buy_and_hold_return_bps"),
            (cohort, "stock_round_trip_cost_bps"),
            (cohort, "industry_round_trip_cost_bps"),
        )
        if any(not isinstance(source.get(key), (int, float)) or isinstance(source.get(key), bool)
               for source, key in keys):
            out[identity] = {"status": "MISSING_FROZEN_COST_OR_GROSS_RETURN_NO_PROJECTION"}
            continue
        net, ew_gross, smh_gross, stock_cost, industry_cost = (
            float(source[key]) for source, key in keys
        )
        if not all(math.isfinite(v) for v in (net, ew_gross, smh_gross, stock_cost, industry_cost)):
            out[identity] = {"status": "NONFINITE_FROZEN_INPUT_NO_PROJECTION"}
            continue
        ew_net, smh_net = ew_gross - stock_cost, smh_gross - industry_cost
        out[identity] = {
            "status": "DERIVED_FROM_FROZEN_RESOLVED_COHORT_NO_OUTCOME_BACKFILL",
            "ticker_book_net_return_bps": round(net, 4),
            "equal_weight_13_net_return_bps": round(ew_net, 4),
            "smh_net_return_bps": round(smh_net, 4),
            "ticker_minus_equal_weight_13_net_bps": round(net - ew_net, 4),
            "ticker_minus_smh_net_bps": round(net - smh_net, 4),
            "stock_round_trip_cost_bps": stock_cost,
            "smh_round_trip_cost_bps": industry_cost,
            "original_resolution_mutated": False,
            "alpha_or_promotion_authority": False,
        }
    return out



def _homebuilders_cost_basis_projections(cohorts: list[dict[str, Any]]) -> dict[str, dict[str, Any]]:
    """Label immutable Homebuilders returns without inventing an ITB/QQQ fee."""
    out: dict[str, dict[str, Any]] = {}
    for cohort in cohorts:
        if cohort.get("program_id") != "HOMEBUILDERS" or cohort.get("status") not in {"RESOLVED", "PARTIALLY_RESOLVED"}:
            continue
        identity = str(cohort.get("cohort_id") or "")
        if not identity:
            continue
        resolution = cohort.get("resolution")
        rows = resolution.get("observations") if isinstance(resolution, dict) else None
        if not isinstance(rows, list):
            out[identity] = {"status": "MISSING_FROZEN_OBSERVATIONS_NO_PROJECTION"}
            continue
        resolved = [row for row in rows if isinstance(row, dict) and row.get("status") == "RESOLVED"]
        if not resolved:
            continue
        stock_cost = cohort.get("stock_round_trip_cost_bps")
        numeric = [stock_cost] + [row.get(key) for row in resolved for key in (
            "net_return_bps", "itb_return_bps", "qqq_return_bps",
            "excess_vs_itb_bps", "excess_vs_qqq_bps")]
        if any(isinstance(value, bool) or not isinstance(value, (int, float))
               or not math.isfinite(value) for value in numeric):
            out[identity] = {"status": "INVALID_FROZEN_RETURN_OR_COST_NO_PROJECTION"}
            continue
        n = len(resolved)
        stock_net = sum(float(row["net_return_bps"]) for row in resolved) / n
        itb_gross = sum(float(row["itb_return_bps"]) for row in resolved) / n
        qqq_gross = sum(float(row["qqq_return_bps"]) for row in resolved) / n
        legacy_itb = sum(float(row["excess_vs_itb_bps"]) for row in resolved) / n
        legacy_qqq = sum(float(row["excess_vs_qqq_bps"]) for row in resolved) / n
        out[identity] = {
            "status": "DERIVED_MIXED_COST_ONLY_BENCHMARK_FEES_UNFROZEN",
            "observation_unit": "PER_SYMBOL_FROZEN_HORIZON_MEAN_NOT_FUNDED_PORTFOLIO",
            "funded_portfolio_nav_return_bps": None,
            "resolved_observations": n,
            "stock_net_mean_bps": round(stock_net, 4),
            "itb_gross_mean_bps": round(itb_gross, 4),
            "qqq_gross_mean_bps": round(qqq_gross, 4),
            "legacy_stock_net_minus_itb_gross_mean_bps": round(legacy_itb, 4),
            "legacy_stock_net_minus_qqq_gross_mean_bps": round(legacy_qqq, 4),
            "matched_stock_net_minus_itb_net_mean_bps": None,
            "matched_stock_net_minus_qqq_net_mean_bps": None,
            "stock_round_trip_cost_bps": float(stock_cost),
            "itb_round_trip_cost_bps": None,
            "qqq_round_trip_cost_bps": None,
            "comparison_cost_basis": "STOCK_NET_MINUS_BENCHMARK_GROSS_LEGACY_NOT_MATCHED_AFTER_COST",
            "original_resolution_mutated": False,
            "alpha_or_promotion_authority": False,
        }
    return out


def _observed_market_data_asof(cohorts: list[dict[str, Any]], requested: date) -> str:
    """Return the latest date supported by every active cohort's common tape.

    The requested UTC date can be ahead of the latest completed market close. Using
    it as market_data_asof overstates freshness, so active cohorts with explicit
    common_market_latest_date govern. Resolved cohorts no longer constrain current
    freshness because their terminal outcome is already fixed.
    """
    active = {"REGISTERED", "AWAITING_ENTRY_SESSION", "OPEN", "PARTIALLY_RESOLVED"}
    observed: list[str] = []
    for cohort in cohorts:
        if str(cohort.get("status") or "") not in active:
            continue
        latest = str(((cohort.get("resolution") or {}).get("common_market_latest_date") or ""))[:10]
        if latest:
            observed.append(latest)
    return min(observed) if observed else requested.isoformat()


def build(
    adapter_dir: Path,
    prior: dict[str, Any] | None,
    asof: date,
    now_iso: str,
    loader: Callable[[str, date, date], pd.Series] = _download_close,
) -> dict[str, Any]:
    # Prior first-seen timestamps are scientific chronology. Dict-comprehension
    # last-write-wins would silently replace a duplicate immutable cohort ID
    # with a different first_registered_at and change forward eligibility.
    prior_rows = (prior or {}).get("cohorts") or []
    if not isinstance(prior_rows, list):
        raise RuntimeError("INVALID_PRIOR_COHORT_ROWS")
    existing = {}
    for row in prior_rows:
        if not isinstance(row, dict) or not isinstance(row.get("cohort_id"), str) or not row["cohort_id"]:
            raise RuntimeError("INVALID_PRIOR_COHORT_ID")
        identity = row["cohort_id"]
        if identity in existing:
            raise RuntimeError("DUPLICATE_PRIOR_COHORT_ID")
        existing[identity] = dict(row)
    discovered: dict[str, dict[str, Any]] = {}
    for filename in ("homebuilders.json", "semiconductor_shared_ridge.json"):
        path = adapter_dir / filename
        if not path.is_file():
            continue
        adapter, digest = _adapter(path)
        cohort = _new_cohort(adapter, digest, now_iso)
        if cohort is not None:
            discovered[cohort["cohort_id"]] = cohort

    cohorts: list[dict[str, Any]] = []
    for cohort_id in sorted(set(existing) | set(discovered)):
        is_new = cohort_id not in existing
        cohort = discovered[cohort_id] if is_new else existing[cohort_id]
        cohorts.append(_advance_cohort(cohort, is_new, asof, loader))

    observed_asof = _observed_market_data_asof(cohorts, asof)
    source_health = {
        str(cohort.get("program_id")): cohort.get("source_health")
        for cohort in cohorts
        if cohort.get("source_health")
    }
    lagging = {
        program: health.get("lagging_symbols_vs_source_max")
        for program, health in source_health.items()
        if health.get("lagging_symbols_vs_source_max")
    }
    return {
        "schema": SCHEMA,
        "generated_at": now_iso,
        "requested_market_data_asof": asof.isoformat(),
        "market_data_asof": observed_asof,
        "freshness": {
            "requested_asof": asof.isoformat(),
            "observed_common_asof": observed_asof,
            "in_progress_session_excluded": True,
            "completed_session_cutoff_rule": "Before 18:30 America/New_York, exclude the current calendar date from daily-bar scoring.",
            "source_health_by_program": source_health,
            "lagging_symbols_by_program": lagging,
            "freshness_gap_visible": observed_asof < asof.isoformat(),
            "freshness_gap_note": "A requested/observed gap may be a non-session day; consumers must compare against the expected completed exchange session before classifying stale data.",
        },
        "cohorts": cohorts,
        "matched_after_cost_projections": _matched_after_cost_projections(cohorts),
        "homebuilders_cost_basis_projections": _homebuilders_cost_basis_projections(cohorts),
        "summary": _summary(cohorts),
        "boundaries": {
            "research_only": True,
            "broker_action": False,
            "live_trading_change": False,
            "allocation_authority": False,
            "promotion_authority": False,
            "no_outcome_backfill_after_maturity": True,
            "signal_or_horizon_mutation": False,
        },
    }


def self_test() -> None:
    # Nested JSON duplicates and nonfinite constants cannot be trusted adapter
    # identities even if a last-wins parser would retain a valid-looking key.
    with tempfile.TemporaryDirectory() as source_dir:
        adapter_path = Path(source_dir) / "adapter.json"
        for raw, code in [
            ('{"schema":"foundry.forward_program_adapter.v1","schema":"bad"}', "FORWARD_ADAPTER_DUPLICATE_JSON_KEY"),
            ('{"schema":"foundry.forward_program_adapter.v1","program_id":"HOMEBUILDERS","signal":{"score":NaN}}', "FORWARD_ADAPTER_NONFINITE_JSON_CONSTANT"),
        ]:
            adapter_path.write_text(raw, encoding="utf-8")
            try:
                _adapter(adapter_path)
                raise AssertionError("ambiguous/nonfinite adapter JSON admitted")
            except RuntimeError as exc:
                assert code in str(exc)
    # An existing first-seen clock must not be rewritten by nested last-wins
    # JSON, even when the cohort_id itself appears only once.
    with tempfile.TemporaryDirectory() as prior_dir:
        prior_path = Path(prior_dir) / "prior.json"
        for raw, code in [
            ('{"cohorts":[{"cohort_id":"x","first_registered_at":"old","first_registered_at":"new"}]}', "FORWARD_ADAPTER_DUPLICATE_JSON_KEY"),
            ('{"cohorts":[{"mark":NaN}]}', "FORWARD_ADAPTER_NONFINITE_JSON_CONSTANT"),
            ('[{"cohorts":[]}]', "FORWARD_PRIOR_ROOT_NOT_OBJECT"),
        ]:
            prior_path.write_text(raw, encoding="utf-8")
            try:
                _read_json(prior_path)
                raise AssertionError("ambiguous prior first-seen JSON admitted")
            except RuntimeError as exc:
                assert code in str(exc)
    for bad_date in ("2026-09-11junk", "2026-02-30", "2026-9-11"):
        bad_adapter = {
            "program_id": "HOMEBUILDERS", "signal_date": bad_date,
            "signal": {"admitted_symbols": ["CCS"],
                       "duration_horizon_sessions_by_symbol": {"CCS": 5}},
        }
        try:
            _new_cohort(bad_adapter, "test", "2026-09-12T00:00:00Z")
            raise AssertionError("malformed frozen signal date admitted")
        except RuntimeError as exc:
            assert "FORWARD_ADAPTER_SIGNAL_DATE_INVALID" in str(exc)
    assert _canonical_signal_date("2026-09-11") == "2026-09-11"
    # A duplicated Homebuilders ticker used to count as two independent
    # observations; bool/zero/fractional horizons could distort frozen exits.
    home_signal = {
        "admitted_symbols": ["CCS", "DHI"],
        "duration_horizon_sessions_by_symbol": {"CCS": 5, "DHI": 10},
        "predicted_fixed20_net25_bps": {"CCS": 120.0, "DHI": -25.0},
    }
    home_adapter = {
        "program_id": "HOMEBUILDERS",
        "signal_date": "2026-09-11",
        "signal": home_signal,
        "timing": {"candidate_holding_horizons_sessions": [5, 10]},
    }
    admitted_home = _new_cohort(home_adapter, "test", "2026-09-11T00:00:00Z")
    assert admitted_home is not None
    assert admitted_home["symbols"] == ["CCS", "DHI"]
    assert admitted_home["horizon_sessions_by_symbol"] == {"CCS": 5, "DHI": 10}
    for bad_signal, code in [
        ({**home_signal, "admitted_symbols": ["CCS", "CCS"]},
         "FORWARD_HOMEBUILDERS_DUPLICATE_SYMBOL"),
        ({**home_signal, "admitted_symbols": ["CCS", ""]},
         "FORWARD_HOMEBUILDERS_SYMBOL_INVALID"),
        ({**home_signal, "admitted_symbols": []},
         "FORWARD_HOMEBUILDERS_SYMBOL_INVALID"),
        ({**home_signal, "admitted_symbols": False},
         "FORWARD_HOMEBUILDERS_SYMBOL_INVALID"),
        ({**home_signal, "admitted_symbols": ["CCS", "ccs"]},
         "FORWARD_HOMEBUILDERS_SYMBOL_INVALID"),
        ({**home_signal, "admitted_symbols": ["CCS", "CCS "]},
         "FORWARD_HOMEBUILDERS_SYMBOL_INVALID"),
        ({**home_signal, "admitted_symbols": ["CCS", "CCS\u200b"]},
         "FORWARD_HOMEBUILDERS_SYMBOL_INVALID"),
        ({**home_signal, "duration_horizon_sessions_by_symbol": {"CCS": 5}},
         "FORWARD_HOMEBUILDERS_HORIZON_MEMBERSHIP_MISMATCH"),
        ({**home_signal, "duration_horizon_sessions_by_symbol": {"CCS": 5, "DHI": 10, "X": 2}},
         "FORWARD_HOMEBUILDERS_HORIZON_MEMBERSHIP_MISMATCH"),
        ({**home_signal, "duration_horizon_sessions_by_symbol": {"CCS": 0, "DHI": 10}},
         "FORWARD_HOMEBUILDERS_HORIZON_INVALID"),
        ({**home_signal, "duration_horizon_sessions_by_symbol": {"CCS": -1, "DHI": 10}},
         "FORWARD_HOMEBUILDERS_HORIZON_INVALID"),
        ({**home_signal, "duration_horizon_sessions_by_symbol": {"CCS": 1.5, "DHI": 10}},
         "FORWARD_HOMEBUILDERS_HORIZON_INVALID"),
        ({**home_signal, "duration_horizon_sessions_by_symbol": {"CCS": True, "DHI": 10}},
         "FORWARD_HOMEBUILDERS_HORIZON_INVALID"),
        ({**home_signal, "predicted_fixed20_net25_bps": {"CCS": 120.0}},
         "FORWARD_HOMEBUILDERS_PREDICTION_SYMBOL_MISMATCH"),
        ({**home_signal, "predicted_fixed20_net25_bps": {"CCS": 120.0, "DHI": -25.0, "X": 5.0}},
         "FORWARD_HOMEBUILDERS_PREDICTION_SYMBOL_MISMATCH"),
        ({**home_signal, "predicted_fixed20_net25_bps": {"CCS": 120.0, "DHI": float("nan")}},
         "FORWARD_HOMEBUILDERS_PREDICTION_INVALID"),
        ({**home_signal, "predicted_fixed20_net25_bps": {"CCS": True, "DHI": -25.0}},
         "FORWARD_HOMEBUILDERS_PREDICTION_INVALID"),
    ]:
        try:
            _new_cohort({**home_adapter, "signal": bad_signal}, "test", "2026-09-11T00:00:00Z")
            raise AssertionError("ambiguous Homebuilders frozen cohort admitted")
        except RuntimeError as exc:
            assert code in str(exc)
    for bad_timing, code in [
        ({"candidate_holding_horizons_sessions": [5]},
         "FORWARD_HOMEBUILDERS_HORIZON_OUTSIDE_FROZEN_ENVELOPE"),
        ({"candidate_holding_horizons_sessions": [5, 10, 0]},
         "FORWARD_HOMEBUILDERS_ALLOWED_HORIZON_ENVELOPE_INVALID"),
        ({"candidate_holding_horizons_sessions": [5, True]},
         "FORWARD_HOMEBUILDERS_ALLOWED_HORIZON_ENVELOPE_INVALID"),
        ({}, "FORWARD_HOMEBUILDERS_ALLOWED_HORIZON_ENVELOPE_INVALID"),
    ]:
        try:
            _new_cohort({**home_adapter, "timing": bad_timing}, "test", "2026-09-11T00:00:00Z")
            raise AssertionError("Homebuilders duration outside frozen envelope admitted")
        except RuntimeError as exc:
            assert code in str(exc)
    # Frozen positive-symbol membership and ticker-book weights must match.
    # A foreign weight used to dilute the realized book without a signal,
    # and a missing positive weight used to silently drop a position.
    weight_adapter = {
        "program_id": "SEMICONDUCTOR_SHARED_RIDGE",
        "signal_date": "2026-10-01",
        "signal": {
            "positive_symbols": ["AAA", "BBB"],
            "predicted_fixed20_net_value_bps": {"AAA": 100.0, "BBB": 200.0},
        },
        "validation": {"scientific_forward_credit": True},
        "paper_action": {"ticker_book": {
            "cohort_target_weights_nav": {"AAA": 0.02, "BBB": 0.03},
        }},
    }
    clean_weight_cohort = _new_cohort(weight_adapter, "test", "2026-10-01T00:00:00Z")
    assert clean_weight_cohort is not None
    assert set(clean_weight_cohort["ticker_book_weights_within_cohort"]) == {"AAA", "BBB"}
    assert abs(sum(clean_weight_cohort["ticker_book_weights_within_cohort"].values()) - 1.0) < 1e-12
    for bad_weights, code in [
        ({"AAA": 0.02, "FOREIGN": 0.03}, "FORWARD_COHORT_TICKER_BOOK_SYMBOL_MISMATCH"),
        ({"AAA": 0.02}, "FORWARD_COHORT_TICKER_BOOK_SYMBOL_MISMATCH"),
        ({"AAA": 0.02, "BBB": 0.0}, "FORWARD_COHORT_TICKER_BOOK_WEIGHT_INVALID"),
        ({"AAA": 0.02, "BBB": float("nan")}, "FORWARD_COHORT_TICKER_BOOK_WEIGHT_INVALID"),
        ({"AAA": 0.02, "BBB": True}, "FORWARD_COHORT_TICKER_BOOK_WEIGHT_INVALID"),
        ({"AAA": 1e308, "BBB": 1e308}, "FORWARD_COHORT_TICKER_BOOK_GROSS_INVALID"),
    ]:
        invalid = json.loads(json.dumps(weight_adapter))
        invalid["paper_action"]["ticker_book"]["cohort_target_weights_nav"] = bad_weights
        try:
            _new_cohort(invalid, "test", "2026-10-01T00:00:00Z")
            raise AssertionError("ambiguous frozen ticker book admitted")
        except RuntimeError as exc:
            assert code in str(exc)
    duplicate_symbols = json.loads(json.dumps(weight_adapter))
    duplicate_symbols["signal"]["positive_symbols"] = ["AAA", "AAA"]
    try:
        _new_cohort(duplicate_symbols, "test", "2026-10-01T00:00:00Z")
        raise AssertionError("duplicate positive symbol admitted")
    except RuntimeError as exc:
        assert "FORWARD_COHORT_DUPLICATE_POSITIVE_SYMBOL" in str(exc)
    nonfinite_prediction = json.loads(json.dumps(weight_adapter))
    nonfinite_prediction["signal"]["predicted_fixed20_net_value_bps"]["AAA"] = float("inf")
    try:
        _new_cohort(nonfinite_prediction, "test", "2026-10-01T00:00:00Z")
        raise AssertionError("nonfinite forward prediction admitted")
    except RuntimeError as exc:
        assert "FORWARD_COHORT_PREDICTION_NONFINITE" in str(exc)
    for bad_prediction, code in [
        (True, "FORWARD_COHORT_PREDICTION_INVALID"),
        ("not-a-number", "FORWARD_COHORT_PREDICTION_INVALID"),
        (float("inf"), "FORWARD_COHORT_PREDICTION_NONFINITE"),
    ]:
        invalid = json.loads(json.dumps(weight_adapter))
        invalid["signal"]["predicted_fixed20_net_value_bps"]["AAA"] = bad_prediction
        try:
            _new_cohort(invalid, "test", "2026-10-01T00:00:00Z")
            raise AssertionError("malformed semiconductor prediction admitted")
        except RuntimeError as exc:
            assert code in str(exc)
    for bad_breadth in (True, float("nan"), float("inf"), "not-a-number"):
        invalid = json.loads(json.dumps(weight_adapter))
        invalid["signal"]["positive_breadth"] = bad_breadth
        try:
            _new_cohort(invalid, "test", "2026-10-01T00:00:00Z")
            raise AssertionError("nonfinite/boolean semiconductor breadth admitted")
        except RuntimeError as exc:
            assert "FORWARD_COHORT_POSITIVE_BREADTH_INVALID" in str(exc)
    for bad_predictions in (
        {"AAA": 100.0},
        {"AAA": 100.0, "BBB": 200.0, "FOREIGN": 300.0},
        None,
    ):
        invalid = json.loads(json.dumps(weight_adapter))
        invalid["signal"]["predicted_fixed20_net_value_bps"] = bad_predictions
        try:
            _new_cohort(invalid, "test", "2026-10-01T00:00:00Z")
            raise AssertionError("partial/foreign frozen prediction population admitted")
        except RuntimeError as exc:
            assert "FORWARD_COHORT_PREDICTION_SYMBOL_MISMATCH" in str(exc)

    # Actual adapter shape contains the full frozen 13-name forecast map;
    # only the explicitly admitted positive subset belongs in the funded book.
    full_adapter = json.loads(json.dumps(weight_adapter))
    full_adapter["schema"] = ADAPTER_SCHEMA
    full_adapter["signal"].update({
        "positive_symbols": ["AMAT", "APH"], "positive_count": 2,
        "universe_count": 13, "positive_breadth": 2 / 13,
        "predicted_fixed20_net_value_bps": {
            symbol: 100.0 if symbol in {"AMAT", "APH"} else -10.0
            for symbol in sorted(FROZEN_SEMICONDUCTOR_UNIVERSE)
        },
    })
    full_adapter["paper_action"]["ticker_book"]["cohort_target_weights_nav"] = {
        "AMAT": 0.02, "APH": 0.03
    }
    funded = _new_cohort(full_adapter, "full-test", "2026-10-01T00:00:00Z")
    assert funded["symbols"] == ["AMAT", "APH"]
    assert set(funded["predicted_fixed20_net_value_bps"]) == {"AMAT", "APH"}
    assert all(math.isclose(funded["ticker_book_weights_within_cohort"][k], v) for k, v in {"AMAT": 0.4, "APH": 0.6}.items())
    for mutation in ("missing_negative", "foreign", "nonfinite_negative", "wrong_count"):
        bad = json.loads(json.dumps(full_adapter))
        values = bad["signal"]["predicted_fixed20_net_value_bps"]
        if mutation == "missing_negative":
            del values["TXN"]
        elif mutation == "foreign":
            values["FOREIGN"] = 1.0
        elif mutation == "nonfinite_negative":
            values["TXN"] = float("nan")
        else:
            bad["signal"]["universe_count"] = 12
        try:
            _new_cohort(bad, "full-test", "2026-10-01T00:00:00Z")
            raise AssertionError("invalid full forecast population admitted")
        except RuntimeError as exc:
            assert "FORWARD_COHORT_PREDICTION_" in str(exc)

    # Duplicate prior cohort IDs must never silently replace the original
    # first-seen registration clock, even if the later row is otherwise valid.
    with tempfile.TemporaryDirectory() as duplicate_dir:
        empty_adapters = Path(duplicate_dir)
        first = {
            "cohort_id": "HOMEBUILDERS:2026-09-11:immutable",
            "program_id": "HOMEBUILDERS", "status": "RESOLVED",
            "first_registered_at": "2026-09-13T04:55:23Z",
        }
        second = {**first, "first_registered_at": "2026-09-15T04:55:23Z"}
        try:
            build(empty_adapters, {"cohorts": [first, second]},
                  date(2026, 10, 25), "2026-10-25T12:00:00Z")
        except RuntimeError as exc:
            assert str(exc) == "DUPLICATE_PRIOR_COHORT_ID"
        else:
            raise AssertionError("conflicting prior first-seen cohort was silently overwritten")

    # The forward ledger previously dropped bad rows, kept duplicate-last and
    # intersected missing interior sessions. Each can change frozen +1/H20.
    source_dates = pd.to_datetime(["2026-10-19", "2026-10-20", "2026-10-21", "2026-10-22"])
    source_good = pd.Series([100.0, 101.0, 102.0, 103.0], index=source_dates)
    for bad, code in [
        (pd.concat([source_good, source_good.iloc[-1:]]), "SOURCE_DUPLICATE_SESSION"),
        (source_good.mask(source_good.index == source_dates[1]), "SOURCE_PRICE_INVALID"),
        (source_good.replace(102.0, float("inf")), "SOURCE_PRICE_INVALID"),
        (source_good.replace(102.0, 0.0), "SOURCE_PRICE_INVALID"),
        (source_good.replace(102.0, -1.0), "SOURCE_PRICE_INVALID"),
        (pd.Series([100.0, 101.0], index=["2026-10-19", "bad-date"]), "SOURCE_PRICE_INVALID"),
    ]:
        try:
            _normalize_series(bad)
            raise AssertionError("ambiguous forward price source admitted")
        except RuntimeError as exc:
            assert code in str(exc)
    assert _normalize_series(source_good).equals(source_good)
    try:
        _common_calendar({"AAA": source_good, "SMH": source_good.drop(source_dates[1])},
                         ["AAA", "SMH"])
        raise AssertionError("missing interior H20 source session compressed horizon")
    except RuntimeError as exc:
        assert "SOURCE_CALENDAR_INCOMPLETE" in str(exc)
    assert _common_calendar({"AAA": source_good, "SMH": source_good},
                            ["AAA", "SMH"]).equals(source_dates)
    source_cohort = {
        "program_id": "HOMEBUILDERS", "signal_date": "2026-10-19",
        "symbols": ["AAA"], "status": "REGISTERED",
    }
    def bad_source_loader(symbol: str, _start: date, _end: date) -> pd.Series:
        return pd.concat([source_good, source_good.iloc[-1:]]) if symbol == "AAA" else source_good
    try:
        _prices_for(source_cohort, date(2026, 10, 22), bad_source_loader)
        raise AssertionError("custom loader bypassed source integrity guard")
    except RuntimeError as exc:
        assert "SOURCE_DUPLICATE_SESSION" in str(exc)
    # Prior RESOLVED evidence is immutable and must not be re-scored.
    frozen_terminal = {**source_cohort, "status": "RESOLVED", "resolution": {"immutable": True}}
    assert _advance_cohort(frozen_terminal, False, date(2026, 10, 22), bad_source_loader) == frozen_terminal

    assert _completed_market_data_date(datetime(2026, 9, 29, 18, 43, tzinfo=timezone.utc)) == date(2026, 9, 28)
    assert _completed_market_data_date(datetime(2026, 9, 29, 23, 10, tzinfo=timezone.utc)) == date(2026, 9, 29)
    dates = pd.to_datetime([
        "2026-01-02", "2026-01-05", "2026-01-06", "2026-01-07", "2026-01-08",
        "2026-01-09", "2026-01-12", "2026-01-13", "2026-01-14", "2026-01-15",
    ])
    fake: dict[str, pd.Series] = {}
    for i, symbol in enumerate(["CCS", "ITB", "QQQ"]):
        fake[symbol] = pd.Series([100 + i + j for j in range(len(dates))], index=dates, dtype=float)

    def loader(symbol: str, _start: date, _end: date) -> pd.Series:
        series = fake[symbol]
        return series[series.index <= pd.Timestamp(_end)]

    cohort = {
        "cohort_id": "HOMEBUILDERS:2026-01-02:test",
        "program_id": "HOMEBUILDERS",
        "signal_date": "2026-01-02",
        "source_adapter_sha256": "test",
        "source_ref": "test",
        "first_registered_at": "2026-01-03T00:00:00+00:00",
        "status": "REGISTERED",
        "execution_delay_sessions": 1,
        "symbols": ["CCS"],
        "horizon_sessions_by_symbol": {"CCS": 5},
        "admission_score_fixed20_net25_bps": {"CCS": 100.0},
        "benchmarks": ["ITB", "QQQ"],
        "stock_round_trip_cost_bps": 25.0,
        "resolution": None,
    }
    open_row = _advance_cohort(cohort, True, date(2026, 1, 8), loader)
    assert open_row["status"] == "OPEN"
    late_home = {**cohort, "first_registered_at": "2026-01-06T00:00:00+00:00"}
    assert _advance_cohort(late_home, True, date(2026, 1, 8), loader)["status"] == "LATE_REGISTRATION_REJECTED"
    assert _advance_cohort(late_home, False, date(2026, 1, 8), loader)["status"] == "LATE_REGISTRATION_REJECTED"
    assert open_row["resolution"]["observations"][0]["current_mark"]["nonterminal"] is True
    assert open_row["resolution"]["current_mark_metrics"]["nonterminal"] is True
    assert open_row["source_health"]["all_symbols_share_latest_date"] is True
    assert _observed_market_data_asof([open_row], date(2026, 1, 9)) == "2026-01-08"
    late = _advance_cohort(cohort, True, date(2026, 1, 15), loader)
    assert late["status"] == "LATE_REGISTRATION_REJECTED"
    resolved = _advance_cohort(open_row, False, date(2026, 1, 15), loader)
    assert resolved["status"] == "RESOLVED"
    obs = resolved["resolution"]["observations"][0]
    assert obs["entry_date"] == "2026-01-05"
    assert obs["exit_date"] == "2026-01-12"
    assert obs["net_return_bps"] < obs["gross_return_bps"]

    semi_dates = pd.date_range("2026-08-20", "2026-10-12", freq="B")
    semi_fake: dict[str, pd.Series] = {}
    for i, symbol in enumerate(["AAA", "BBB", "CCC", "SMH", "QQQ"]):
        semi_fake[symbol] = pd.Series(
            [100.0 + i + j * (1.0 + i * 0.07) + ((j % 5) - 2) * (i + 1) * 0.03 for j in range(len(semi_dates))],
            index=semi_dates,
            dtype=float,
        )

    def semi_loader(symbol: str, _start: date, _end: date) -> pd.Series:
        series = semi_fake[symbol]
        return series[(series.index >= pd.Timestamp(_start)) & (series.index <= pd.Timestamp(_end))]

    prestart = {
        "program_id": "SEMICONDUCTOR_SHARED_RIDGE",
        "signal_date": "2026-09-11",
        "expression_variant_eligibility": "PRE_VARIANT_START_NO_RETROSPECTIVE_CREDIT",
        "symbols": ["AAA", "BBB", "CCC"],
        "ticker_book_weights_within_cohort": {"AAA": 0.5, "BBB": 0.3, "CCC": 0.2},
        "predicted_fixed20_net_value_bps": {"AAA": 100.0, "BBB": 200.0, "CCC": 300.0},
    }
    semi_prices = {s: semi_loader(s, date(2026, 8, 20), date(2026, 9, 20)) for s in ["AAA", "BBB", "CCC", "SMH", "QQQ"]}
    semi_cohort = {**prestart, "first_registered_at": "2026-09-15T00:00:00+00:00",
                   "execution_delay_sessions": 1, "holding_horizon_sessions": 20,
                   "stock_round_trip_cost_bps": 25.0, "industry_round_trip_cost_bps": 10.0,
                   "status": "REGISTERED", "resolution": None}
    late_pre_maturity = _resolve_semiconductor(semi_cohort, semi_prices, True)
    assert late_pre_maturity["status"] == "LATE_REGISTRATION_REJECTED"
    assert late_pre_maturity["resolution"]["entry_date"] == "2026-09-14"
    assert _resolve_semiconductor(semi_cohort, semi_prices, False)["status"] == "LATE_REGISTRATION_REJECTED"
    ontime = {**semi_cohort, "first_registered_at": "2026-09-13T04:55:23+00:00"}
    assert _resolve_semiconductor(ontime, semi_prices, True)["status"] == "OPEN"
    pre_prices = {s: semi_loader(s, date(2026, 8, 20), date(2026, 9, 20)) for s in ["AAA", "BBB", "CCC"]}
    assert _attach_semiconductor_expression_variants(prestart, pre_prices).get("expression_variants") is None

    prospective = {
        **prestart,
        "signal_date": "2026-10-01",
        "expression_variant_eligibility": "PROSPECTIVE_VARIANTS_ELIGIBLE",
    }
    pro_prices = {s: semi_loader(s, date(2026, 8, 20), date(2026, 10, 2)) for s in ["AAA", "BBB", "CCC"]}
    frozen = _attach_semiconductor_expression_variants(prospective, pro_prices)
    assert set(frozen["expression_variants"]) == {
        "incumbent_frozen_book", "equal_weight", "linear_prediction_rank", "rank_x_inverse_vol"
    }
    assert abs(sum(frozen["expression_variants"]["equal_weight"]["weights_within_cohort"].values()) - 1.0) < 1e-12
    assert frozen["expression_variants"]["linear_prediction_rank"]["weights_within_cohort"]["CCC"] > frozen["expression_variants"]["linear_prediction_rank"]["weights_within_cohort"]["AAA"]
    assert frozen["expression_variant_freeze"]["retrospective_credit"] is False
    # Same frozen 25 bp stock cost and 10 bp SMH cost must be applied to
    # BOTH sides of matched economic comparisons. Legacy mixed-basis fields
    # remain unchanged for consumers that already depend on them.
    matched = _expression_variant_metrics(
        {"industry_round_trip_cost_bps": 10.0,
         "expression_variants": {"equal_weight": {
             "weights_within_cohort": {"AAA": 0.5, "BBB": 0.5},
             "scientific_forward_credit": False}}},
        {"AAA": 100.0, "BBB": 0.0}, 50.0, 40.0, 50.0, 25.0,
    )["equal_weight"]
    assert matched["ticker_book_net_return_bps"] == 25.0
    assert matched["excess_vs_smh_bps"] == -25.0  # legacy net vs gross
    assert matched["excess_vs_smh_net_bps"] == -15.0
    assert matched["excess_vs_equal_weight_universe_bps"] == -25.0  # legacy
    assert matched["excess_vs_equal_weight_universe_net_bps"] == 0.0
    # Existing terminal cohorts remain immutable; new reporting is projected
    # separately from their frozen original gross/net and cost contract.
    terminal = {
        "cohort_id": "FROZEN_H20", "program_id": "SEMICONDUCTOR_SHARED_RIDGE",
        "symbols": sorted(FROZEN_SEMICONDUCTOR_UNIVERSE),
        "status": "RESOLVED", "stock_round_trip_cost_bps": 25.0,
        "industry_round_trip_cost_bps": 10.0,
        "resolution": {"ticker_book_net_return_bps": 895.5707,
                       "benchmarks": {"equal_weight_13_return_bps": 1045.7918,
                                      "smh_buy_and_hold_return_bps": 913.9426}},
    }
    original_terminal = json.dumps(terminal, sort_keys=True)
    projected = _matched_after_cost_projections([terminal])["FROZEN_H20"]
    assert projected["ticker_minus_equal_weight_13_net_bps"] == -125.2211
    assert projected["ticker_minus_smh_net_bps"] == -8.3719
    assert projected["original_resolution_mutated"] is False
    assert json.dumps(terminal, sort_keys=True) == original_terminal
    partial = {**terminal, "cohort_id": "FROZEN_H20_PARTIAL", "symbols": ["AMAT", "APH"]}
    scoped = _matched_after_cost_projections([partial])["FROZEN_H20_PARTIAL"]
    assert scoped["status"] == "FULL_13_EQUAL_WEIGHT_CONTROL_NOT_OBSERVED"
    assert scoped["positive_member_count"] == 2
    assert scoped["alpha_or_promotion_authority"] is False
    assert partial["resolution"] == terminal["resolution"]

    # Read-only cost-basis labels never rewrite a frozen Homebuilders result.
    homebuilders_frozen = {
        "cohort_id": "HB_SYNTHETIC", "program_id": "HOMEBUILDERS",
        "status": "RESOLVED", "stock_round_trip_cost_bps": 25,
        "resolution": {"observations": [
            {"status": "RESOLVED", "net_return_bps": 100, "itb_return_bps": 50, "qqq_return_bps": 60, "excess_vs_itb_bps": 50, "excess_vs_qqq_bps": 40},
            {"status": "RESOLVED", "net_return_bps": 0, "itb_return_bps": 20, "qqq_return_bps": 40, "excess_vs_itb_bps": -20, "excess_vs_qqq_bps": -40},
        ]},
    }
    original_homebuilders = json.dumps(homebuilders_frozen, sort_keys=True)
    hb_projection = _homebuilders_cost_basis_projections([homebuilders_frozen])["HB_SYNTHETIC"]
    assert hb_projection["stock_net_mean_bps"] == 50
    assert hb_projection["legacy_stock_net_minus_itb_gross_mean_bps"] == 15
    assert hb_projection["matched_stock_net_minus_itb_net_mean_bps"] is None
    assert hb_projection["funded_portfolio_nav_return_bps"] is None
    assert hb_projection["observation_unit"] == "PER_SYMBOL_FROZEN_HORIZON_MEAN_NOT_FUNDED_PORTFOLIO"
    assert hb_projection["original_resolution_mutated"] is False
    assert json.dumps(homebuilders_frozen, sort_keys=True) == original_homebuilders
    homebuilders_frozen["stock_round_trip_cost_bps"] = True
    assert _homebuilders_cost_basis_projections([homebuilders_frozen])["HB_SYNTHETIC"]["status"] == "INVALID_FROZEN_RETURN_OR_COST_NO_PROJECTION"

    print("FORWARD_PROSPECTIVE_COHORT_LEDGER_SELF_TEST=PASS")


def main() -> None:
    p = argparse.ArgumentParser()
    p.add_argument("--adapter-dir", default="research/current/native_adapters")
    p.add_argument("--prior", default="research/current/forward_prospective_cohort_ledger_r1.json")
    p.add_argument("--output")
    p.add_argument("--asof")
    p.add_argument("--self-test", action="store_true")
    args = p.parse_args()
    if args.self_test:
        self_test()
        return
    if not args.output:
        p.error("--output is required unless --self-test")
    now = datetime.now(timezone.utc)
    asof = date.fromisoformat(args.asof) if args.asof else _completed_market_data_date(now)
    prior = _read_json(Path(args.prior)) if args.prior else None
    result = build(Path(args.adapter_dir), prior, asof, now.isoformat())
    out = Path(args.output)
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(json.dumps(result, indent=2, sort_keys=True, allow_nan=False) + "\n", encoding="utf-8")
    print(json.dumps({"summary": result["summary"], "cohorts": [(c["cohort_id"], c["status"]) for c in result["cohorts"]]}, sort_keys=True))


if __name__ == "__main__":
    main()
