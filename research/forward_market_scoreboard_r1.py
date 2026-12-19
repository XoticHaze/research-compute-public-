from __future__ import annotations

import argparse
import hashlib
import json
import math
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

# Use the already-merged standalone economic CURRENT admission, never a parallel source gate.
if __package__:
    from .forward_p249_p266_shadow_r1 import current_publication_admitted
else:
    from forward_p249_p266_shadow_r1 import current_publication_admitted

SCHEMA = "research.forward_market_scoreboard_r1"
ADAPTER_SCHEMA = "foundry.forward_program_adapter.v1"
LEDGER_SCHEMA = "research.forward_prospective_cohort_ledger_r1"
EXPECTED_PRIVATE_ADAPTERS = (
    "SEMICONDUCTOR_SHARED_RIDGE",
    "HOMEBUILDERS",
    "GENERALIZED_LARGECAP_RIDGE",
)


def _load(root: Path, name: str) -> dict[str, Any] | None:
    matches = list(root.rglob(name))
    if not matches:
        return None
    return json.loads(matches[0].read_text())


def _load_native_adapters(root: Path) -> dict[str, dict[str, Any]]:
    out: dict[str, dict[str, Any]] = {}
    for path in root.rglob("*.json"):
        try:
            payload = json.loads(path.read_text())
        except (json.JSONDecodeError, UnicodeDecodeError):
            continue
        if payload.get("schema") != ADAPTER_SCHEMA:
            continue
        program_id = str(payload.get("program_id") or "")
        if program_id in EXPECTED_PRIVATE_ADAPTERS:
            out[program_id] = payload
    return out


def _bp(x: float | int | None) -> float | None:
    return None if x is None else round(float(x) * 10000.0, 2)


def _funded_excess_metrics(core_cumulative: Any, combo_cumulative: Any) -> tuple[float | None, float | None]:
    """Relative wealth of existing constant-target shadow NAVs, not a monthly-drift funded execution."""
    try:
        core, combo = float(core_cumulative), float(combo_cumulative)
    except (TypeError, ValueError):
        return None, None
    if not (math.isfinite(core) and math.isfinite(combo)) or core <= -1.0 or combo <= -1.0:
        return None, None
    return (1.0 + combo) / (1.0 + core) - 1.0, combo - core


def _positive_session_stats(values: list[float]) -> dict[str, Any]:
    observed = len(values)
    positive = sum(1 for value in values if float(value) > 0.0)
    return {
        "observed_sessions": observed,
        "positive_sessions": positive,
        "hit_rate": None if observed == 0 else round(positive / observed, 6),
    }


def _challenger_session_stats(fwd: dict[str, Any]) -> dict[str, Any]:
    challenger = {
        str(row.get("date")): row
        for row in (fwd.get("challenger_observations") or [])
        if row.get("date")
    }
    incumbent_excess = [
        float(row.get("net_return", 0.0)) - float(row.get("core_return", 0.0))
        for row in challenger.values()
    ]
    matched = {
        str(row.get("date")): row
        for row in (fwd.get("matched_control_observations") or [])
        if row.get("date")
    }
    matched_excess = [
        float(row.get("net_return", 0.0)) - float(matched[day].get("net_return", 0.0))
        for day, row in challenger.items()
        if day in matched
    ]
    return {
        "vs_incumbent": _positive_session_stats(incumbent_excess),
        "vs_matched_cash_control": _positive_session_stats(matched_excess),
    }


def _grade(days: int, scientific_credit: bool = True) -> str:
    if not scientific_credit:
        return "SHAKEDOWN_ONLY"
    if days <= 0:
        return "NO_FORWARD_SAMPLE"
    if days < 5:
        return "INSUFFICIENT_SAMPLE"
    if days < 20:
        return "EVIDENCE_ACCUMULATING"
    return "REPORTABLE_FORWARD_SAMPLE"


def _weights_text(weights: dict[str, Any], limit: int = 6) -> str:
    ranked = sorted(((k, float(v)) for k, v in weights.items() if float(v) > 0), key=lambda kv: kv[1], reverse=True)
    return ", ".join(f"{k} {v:.1%}" for k, v in ranked[:limit]) or "none"


def _p46(x: dict[str, Any] | None) -> dict[str, Any]:
    if not x:
        return {"program_id": "P46", "status": "MISSING", "decision_use": "unavailable"}
    d = x.get("decision", {})
    shadow = x.get("operational_shadow", {})
    credit = bool(d.get("scientific_forward_credit_authorized", False))
    selected = list(d.get("selected", []))
    weights = d.get("target_weights", {})
    return {
        "program_id": "P46",
        "kind": "cross_asset_selector",
        "signal": {
            "scores": d.get("scores", {}),
            "selected": selected,
            "holding_month": d.get("holding_month"),
        },
        "timing": {
            "decision_cadence": "monthly",
            "entry_rule": "rebalance only at the frozen monthly decision/admission boundary; a daily rerun is not a new trade",
            "holding_rule": "hold target weights for the frozen holding month until the next valid monthly rebalance",
        },
        "paper_action": weights,
        "action_text": f"Hold {_weights_text(weights)} for the frozen holding month.",
        "scientific_forward_credit": credit,
        "forward_days": 0 if shadow.get("anchor_date") == shadow.get("latest_date") else None,
        "validation_grade": _grade(0, credit),
        "decision_use": (
            "Cross-asset regime/context signal only until prospective credit is active. "
            "Selection indicates relative preference, not a return forecast."
        ),
        "boundaries": x.get("boundaries", {}),
    }


def _p249(x: dict[str, Any] | None) -> dict[str, Any]:
    if not x:
        return {"program_id": "P249_P266", "status": "MISSING", "decision_use": "unavailable"}
    admitted = current_publication_admitted(x)
    health = x.get("source_health") if isinstance(x.get("source_health"), dict) else {}
    blocked_grade = ("SOURCE_GAP_UNRESOLVED" if x.get("status") == "SOURCE_GAP_UNRESOLVED" or health.get("unresolved_forward_gap") is not None else "ECONOMIC_SOURCE_NOT_ADMITTED")
    fwd = x.get("forward", {})
    core = fwd.get("p249_core_net", {})
    combo = fwd.get("p249_plus_p266_net", {})
    days = int(combo.get("days", 0) or 0)
    state = x.get("current_state", {})
    increment_stats = _positive_session_stats([
        float(row.get("satellite_increment_net", 0.0))
        for row in (fwd.get("observations") or [])
        if row.get("satellite_increment_net") is not None
    ])
    funded_relative_wealth, funded_return_difference = _funded_excess_metrics(
        core.get("cumulative_return"), combo.get("cumulative_return")
    )
    def economic(value: Any) -> Any:
        return value if admitted else None

    return {
        "program_id": "P249_P266",
        "kind": "portfolio_construction_plus_industry_momentum_satellite",
        "signal": {
            "p249_core_weights": state.get("p249_core", {}),
            "p266_industry_weights": state.get("p266", {}),
        },
        "timing": {
            "decision_cadence": "frozen monthly portfolio decision",
            "entry_rule": "frozen monthly target selection only; observer rows are not trade or funded rebalance evidence",
            "holding_rule": "monthly target identity is frozen, but the current constant-target shadow reapplies target weights daily without intramonth turnover costs; not a drift-aware funded monthly hold",
        },
        "paper_action": state.get("p249_plus_p266", {}),
        "paper_action_authority": "frozen_monthly_context" if admitted else "prior_frozen_context_only_not_new_economic_current",
        "action_text": (f"Frozen combined portfolio: {_weights_text(state.get('p249_plus_p266', {}), 10)}." if admitted else "Economic CURRENT held: source gap/unadmitted; frozen weights are prior context, not a new rebalance."),
        "forward_days": days if admitted else None,
        "economic_current_admitted": admitted,
        "source_status": x.get("status"),
        "scorecard": {
            "p249_core_net_cumulative_bps": economic(_bp(core.get("cumulative_return"))),
            "p249_plus_p266_net_cumulative_bps": economic(_bp(combo.get("cumulative_return"))),
            "p266_increment_cumulative_bps": economic(_bp(funded_relative_wealth)),
            "p266_relative_wealth_excess_bps": economic(_bp(funded_relative_wealth)),
            "p266_cumulative_return_difference_bps": economic(_bp(funded_return_difference)),
            "p266_legacy_compounded_daily_spread_bps": economic(_bp(fwd.get("satellite_increment_cumulative"))),
            "p266_increment_metric_semantics": economic("CONSTANT_TARGET_SHADOW_COMBO_NAV_OVER_CORE_NAV_MINUS_ONE"),
            "p266_execution_limit": economic("IMPLICIT_DAILY_TARGET_RESET_WITH_UNPRICED_INTRAMONTH_TURNOVER"),
            "p266_increment_observed_sessions": economic(increment_stats["observed_sessions"]),
            "p266_increment_positive_sessions": economic(increment_stats["positive_sessions"]),
            "p266_increment_session_hit_rate": economic(increment_stats["hit_rate"]),
            "p249_core_annualized_vol": economic(core.get("annualized_vol")),
            "p249_plus_p266_annualized_vol": economic(combo.get("annualized_vol")),
        },
        "validation_grade": _grade(days) if admitted else blocked_grade,
        "source_health": x.get("source_health", {}),
        "decision_use": (
            "This is not a price target. Weights are the frozen portfolio expression. "
            "Use prospective return, drawdown and the P266 incremental result to decide whether the construction adds value."
        ),
        "boundaries": x.get("boundaries", {}),
    }


def _challenger(x: dict[str, Any] | None, program_id: str, alt: str) -> dict[str, Any]:
    if not x:
        return {"program_id": program_id, "status": "MISSING", "decision_use": "unavailable"}
    fwd = x.get("forward", {})
    metrics = fwd.get("challenger_if_flattened_now", {})
    days = int(metrics.get("days", 0) or 0)
    pos = x.get("current_positions", {}).get("challenger", {})
    session_stats = _challenger_session_stats(fwd)
    return {
        "program_id": program_id,
        "kind": "portfolio_diversification_challenger",
        "signal": {"alternative": alt, "fixed_weight": x.get("contract", {}).get("fixed_weight")},
        "timing": {
            "decision_cadence": "frozen challenger start plus monthly rebalance",
            "entry_rule": "establish the fixed challenger mix at its declared decision boundary",
            "holding_rule": "mark daily and rebalance only under the frozen monthly rule; do not chase one-day results",
        },
        "paper_action": pos,
        "action_text": f"Shadow {_weights_text(pos, 12)}.",
        "forward_days": days,
        "scorecard": {
            "challenger_cumulative_bps": _bp(metrics.get("cumulative_return")),
            "excess_vs_incumbent_bps": _bp(fwd.get("challenger_minus_incumbent_cumulative")),
            "excess_vs_matched_cash_control_bps": _bp(fwd.get("challenger_minus_matched_cumulative")),
            "vs_incumbent_observed_sessions": session_stats["vs_incumbent"]["observed_sessions"],
            "vs_incumbent_positive_sessions": session_stats["vs_incumbent"]["positive_sessions"],
            "vs_incumbent_session_hit_rate": session_stats["vs_incumbent"]["hit_rate"],
            "vs_matched_cash_control_observed_sessions": session_stats["vs_matched_cash_control"]["observed_sessions"],
            "vs_matched_cash_control_positive_sessions": session_stats["vs_matched_cash_control"]["positive_sessions"],
            "vs_matched_cash_control_session_hit_rate": session_stats["vs_matched_cash_control"]["hit_rate"],
            "max_drawdown": metrics.get("max_drawdown"),
            "annualized_vol": metrics.get("annualized_vol"),
        },
        "validation_grade": _grade(days),
        "decision_use": (
            f"Tests whether allocating half the incumbent portfolio to {alt} improves capital efficiency and diversification. "
            "A market decision requires positive excess versus both the unchanged incumbent and matched BIL control with enough forward observations."
        ),
        "boundaries": x.get("boundaries", {}),
    }



def _p438_semiconductor_predecessor(x: dict[str, Any] | None) -> dict[str, Any]:
    """Compact an older immutable semiconductor forward identity without pooling it into the current cohort."""
    if not x:
        return {
            "present": False,
            "sample_combination_authorized": False,
        }
    frozen = x.get("frozen_prediction_identity") or {}
    rows = [row for row in (x.get("rows") or []) if isinstance(row, dict)]
    elapsed = [
        int(row.get("elapsed_close_to_close_sessions") or 0)
        for row in rows
        if row.get("elapsed_close_to_close_sessions") is not None
    ]
    remaining = [
        int(row.get("remaining_sessions_to_fixed20") or 0)
        for row in rows
        if row.get("remaining_sessions_to_fixed20") is not None
    ]
    latest = sorted(
        str(row.get("latest_common_date"))
        for row in rows
        if row.get("latest_common_date")
    )
    symbols = sorted(str(row.get("symbol")) for row in rows if row.get("symbol"))
    return {
        "present": True,
        "program_id": "P438_SEMICONDUCTOR_FORWARD_MTD_R1",
        "parent": x.get("parent"),
        "classification": x.get("classification"),
        "signal_date": frozen.get("generation_bar_date"),
        "execution_delay_sessions": frozen.get("delay_sessions"),
        "holding_horizon_sessions": frozen.get("hold_sessions"),
        "cost_bps": frozen.get("cost_bps"),
        "prediction_blob_sha": frozen.get("prediction_blob_sha"),
        "research_foundry_branch_commit": frozen.get("research_foundry_branch_commit"),
        "symbols": symbols,
        "latest_common_date": latest[-1] if latest else None,
        "elapsed_close_to_close_sessions": max(elapsed) if elapsed else None,
        "remaining_sessions_to_fixed20": max(remaining) if remaining else None,
        "all_rows_terminal": bool(rows) and all(bool(row.get("final_target_resolved")) for row in rows),
        "sample_combination_authorized": False,
        "combination_rule": (
            "Predecessor and current-cohort sessions may overlap in calendar time and have different frozen identities; "
            "never add their session counts or pool their outcomes without a preregistered cross-cohort aggregation rule."
        ),
    }


def _semiconductor_program_continuity(
    predecessor: dict[str, Any],
    current: dict[str, Any],
) -> dict[str, Any]:
    dates = [
        str(value)
        for value in (
            predecessor.get("signal_date") if predecessor.get("present") else None,
            current.get("current_signal_date"),
        )
        if value
    ]
    return {
        "program_family": "SEMICONDUCTOR_FORWARD",
        "first_frozen_signal_date": min(dates) if dates else None,
        "predecessor": predecessor,
        "current_cohort": {
            "cohort_id": current.get("current_cohort_id"),
            "signal_date": current.get("current_signal_date"),
            "status": current.get("current_cohort_status"),
            "resolution": current.get("current_resolution"),
        },
        "program_clock_is_not_current_cohort_clock": True,
        "overlapping_sessions_are_not_additive": True,
        "reporting_rule": (
            "Show program-family age, predecessor identities, and current-cohort age separately. "
            "A newer cohort must not erase an older frozen forward identity."
        ),
    }


def _prospective_state(ledger: dict[str, Any] | None, program_id: str) -> dict[str, Any]:
    if ledger is None:
        return {"ledger_status": "NOT_SUPPLIED", "program_id": program_id}
    if ledger.get("schema") != LEDGER_SCHEMA:
        raise RuntimeError(f"unexpected prospective ledger schema {ledger.get('schema')}")
    rows = [c for c in (ledger.get("cohorts") or []) if c.get("program_id") == program_id]
    summary = dict((ledger.get("summary") or {}).get(program_id) or {})
    current = max(
        rows,
        key=lambda c: (str(c.get("signal_date") or ""), str(c.get("first_registered_at") or "")),
        default=None,
    )
    out = {
        "ledger_status": "PRESENT",
        "program_id": program_id,
        "market_data_asof": ledger.get("market_data_asof"),
        "registered_cohorts": int(summary.get("registered_cohorts", len(rows)) or 0),
        "resolved_cohorts": int(summary.get("resolved_cohorts", 0) or 0),
        "open_cohorts": int(summary.get("open_cohorts", 0) or 0),
        "late_registration_rejections": int(summary.get("late_registration_rejections", 0) or 0),
        "minimum_resolved_for_promotion": summary.get("minimum_resolved_for_promotion"),
        "promotion_authority": False,
    }
    out["forward_science_stages"] = _separate_forward_science_stages(out)
    for key in (
        "resolved_observations",
        "positive_hit_rate",
        "mean_excess_vs_itb_bps",
        "mean_ticker_book_excess_vs_smh_bps",
        "mean_ticker_positive_hit_rate",
    ):
        if key in summary:
            out[key] = summary.get(key)
    if program_id == "SEMICONDUCTOR_SHARED_RIDGE":
        # Project only the exact already-resolved frozen cohort identities.
        # Keep legacy mixed-cost fields unchanged for existing consumers.
        resolved = [c for c in rows if c.get("status") == "RESOLVED"]
        expected = int(summary.get("resolved_cohorts", len(resolved)) or 0)
        projections = ledger.get("matched_after_cost_projections") or {}
        matched = []
        for cohort in resolved:
            projection = projections.get(str(cohort.get("cohort_id"))) or {}
            fields = (
                projection.get("ticker_minus_smh_net_bps"),
                projection.get("ticker_minus_equal_weight_13_net_bps"),
            )
            if (
                projection.get("status") != "DERIVED_FROM_FROZEN_RESOLVED_COHORT_NO_OUTCOME_BACKFILL"
                or projection.get("original_resolution_mutated") is not False
                or projection.get("alpha_or_promotion_authority") is not False
                or any(not isinstance(v, (int, float)) or isinstance(v, bool) or not math.isfinite(v) for v in fields)
            ):
                break
            matched.append(tuple(float(v) for v in fields))
        complete = bool(resolved) and len(matched) == len(resolved) == expected
        out["matched_cost_projection_status"] = (
            "ALL_RESOLVED_COHORTS_DERIVED" if complete
            else "NO_RESOLVED_COHORT" if not resolved and expected == 0
            else "MATCHED_COST_PROJECTION_INCOMPLETE"
        )
        out["mean_ticker_book_excess_vs_smh_net_bps"] = (
            round(sum(v[0] for v in matched) / len(matched), 4) if complete else None
        )
        out["mean_ticker_book_excess_vs_equal_weight_13_net_bps"] = (
            round(sum(v[1] for v in matched) / len(matched), 4) if complete else None
        )
        out["legacy_mean_ticker_book_excess_vs_smh_basis"] = "BOOK_NET_VS_SMH_GROSS"
    if current:
        out.update(
            {
                "current_cohort_id": current.get("cohort_id"),
                "current_signal_date": current.get("signal_date"),
                "current_cohort_status": current.get("status"),
            }
        )
        resolution = current.get("resolution") or {}
        compact = {}
        for key in (
            "entry_date",
            "exit_date",
            "horizon_sessions",
            "sessions_completed",
            "ticker_book_net_return_bps",
            "ticker_book_excess_vs_smh_bps",
            "ticker_book_excess_vs_qqq_bps",
            "ticker_positive_hit_rate",
            "prediction_mae_bps",
        ):
            if key in resolution:
                compact[key] = resolution.get(key)
        if resolution.get("summary") is not None:
            compact["summary"] = resolution.get("summary")
        if resolution.get("current_mark_metrics") is not None:
            compact["current_mark_metrics"] = resolution.get("current_mark_metrics")
        if (
            program_id == "SEMICONDUCTOR_SHARED_RIDGE"
            and current.get("status") == "RESOLVED"
            and out.get("matched_cost_projection_status") == "ALL_RESOLVED_COHORTS_DERIVED"
        ):
            projection = (ledger.get("matched_after_cost_projections") or {}).get(str(current.get("cohort_id")))
            compact["matched_after_cost"] = {
                "ticker_minus_smh_net_bps": projection["ticker_minus_smh_net_bps"],
                "ticker_minus_equal_weight_13_net_bps": projection["ticker_minus_equal_weight_13_net_bps"],
                "original_resolution_mutated": False,
                "alpha_or_promotion_authority": False,
            }
        if compact:
            out["current_resolution"] = compact
        if current.get("source_health") is not None:
            out["source_health"] = current.get("source_health")
    return out


def _separate_forward_science_stages(state: dict[str, Any]) -> dict[str, Any]:
    """Expose observation and stronger sample breadth without canary gate invention."""
    resolved = int(state.get("resolved_cohorts", 0) or 0)
    floor = state.get("minimum_resolved_for_promotion")
    return {
        "resolved_cohort_count": resolved,
        "forward_sanity_stage": (
            "RESOLVED_COHORT_OBSERVED_ISSUER_ENVELOPE_PENDING"
            if resolved > 0 else "NO_RESOLVED_COHORT"
        ),
        "live_canary_eligibility_stage": "INDEPENDENT_OWNER_ADJUDICATION_REQUIRED",
        "live_probation_stage": "INDEPENDENT_OWNER_ADJUDICATION_REQUIRED",
        "full_promotion_sample_floor": floor,
        "full_promotion_sample_floor_reached": (
            floor is not None and resolved >= int(floor)
        ),
        "promotion_authority": False,
    }


def _prospective_evidence_grade(state: dict[str, Any]) -> str:
    if state.get("ledger_status") != "PRESENT":
        return "NO_PROSPECTIVE_LEDGER"
    if int(state.get("late_registration_rejections", 0) or 0) > 0:
        return "CHRONOLOGY_REJECTION_PRESENT"
    if int(state.get("registered_cohorts", 0) or 0) <= 0:
        return "NO_REGISTERED_PROSPECTIVE_COHORT"
    status = str(state.get("current_cohort_status") or "")
    if status in {"REGISTERED", "AWAITING_ENTRY_SESSION", "OPEN", "PARTIALLY_RESOLVED"}:
        return f"PROSPECTIVE_{status}"
    resolved = int(state.get("resolved_cohorts", 0) or 0)
    floor = state.get("minimum_resolved_for_promotion")
    if floor is not None and resolved < int(floor):
        return "PROSPECTIVE_EVIDENCE_ACCUMULATING"
    if floor is not None and resolved >= int(floor):
        return "SAMPLE_FLOOR_REACHED_NOT_PROMOTED"
    if resolved > 0:
        return "PROSPECTIVE_RESULTS_AVAILABLE"
    return "PROSPECTIVE_REGISTERED"


def _native_lane(x: dict[str, Any], prospective: dict[str, Any] | None = None) -> dict[str, Any]:
    program_id = str(x["program_id"])
    validation = x.get("validation") or {}
    action = x.get("paper_action") or {}
    action_status = str(action.get("status") or "NATIVE_SIGNAL")
    # A legacy adapter can continue to say PAPER_COHORT_READY long after its
    # frozen cohort has exited. Never reuse its original signal as a new entry.
    prospective = prospective or {"ledger_status": "NOT_SUPPLIED", "program_id": program_id}
    cohort_status = str(prospective.get("current_cohort_status") or "")
    signal_date = str(x.get("signal_date") or "")
    admitted_signal_date = str(prospective.get("current_signal_date") or "")
    source_asof = str(prospective.get("market_data_asof") or "")
    matched_fresh_entry = (
        program_id == "SEMICONDUCTOR_SHARED_RIDGE"
        and prospective.get("ledger_status") == "PRESENT"
        and prospective.get("current_cohort_id")
        and signal_date
        and signal_date == admitted_signal_date
        and cohort_status in {"REGISTERED", "AWAITING_ENTRY_SESSION"}
        and int(prospective.get("open_cohorts", 0) or 0) >= 1
        and int(prospective.get("late_registration_rejections", 0) or 0) == 0
        and (not source_asof or source_asof <= signal_date)
        and validation.get("state") == "PROSPECTIVE_ELIGIBLE"
    )
    entry_eligible = bool(matched_fresh_entry)
    effective_action = dict(action)
    if program_id == "SEMICONDUCTOR_SHARED_RIDGE":
        if entry_eligible:
            grade = "PROSPECTIVE_SIGNAL_READY"
        elif cohort_status == "RESOLVED":
            grade = "RESOLVED_COHORT_OBSERVER_ONLY"
        else:
            grade = "NEW_COHORT_ENTRY_NOT_VERIFIED"
        if not entry_eligible:
            effective_action["status"] = "NO_NEW_COHORT_ENTRY"
            for book_name in ("industry_book", "ticker_book"):
                book = effective_action.get(book_name)
                if isinstance(book, dict):
                    effective_action[book_name] = dict(book, status="OBSERVATION_ONLY_NO_NEW_ENTRY")
        action_text = (
            f"Daily +1/fixed20 cohort. Positive breadth {float((x.get('signal') or {}).get('positive_breadth', 0)):.1%}; "
            f"paper action status {action_status}."
        )
    elif program_id == "HOMEBUILDERS":
        grade = "PROSPECTIVE_DIAGNOSTIC"
        admitted = (x.get("signal") or {}).get("admitted_symbols") or []
        horizons = (x.get("signal") or {}).get("duration_horizon_sessions_by_symbol") or {}
        action_text = f"Admitted {', '.join(admitted) or 'none'}; next-session accounting with frozen 5/60-session horizons {horizons}."
    else:
        grade = "CORROBORATION_ONLY"
        positive = (x.get("signal") or {}).get("positive_symbols") or []
        negative = (x.get("signal") or {}).get("negative_symbols") or []
        action_text = f"Corroborate/watch positives {', '.join(positive) or 'none'}; negatives {', '.join(negative) or 'none'}; no frozen allocation book."
    return {
        "program_id": program_id,
        "kind": x.get("kind"),
        "signal_date": x.get("signal_date"),
        "signal": x.get("signal", {}),
        "timing": x.get("timing", {}),
        "paper_action": effective_action,
        "source_paper_action_status": action_status,
        "entry_eligible": entry_eligible,
        "entry_admission": {"cohort_id": prospective.get("current_cohort_id"), "cohort_status": cohort_status, "signal_identity_matches": signal_date == admitted_signal_date, "new_entry_verified": entry_eligible, "broker_or_live_authority": False},
        "action_text": action_text,
        "benchmarks": x.get("benchmarks", []),
        "scorecard": x.get("scorecard"),
        "validation": validation,
        "validation_grade": grade,
        "prospective_evidence": prospective or {"ledger_status": "NOT_SUPPLIED", "program_id": program_id},
        "evidence_grade": _prospective_evidence_grade(prospective or {}),
        "forward_science_stages": _separate_forward_science_stages(prospective or {}),
        "decision_use": x.get("decision_use"),
        "boundaries": x.get("boundaries", {}),
    }


def _ridge_persistence_lane(payload: dict[str, Any]) -> dict[str, Any]:
    """Read-only projection of a different prospective frozen-weight durability test.

    It does not repeat or increment the original Ridge cohort, earn a new model
    prediction, or change the deterministic allocator's inputs.
    """
    if payload.get("schema") != "research.ridge_frozen_weight_persistence_forward_r1":
        raise RuntimeError("RIDGE_PERSISTENCE_SCHEMA_INVALID")
    if payload.get("program_id") != "RIDGE_FROZEN_WEIGHT_PERSISTENCE_DIAGNOSTIC":
        raise RuntimeError("RIDGE_PERSISTENCE_IDENTITY_INVALID")
    bounds = payload.get("boundaries") or {}
    for field in ("new_model_prediction", "original_shared_ridge_h20_cohort", "signed_model_promotion",
                  "allocation_authority", "broker_action", "live_trading_change", "paper_broker_fill"):
        if bounds.get(field) is not False:
            raise RuntimeError("RIDGE_PERSISTENCE_BOUNDARY_INVALID")
    if bounds.get("research_only") is not True:
        raise RuntimeError("RIDGE_PERSISTENCE_RESEARCH_ONLY_REQUIRED")
    forward = payload.get("forward") or {}
    status = str(forward.get("status") or "")
    if status not in {"AWAITING_ENTRY_FINALITY", "OPEN", "RESOLVED"}:
        raise RuntimeError("RIDGE_PERSISTENCE_FORWARD_STATUS_INVALID")
    metrics = None if status == "AWAITING_ENTRY_FINALITY" else {
        key: forward.get(key) for key in (
            "book_nav", "smh_nav", "equal13_nav", "book_return_bps",
            "book_minus_smh_matched_net_bps", "book_minus_equal13_matched_net_bps",
            "elapsed_post_entry_sessions", "remaining_sessions",
        )
    }
    return {
        "program_id": "RIDGE_FROZEN_WEIGHT_PERSISTENCE_DIAGNOSTIC",
        "kind": "frozen_september_weights_reentered_at_new_november_entry_close",
        "validation_grade": "FROZEN_WEIGHT_PERSISTENCE_OBSERVER_ONLY",
        "evidence_grade": "PROSPECTIVE_DIAGNOSTIC_" + status,
        "source_model": payload.get("source_model"),
        "source_signal_date": payload.get("source_signal_date"),
        "freeze_source_commit_sha": payload.get("freeze_source_commit_sha"),
        "freeze_observed_at_utc": payload.get("freeze_observed_at_utc"),
        "original_adapter_git_blob": payload.get("original_adapter_git_blob"),
        "timing": forward,
        "scorecard": metrics,
        "paper_action": {"status": "NO_ACTION_OBSERVER_ONLY"},
        "boundaries": bounds,
        "decision_use": "Compare frozen historical weight persistence with matched SMH/equal13; never classify as a new fitted Ridge prediction or broker fill.",
    }


def _decision_chain(lanes: list[dict[str, Any]]) -> dict[str, Any]:
    by_id = {str(x.get("program_id")): x for x in lanes}
    p46 = by_id.get("P46", {})
    semi = by_id.get("SEMICONDUCTOR_SHARED_RIDGE", {})
    hb = by_id.get("HOMEBUILDERS", {})
    large = by_id.get("GENERALIZED_LARGECAP_RIDGE", {})
    p249 = by_id.get("P249_P266", {})
    p558 = by_id.get("P558", {})
    clo = by_id.get("SENIOR_CLO", {})
    return {
        "regime": {
            "source": "P46",
            "selected": (p46.get("signal") or {}).get("selected", []),
            "authority": "context_only" if not p46.get("scientific_forward_credit") else "forward_validated_context",
        },
        "sectors": {
            "semiconductor": {
                "positive_breadth": (semi.get("signal") or {}).get("positive_breadth"),
                "action": (semi.get("paper_action") or {}).get("status"),
                "prospective_evidence": semi.get("prospective_evidence", {}),
                "evidence_grade": semi.get("evidence_grade"),
            },
            "homebuilders": {
                "admitted": (hb.get("signal") or {}).get("admitted_symbols", []),
                "horizons": (hb.get("signal") or {}).get("duration_horizon_sessions_by_symbol", {}),
                "prospective_evidence": hb.get("prospective_evidence", {}),
                "evidence_grade": hb.get("evidence_grade"),
            },
        },
        "tickers": {
            "semiconductor_positive": (semi.get("signal") or {}).get("positive_symbols", []),
            "largecap_positive_corroboration": (large.get("signal") or {}).get("positive_symbols", []),
            "largecap_negative_corroboration": (large.get("signal") or {}).get("negative_symbols", []),
        },
        "portfolio": {
            "source": "P249_P266",
            "target_weights": p249.get("paper_action", {}),
            "validation_grade": p249.get("validation_grade"),
        },
        "diversification": {
            "KMLM": p558.get("scorecard", {}),
            "JAAA": clo.get("scorecard", {}),
        },
        "realized_excess": {
            "p266_increment_bps": (p249.get("scorecard") or {}).get("p266_increment_cumulative_bps"),
            "KMLM_vs_incumbent_bps": (p558.get("scorecard") or {}).get("excess_vs_incumbent_bps"),
            "KMLM_vs_cash_control_bps": (p558.get("scorecard") or {}).get("excess_vs_matched_cash_control_bps"),
            "JAAA_vs_incumbent_bps": (clo.get("scorecard") or {}).get("excess_vs_incumbent_bps"),
            "JAAA_vs_cash_control_bps": (clo.get("scorecard") or {}).get("excess_vs_matched_cash_control_bps"),
            "semiconductor_mean_ticker_book_excess_vs_smh_bps": (semi.get("prospective_evidence") or {}).get("mean_ticker_book_excess_vs_smh_bps"),
            "semiconductor_legacy_smh_comparison_basis": (semi.get("prospective_evidence") or {}).get("legacy_mean_ticker_book_excess_vs_smh_basis"),
            "semiconductor_mean_ticker_book_excess_vs_smh_net_bps": (semi.get("prospective_evidence") or {}).get("mean_ticker_book_excess_vs_smh_net_bps"),
            "semiconductor_mean_ticker_book_excess_vs_equal_weight_13_net_bps": (semi.get("prospective_evidence") or {}).get("mean_ticker_book_excess_vs_equal_weight_13_net_bps"),
            "semiconductor_matched_cost_projection_status": (semi.get("prospective_evidence") or {}).get("matched_cost_projection_status"),
            "homebuilders_mean_excess_vs_itb_bps": (hb.get("prospective_evidence") or {}).get("mean_excess_vs_itb_bps"),
        },
        "resulting_market_decision_rule": (
            "Use P249/P266 as the frozen base research portfolio; treat P46 as regime context; add only native prospectively "
            "authorized cohorts such as Semiconductor three-book cohorts; use Homebuilders and generalized large-cap transport "
            "as decision evidence until a frozen sizing book exists; do not promote KMLM/JAAA substitutions until excess evidence is sufficient."
        ),
    }


def _load_ledger_copies(root: Path, name: str) -> dict[str, Any] | None:
    """Reject conflicting transport copies of a canonical scoreboard input.

    A recursive artifact root can contain multiple copies of the same producer
    basename. Never select one by directory enumeration order. Byte-identical
    copies are safe; a conflicting copy fails closed without exposing paths or
    input contents in public logs.
    """
    matches = sorted(root.rglob(name))
    if not matches:
        return None
    raw = matches[0].read_bytes()
    digest = hashlib.sha256(raw).digest()
    for path in matches[1:]:
        if hashlib.sha256(path.read_bytes()).digest() != digest:
            raise ValueError(f"CONFLICTING_SCOREBOARD_INPUT:{name}")
    payload = json.loads(raw)
    if not isinstance(payload, dict):
        raise ValueError(f"INVALID_SCOREBOARD_INPUT:{name}")
    return payload


def _load_prospective_ledger(root: Path) -> dict[str, Any] | None:
    """Use the freshly resolved ledger, never the prior-current history copy.

    The report job intentionally stages both a historical main snapshot under
    prior-current/ and a newly resolved producer under prospective-current/.
    They are different authorities, not conflicting copies of one current
    artifact. Conflicting duplicates *within* the selected current producer
    directory still fail closed through _load.
    """
    name = "forward_prospective_cohort_ledger_r1.json"
    current = root / "prospective-current"
    if current.is_dir():
        if not (current / name).is_file():
            raise ValueError("CURRENT_PROSPECTIVE_LEDGER_NOT_MATERIALIZED")
        return _load_ledger_copies(current, name)
    if (root / "prior-current" / name).is_file():
        raise ValueError("CURRENT_PROSPECTIVE_LEDGER_NOT_MATERIALIZED")
    return _load_ledger_copies(root, name)


def build(root: Path) -> dict[str, Any]:
    ledger = _load_prospective_ledger(root)
    p438_predecessor = _p438_semiconductor_predecessor(
        _load(root, "p438_semiconductor_forward_mtd_r1.json")
    )
    lanes = [
        _p46(_load(root, "p46_forward_observation_v2.json")),
        _p249(_load(root, "forward_p249_p266_shadow_r1.json")),
        _challenger(_load(root, "forward_p558_current_core_shadow_r1.json"), "P558", "KMLM"),
        _challenger(_load(root, "forward_senior_clo_current_core_shadow_r1.json"), "SENIOR_CLO", "JAAA"),
    ]
    native = _load_native_adapters(root)
    for program_id in EXPECTED_PRIVATE_ADAPTERS:
        payload = native.get(program_id)
        if payload:
            lanes.append(_native_lane(payload, _prospective_state(ledger, program_id)))
        else:
            lanes.append({
                "program_id": program_id,
                "status": "ADAPTER_RESULT_NOT_PRESENT",
                "validation_grade": "NO_CURRENT_NATIVE_RESULT",
                "decision_use": "Adapter contract exists; current sanitized native result has not been supplied to this report run.",
            })

    ridge_persistence = _load(root, "ridge_frozen_weight_persistence_forward_r1.json")
    if ridge_persistence is not None:
        lanes.append(_ridge_persistence_lane(ridge_persistence))

    semi_lane = next((row for row in lanes if row.get("program_id") == "SEMICONDUCTOR_SHARED_RIDGE"), None)
    semi_prospective = (
        semi_lane.get("prospective_evidence", {})
        if isinstance(semi_lane, dict)
        else _prospective_state(ledger, "SEMICONDUCTOR_SHARED_RIDGE")
    )
    semiconductor_continuity = _semiconductor_program_continuity(
        p438_predecessor,
        semi_prospective,
    )
    if isinstance(semi_lane, dict):
        semi_lane["program_continuity"] = semiconductor_continuity

    actionable_context = []
    for lane in lanes:
        if lane.get("program_id") == "P46" and lane.get("signal", {}).get("selected"):
            actionable_context.append({
                "source": "P46",
                "intel": "Cross-asset relative preference",
                "state": lane["signal"]["selected"],
                "authority": "context_only" if not lane.get("scientific_forward_credit") else "forward_validated_context",
            })
        if lane.get("program_id") == "P249_P266" and lane.get("paper_action"):
            actionable_context.append({
                "source": "P249_P266",
                "intel": "Current frozen portfolio expression",
                "state": lane["paper_action"],
                "authority": "research_shadow_only",
            })
        if lane.get("program_id") in EXPECTED_PRIVATE_ADAPTERS and lane.get("signal"):
            actionable_context.append({
                "source": lane["program_id"],
                "intel": lane.get("kind"),
                "state": lane.get("signal"),
                "authority": "research_only_native_semantics",
            })

    missing = [p for p in EXPECTED_PRIVATE_ADAPTERS if p not in native]
    p249_lane = next((x for x in lanes if x.get("program_id") == "P249_P266"), {})
    p249_health = p249_lane.get("source_health") or {}
    ledger_freshness = {} if ledger is None else (ledger.get("freshness") or {})
    market_data_dates = [
        str(value)[:10]
        for value in (
            p249_health.get("latest_scored_common_session"),
            None if ledger is None else ledger.get("market_data_asof"),
        )
        if value
    ]
    common_asof = min(market_data_dates) if market_data_dates else None
    freshness = {
        "common_market_data_asof": common_asof,
        "p249_p266_source_health": p249_health,
        "prospective_ledger": ledger_freshness,
        "freshness_gap_visible": bool(
            p249_health.get("common_session_lags_source_max")
            or ledger_freshness.get("freshness_gap_visible")
            or p249_health.get("lagging_symbols_vs_source_max")
            or ledger_freshness.get("lagging_symbols_by_program")
        ),
        "rule": "A successful workflow is not sufficient freshness proof. Consumers must compare the common market-data date with the expected completed exchange session and inspect per-symbol source health.",
    }
    return {
        "schema": SCHEMA,
        "generated_at": datetime.now(timezone.utc).isoformat(),
        "purpose": "Daily/on-demand forward validation and market-decision reporting across frozen research survivors.",
        "lanes": lanes,
        "program_continuity": {
            "SEMICONDUCTOR_FORWARD": semiconductor_continuity,
        },
        "model_competition": _model_competition(lanes, ledger, semiconductor_continuity),
        "market_decision_context": actionable_context,
        "decision_chain": _decision_chain(lanes),
        "freshness": freshness,
        "coverage": {
            "scored_now": [x.get("program_id") for x in lanes if x.get("signal")],
            "adapter_contracts_ready": list(EXPECTED_PRIVATE_ADAPTERS),
            "native_result_gaps": missing,
            "ridge_persistence_diagnostic": "NOT_SUPPLIED" if ridge_persistence is None else ridge_persistence.get("forward", {}).get("status"),
            "prospective_ledger": {
                "present": ledger is not None,
                "market_data_asof": None if ledger is None else ledger.get("market_data_asof"),
                "programs": [] if ledger is None else sorted((ledger.get("summary") or {}).keys()),
            },
            "predecessor_forward_identities": {
                "P438_SEMICONDUCTOR_FORWARD_MTD_R1": p438_predecessor.get("present") is True,
            },
        },
        "interpretation": {
            "weight_is_not_forecast": True,
            "positive_model_score_is_not_position_size": True,
            "forward_score_requires_matched_benchmark_or_control": True,
            "small_samples_are_not_promotion_evidence": True,
            "daily_score_does_not_imply_daily_turnover": True,
            "prospective_evidence_does_not_grant_allocation_authority": True,
            "program_clock_is_not_current_cohort_clock": True,
            "overlapping_forward_cohort_sessions_are_not_additive": True,
            "broker_or_live_authority": False,
        },
    }



def _model_competition(
    lanes: list[dict[str, Any]],
    ledger: dict[str, Any] | None,
    continuity: dict[str, Any],
) -> dict[str, Any]:
    """Read-only model competition: cohort credit is identity-bound, not a session counter.

    A resolved observation, model improvement, signed qualification, governed
    promotion and broker permission are separate events. No cross-market
    numerical rank exists without matched horizon, costs and capital.
    """
    by_program = {str(row.get("program_id")): row for row in lanes}
    cohort_rows = [] if ledger is None else list(ledger.get("cohorts") or [])
    groups = {
        "SEMICONDUCTOR_SHARED_RIDGE": ("learned_opportunity_model", "semiconductor_fixed20_13name_stock_net_vs_smh_and_ew13"),
        "HOMEBUILDERS": ("adaptive_duration_policy", "homebuilders_adaptive_horizon_vs_itb"),
        "GENERALIZED_LARGECAP_RIDGE": ("learned_model_transport", "largecap_directional_transport_no_funded_book"),
    }

    def metric(value: Any) -> float | None:
        if isinstance(value, bool) or not isinstance(value, (float, int)):
            return None
        return float(value) if math.isfinite(float(value)) else None

    rows: list[dict[str, Any]] = []
    for program, (model_role, comparison_group) in groups.items():
        lane = by_program.get(program) or {}
        cohorts = [row for row in cohort_rows if row.get("program_id") == program]
        ids = [str(row.get("cohort_id") or "") for row in cohorts]
        if len(ids) != len(set(ids)) or any(not x for x in ids):
            raise ValueError("duplicate or missing native cohort identity " + program)
        resolved = [row for row in cohorts if row.get("status") == "RESOLVED"]
        open_rows = [row for row in cohorts if row.get("status") in {
            "REGISTERED", "AWAITING_ENTRY_SESSION", "OPEN", "PARTIALLY_RESOLVED",
        }]
        summary = {} if ledger is None else (ledger.get("summary") or {}).get(program) or {}
        count_consistent = (
            ledger is not None
            and int(summary.get("registered_cohorts", len(cohorts))) == len(cohorts)
            and int(summary.get("resolved_cohorts", len(resolved))) == len(resolved)
            and int(summary.get("open_cohorts", len(open_rows))) == len(open_rows)
        ) if program in ("SEMICONDUCTOR_SHARED_RIDGE", "HOMEBUILDERS") else None
        no_native_cohort = program == "GENERALIZED_LARGECAP_RIDGE"
        data = (lane.get("prospective_evidence") or {})
        resolution = data.get("current_resolution") or {}
        matched = resolution.get("matched_after_cost") or {}
        summary_econ = resolution.get("summary") or {}
        diagnostics = lane.get("scorecard") or {}
        if program == "SEMICONDUCTOR_SHARED_RIDGE":
            economics = {
                "sleeve_net_bps": metric(resolution.get("ticker_book_net_return_bps")),
                "matched_smh_net_excess_bps": metric(matched.get("ticker_minus_smh_net_bps")),
                "matched_equal13_net_excess_bps": metric(matched.get("ticker_minus_equal_weight_13_net_bps")),
                "matched_qqq_excess_bps_reported": metric(resolution.get("ticker_book_excess_vs_qqq_bps")),
                "portfolio_nav_fraction": 0.05,
            }
            evidence_stage = "FIRST_H20_RESOLVED_OWNER_MONITORED_REVIEW_REQUIRED" if resolved and count_consistent else "AWAITING_OR_INCONSISTENT_NATIVE_COHORT"
        elif program == "HOMEBUILDERS":
            economics = {
                "mean_net_bps": metric(summary_econ.get("mean_net_return_bps")),
                "mean_excess_vs_itb_bps": metric(summary_econ.get("mean_excess_vs_itb_bps")),
                "mean_excess_vs_qqq_bps": metric(summary_econ.get("mean_excess_vs_qqq_bps")),
                "resolved_symbol_observations": summary_econ.get("resolved_observations"),
            }
            evidence_stage = "RESOLVED_ADAPTIVE_DURATION_DIAGNOSTIC" if resolved and count_consistent else "AWAITING_OR_INCONSISTENT_NATIVE_COHORT"
        else:
            economics = {
                "observed_sessions": diagnostics.get("forward_sessions_completed"),
                "directional_hit_rate": metric(diagnostics.get("directional_sign_hit_rate_current")),
                "mean_excess_vs_spy_bps": metric(diagnostics.get("mean_directional_excess_vs_spy_bps_current")),
                "mean_excess_vs_qqq_bps": metric(diagnostics.get("mean_directional_excess_vs_qqq_bps_current")),
            }
            evidence_stage = "RETROSPECTIVE_TRANSPORT_ONLY_NO_CREDITED_H20"
        first_count = bool(resolved) and count_consistent is True
        rows.append({
            "program_id": program,
            "role": model_role,
            "comparison_group": comparison_group,
            "position_in_comparable_group": None,
            "ranking_basis": "GROUP_ONLY_MATCHED_AFTER_COST_NO_GLOBAL_NUMERIC_RANK",
            "source_lane_present": bool(lane),
            "native_cohort_credit_applicable": not no_native_cohort,
            "native_registered_cohorts": len(cohorts) if not no_native_cohort else 0,
            "native_resolved_cohorts": len(resolved) if not no_native_cohort else 0,
            "native_open_cohorts": len(open_rows) if not no_native_cohort else 0,
            "native_cohort_summary_consistent": count_consistent,
            "first_cohort_count_checkpoint_met": first_count,
            "second_native_cohort_status": (
                "NOT_REGISTERED" if len(cohorts) < 2 else
                "RESOLVED" if len(resolved) >= 2 else "REGISTERED_NOT_YET_RESOLVED"
            ) if not no_native_cohort and count_consistent is True else "NOT_ESTABLISHED",
            "full_scientific_confidence_target": 20 if program == "SEMICONDUCTOR_SHARED_RIDGE" else None,
            "full_scientific_confidence_met": (
                len(resolved) >= 20 and count_consistent is True
            ) if program == "SEMICONDUCTOR_SHARED_RIDGE" else None,
            "evidence_stage": evidence_stage,
            "matched_economics": economics,
            "monitored_live_eligibility": "OWNER_ADJUDICATION_AND_SIGNED_EVIDENCE_REQUIRED",
            "monitored_live_authorized": False,
            "broker_submit_authority": False,
            "latest_native_signal_date": lane.get("signal_date"),
            "cohort_ids": ids,
        })
    return {
        "schema": "research.forward_model_competition_r1",
        "data_cutoff": None if ledger is None else ledger.get("market_data_asof"),
        "native_ledger_available": ledger is not None,
        "scope": "PUBLIC_NATIVE_MODELS_ONLY_NOT_COMPLETE_FOUNDRY_LEARNED_MODEL_BENCH",
        "model_rows": rows,
        "comparison_policy": {
            "global_return_rank_allowed": False,
            "rule": "Rank only like-for-like after-cost prospective books with matched benchmark, horizon, funding, period, and independent cohort identity.",
            "one_resolved_cohort": "COUNT_CHECKPOINT_NOT_AUTOMATIC_ECONOMIC_PASS_OR_LIVE_PERMISSION",
            "twenty_independent_resolved": "STRONGER_FULL_SCIENTIFIC_CONFIDENCE_FOR_SHARED_RIDGE_NOT_EARLY_GATE",
            "research_vs_forward": "Private Foundry survivor inventory needs a separate admitted source-bound consumer; do not infer absent models were rejected.",
            "predecessor_no_double_count": bool(continuity.get("overlapping_sessions_are_not_additive", True)),
        },
        "source_warnings": [
            "Public native producer retains only existing frozen model adapters; historical model results may not be in this feed.",
            "Predecessor P438 and large-cap directional sessions are not additional Shared Ridge H20 cohorts.",
            "No signed model issuer, Arena decision, broker fill, or live permission is conferred by these rankings.",
        ],
    }


def self_test() -> None:
    import tempfile

    with tempfile.TemporaryDirectory() as d:
        root = Path(d)
        (root / "p46_forward_observation_v2.json").write_text(json.dumps({
            "decision": {"selected": ["DBC", "QQQ"], "scores": {"DBC": 0.85}, "target_weights": {"DBC": 0.5, "QQQ": 0.5}, "scientific_forward_credit_authorized": False},
            "operational_shadow": {"anchor_date": "2026-09-09", "latest_date": "2026-09-09"},
        }))
        (root / "forward_p249_p266_shadow_r1.json").write_text(json.dumps({
            "current_state": {"p249_core": {"SOXX": 0.4}, "p266": {"XBI": 1.0}, "p249_plus_p266": {"SOXX": 0.3, "XBI": 0.1}},
            "source_health": {"source_max_date": "2026-09-13", "latest_scored_common_session": "2026-09-12", "lagging_symbols_vs_source_max": ["XBI"], "common_session_lags_source_max": True},
            "forward": {"p249_core_net": {"cumulative_return": 0.01}, "p249_plus_p266_net": {"cumulative_return": 0.009, "days": 2}, "satellite_increment_cumulative": -0.001},
        }))
        semi = {
            "schema": ADAPTER_SCHEMA,
            "program_id": "SEMICONDUCTOR_SHARED_RIDGE",
            "kind": "daily_entry_value_with_three_book_expression",
            "signal_date": "2026-09-10",
            "signal": {"positive_symbols": ["AMAT"], "positive_breadth": 0.5},
            "timing": {"execution_delay_sessions": 1, "holding_horizon_sessions": 20},
            "paper_action": {"status": "PAPER_COHORT_READY"},
            "validation": {"state": "PROSPECTIVE_ELIGIBLE"},
        }
        hb = {
            "schema": ADAPTER_SCHEMA,
            "program_id": "HOMEBUILDERS",
            "kind": "entry_admission_plus_adaptive_duration",
            "signal_date": "2026-09-10",
            "signal": {"admitted_symbols": ["CCS"], "duration_horizon_sessions_by_symbol": {"CCS": 5}},
            "timing": {"execution_delay_sessions": 1, "candidate_holding_horizons_sessions": [5, 60]},
            "paper_action": {"status": "OBSERVATION_ONLY_NO_FROZEN_SIZING_AUTHORITY"},
            "validation": {"state": "PROSPECTIVE_DIAGNOSTIC_NO_PROMOTION"},
        }
        large = {
            "schema": ADAPTER_SCHEMA,
            "program_id": "GENERALIZED_LARGECAP_RIDGE",
            "kind": "target_excluded_transport_corroboration",
            "signal_date": "2026-09-10",
            "signal": {"positive_symbols": ["CAT"], "negative_symbols": ["MSFT"]},
            "timing": {"execution_delay_sessions": 1, "holding_horizon_sessions": 20},
            "paper_action": {"status": "CORROBORATION_ONLY_NO_FROZEN_BOOK"},
            "validation": {"state": "TRANSPORT_FORWARD_OBSERVATION"},
        }
        for i, payload in enumerate((semi, hb, large)):
            (root / f"forward_program_adapter_{i}.json").write_text(json.dumps(payload))
        (root / "forward_prospective_cohort_ledger_r1.json").write_text(json.dumps({
            "schema": LEDGER_SCHEMA,
            "market_data_asof": "2026-09-10",
            "freshness": {"freshness_gap_visible": False, "lagging_symbols_by_program": {}},
            "cohorts": [
                {"cohort_id": "HOMEBUILDERS:2026-09-10:test", "program_id": "HOMEBUILDERS", "signal_date": "2026-09-10", "first_registered_at": "2026-09-11T00:00:00+00:00", "status": "OPEN", "resolution": {"entry_date": "2026-09-11", "sessions_completed": 1}},
                {"cohort_id": "SEMICONDUCTOR_SHARED_RIDGE:2026-09-10:test", "program_id": "SEMICONDUCTOR_SHARED_RIDGE", "signal_date": "2026-09-10", "first_registered_at": "2026-09-11T00:00:00+00:00", "status": "AWAITING_ENTRY_SESSION", "resolution": None},
            ],
            "summary": {
                "HOMEBUILDERS": {"registered_cohorts": 1, "resolved_cohorts": 0, "open_cohorts": 1, "late_registration_rejections": 0, "minimum_resolved_for_promotion": None, "resolved_observations": 0, "mean_excess_vs_itb_bps": None},
                "SEMICONDUCTOR_SHARED_RIDGE": {"registered_cohorts": 1, "resolved_cohorts": 0, "open_cohorts": 1, "late_registration_rejections": 0, "minimum_resolved_for_promotion": 20, "mean_ticker_book_excess_vs_smh_bps": None},
            },
        }))
        (root / "ridge_frozen_weight_persistence_forward_r1.json").write_text(json.dumps({
            "schema": "research.ridge_frozen_weight_persistence_forward_r1",
            "program_id": "RIDGE_FROZEN_WEIGHT_PERSISTENCE_DIAGNOSTIC",
            "source_model": "SEMICONDUCTOR_SHARED_RIDGE",
            "source_signal_date": "2026-09-11",
            "freeze_source_commit_sha": "b" * 40,
            "freeze_observed_at_utc": "2026-11-05T10:38:44Z",
            "original_adapter_git_blob": "a" * 40,
            "forward": {"status": "AWAITING_ENTRY_FINALITY", "entry_date": "2026-11-06",
                        "elapsed_post_entry_sessions": 0, "promotion_authority": False},
            "boundaries": {
                "research_only": True, "new_model_prediction": False,
                "original_shared_ridge_h20_cohort": False, "signed_model_promotion": False,
                "allocation_authority": False, "broker_action": False,
                "live_trading_change": False, "paper_broker_fill": False,
            },
        }))
        (root / "p438_semiconductor_forward_mtd_r1.json").write_text(json.dumps({
            "schema": "research.p438_semiconductor_forward_mtd_r1.v1",
            "workload_id": "P438_SEMICONDUCTOR_FORWARD_MTD_R1",
            "parent": "SEMICONDUCTOR_PREDICTED_VALUE_SCARCITY_FORWARD",
            "frozen_prediction_identity": {
                "research_foundry_branch_commit": "a" * 40,
                "prediction_blob_sha": "b" * 40,
                "generation_bar_date": "2026-09-04",
                "delay_sessions": 1,
                "hold_sessions": 20,
                "cost_bps": 25.0,
            },
            "classification": "FIXED20_TARGET_UNRESOLVED__DESCRIPTIVE_PATH_ONLY",
            "rows": [{
                "symbol": "AMAT",
                "latest_common_date": "2026-09-13",
                "elapsed_close_to_close_sessions": 4,
                "remaining_sessions_to_fixed20": 16,
                "final_target_resolved": False,
            }],
        }))
        out = build(root)
        assert out["schema"] == SCHEMA
        assert out["lanes"][0]["validation_grade"] == "SHAKEDOWN_ONLY"
        assert out["lanes"][1]["economic_current_admitted"] is False
        assert out["lanes"][1]["validation_grade"] == "ECONOMIC_SOURCE_NOT_ADMITTED"
        assert all(v is None for v in out["lanes"][1]["scorecard"].values())
        assert _funded_excess_metrics(-0.04, 0.17) == (0.21875, 0.20999999999999996) or (
            abs(_funded_excess_metrics(-0.04, 0.17)[0] - 0.21875) < 1e-12
            and abs(_funded_excess_metrics(-0.04, 0.17)[1] - 0.21) < 1e-12
        )
        assert _funded_excess_metrics(-1.0, 0.17) == (None, None)
        synthetic = {
            "schema": "research.forward_p249_p266_shadow_r1",
            "parent": "P249/P266/P278",
            "workload_id": "FORWARD_P249_P266_SHADOW_R1",
            "status": "FORWARD_OBSERVING",
            "source_health": {"unresolved_forward_gap": None, "latest_scored_common_session": "2026-09-11"},
            "forward": {
                "economic_continuity_verified": True, "latest_close": "2026-09-11",
                "observations": [{"date": "2026-09-10", "satellite_increment_net": 0.1}, {"date": "2026-09-11", "satellite_increment_net": 0.1}],
                "p249_core_net": {"days": 2, "cumulative_return": -0.04},
                "p249_plus_p266_net": {"days": 2, "cumulative_return": 0.17},
                "satellite_increment_cumulative": 0.22,
            },
            "current_state": {"p249_core": {"SOXX": 1.0}, "p266": {"XBI": 1.0}, "p249_plus_p266": {"XBI": 1.0}},
        }
        funded = _p249(synthetic)
        assert funded["economic_current_admitted"] is True
        assert funded["scorecard"]["p266_relative_wealth_excess_bps"] == 2187.5
        assert funded["scorecard"]["p266_increment_cumulative_bps"] == 2187.5
        assert funded["scorecard"]["p266_cumulative_return_difference_bps"] == 2100.0
        assert funded["scorecard"]["p266_legacy_compounded_daily_spread_bps"] == 2200.0
        assert funded["scorecard"]["p266_increment_metric_semantics"] == "CONSTANT_TARGET_SHADOW_COMBO_NAV_OVER_CORE_NAV_MINUS_ONE"
        assert funded["scorecard"]["p266_execution_limit"] == "IMPLICIT_DAILY_TARGET_RESET_WITH_UNPRICED_INTRAMONTH_TURNOVER"
        assert "reapplies target weights daily" in funded["timing"]["holding_rule"]
        assert "not trade or funded rebalance evidence" in funded["timing"]["entry_rule"]
        stats = _challenger_session_stats({
            "challenger_observations": [
                {"date": "2026-09-10", "net_return": 0.02, "core_return": 0.01},
                {"date": "2026-09-11", "net_return": -0.01, "core_return": 0.0},
            ],
            "matched_control_observations": [
                {"date": "2026-09-10", "net_return": 0.015},
                {"date": "2026-09-11", "net_return": -0.02},
            ],
        })
        assert stats["vs_incumbent"] == {"observed_sessions": 2, "positive_sessions": 1, "hit_rate": 0.5}
        assert stats["vs_matched_cash_control"] == {"observed_sessions": 2, "positive_sessions": 2, "hit_rate": 1.0}
        assert out["coverage"]["native_result_gaps"] == []
        assert out["coverage"]["ridge_persistence_diagnostic"] == "AWAITING_ENTRY_FINALITY"
        persistence_lane = next(row for row in out["lanes"] if row["program_id"] == "RIDGE_FROZEN_WEIGHT_PERSISTENCE_DIAGNOSTIC")
        assert persistence_lane["scorecard"] is None
        assert persistence_lane["paper_action"]["status"] == "NO_ACTION_OBSERVER_ONLY"
        assert persistence_lane["boundaries"]["broker_action"] is False
        assert persistence_lane["evidence_grade"] == "PROSPECTIVE_DIAGNOSTIC_AWAITING_ENTRY_FINALITY"
        invalid_persistence = {
            "schema": "research.ridge_frozen_weight_persistence_forward_r1",
            "program_id": "RIDGE_FROZEN_WEIGHT_PERSISTENCE_DIAGNOSTIC",
            "forward": {"status": "OPEN"},
            "boundaries": dict(persistence_lane["boundaries"], broker_action=True),
        }
        try:
            _ridge_persistence_lane(invalid_persistence)
        except RuntimeError as exc:
            assert str(exc) == "RIDGE_PERSISTENCE_BOUNDARY_INVALID"
        else:
            raise AssertionError("research observer may not inherit broker authority")
        assert out["decision_chain"]["sectors"]["homebuilders"]["horizons"] == {"CCS": 5}
        native_by_id = {x["program_id"]: x for x in out["lanes"]}
        assert native_by_id["HOMEBUILDERS"]["evidence_grade"] == "PROSPECTIVE_OPEN"
        assert native_by_id["SEMICONDUCTOR_SHARED_RIDGE"]["evidence_grade"] == "PROSPECTIVE_AWAITING_ENTRY_SESSION"
        assert native_by_id["SEMICONDUCTOR_SHARED_RIDGE"]["validation_grade"] == "PROSPECTIVE_SIGNAL_READY"
        assert native_by_id["SEMICONDUCTOR_SHARED_RIDGE"]["entry_eligible"] is True
        assert native_by_id["SEMICONDUCTOR_SHARED_RIDGE"]["forward_science_stages"]["resolved_cohort_count"] == 0
        one = _separate_forward_science_stages({"resolved_cohorts": 1, "minimum_resolved_for_promotion": 20})
        assert one["forward_sanity_stage"] == "RESOLVED_COHORT_OBSERVED_ISSUER_ENVELOPE_PENDING"
        assert one["full_promotion_sample_floor_reached"] is False
        assert one["live_canary_eligibility_stage"] == "INDEPENDENT_OWNER_ADJUDICATION_REQUIRED"
        twenty = _separate_forward_science_stages({"resolved_cohorts": 20, "minimum_resolved_for_promotion": 20})
        assert twenty["full_promotion_sample_floor_reached"] is True
        assert twenty["promotion_authority"] is False
        assert out["coverage"]["prospective_ledger"]["present"] is True
        assert out["freshness"]["freshness_gap_visible"] is True
        assert out["freshness"]["p249_p266_source_health"]["lagging_symbols_vs_source_max"] == ["XBI"]
        assert out["interpretation"]["daily_score_does_not_imply_daily_turnover"] is True
        assert out["interpretation"]["prospective_evidence_does_not_grant_allocation_authority"] is True
        continuity = out["program_continuity"]["SEMICONDUCTOR_FORWARD"]
        assert continuity["first_frozen_signal_date"] == "2026-09-04"
        assert continuity["predecessor"]["elapsed_close_to_close_sessions"] == 4
        assert continuity["current_cohort"]["signal_date"] == "2026-09-10"
        assert continuity["overlapping_sessions_are_not_additive"] is True
        assert out["coverage"]["predecessor_forward_identities"]["P438_SEMICONDUCTOR_FORWARD_MTD_R1"] is True
        competition = out["model_competition"]
        assert competition["scope"] == "PUBLIC_NATIVE_MODELS_ONLY_NOT_COMPLETE_FOUNDRY_LEARNED_MODEL_BENCH"
        assert len(competition["model_rows"]) == 3
        rows = {r["program_id"]: r for r in competition["model_rows"]}
        assert rows["SEMICONDUCTOR_SHARED_RIDGE"]["native_open_cohorts"] == 1
        assert rows["SEMICONDUCTOR_SHARED_RIDGE"]["first_cohort_count_checkpoint_met"] is False
        assert rows["SEMICONDUCTOR_SHARED_RIDGE"]["second_native_cohort_status"] == "NOT_REGISTERED"
        assert rows["SEMICONDUCTOR_SHARED_RIDGE"]["monitored_live_authorized"] is False
        assert rows["HOMEBUILDERS"]["native_registered_cohorts"] == 1
        assert rows["GENERALIZED_LARGECAP_RIDGE"]["native_cohort_credit_applicable"] is False
        assert all(r["position_in_comparable_group"] is None for r in rows.values())
        assert competition["comparison_policy"]["global_return_rank_allowed"] is False
        resolved_fixture = dict(json.loads((root / "forward_prospective_cohort_ledger_r1.json").read_text()))
        resolved_fixture["cohorts"][1]["status"] = "RESOLVED"
        resolved_fixture["summary"]["SEMICONDUCTOR_SHARED_RIDGE"].update({"resolved_cohorts": 1, "open_cohorts": 0})
        fake = _model_competition(out["lanes"], resolved_fixture, out["program_continuity"]["SEMICONDUCTOR_FORWARD"])
        first = next(r for r in fake["model_rows"] if r["program_id"] == "SEMICONDUCTOR_SHARED_RIDGE")
        assert first["first_cohort_count_checkpoint_met"] is True
        assert first["full_scientific_confidence_met"] is False
        assert first["second_native_cohort_status"] == "NOT_REGISTERED"
        assert first["monitored_live_authorized"] is False
        resolved_fixture["summary"]["SEMICONDUCTOR_SHARED_RIDGE"]["resolved_cohorts"] = 2
        mismatched = _model_competition(out["lanes"], resolved_fixture, {})
        assert next(r for r in mismatched["model_rows"] if r["program_id"] == "SEMICONDUCTOR_SHARED_RIDGE")["first_cohort_count_checkpoint_met"] is False

        frozen = {
            "cohort_id": "SEMICONDUCTOR_SHARED_RIDGE:2026-09-11:fixed20",
            "program_id": "SEMICONDUCTOR_SHARED_RIDGE",
            "signal_date": "2026-09-11",
            "first_registered_at": "2026-09-12T00:00:00+00:00",
            "status": "RESOLVED",
            "resolution": {"ticker_book_net_return_bps": 895.5707,
                           "ticker_book_excess_vs_smh_bps": -18.3719},
        }
        projected = {
            "status": "DERIVED_FROM_FROZEN_RESOLVED_COHORT_NO_OUTCOME_BACKFILL",
            "ticker_minus_smh_net_bps": -8.3719,
            "ticker_minus_equal_weight_13_net_bps": -125.2211,
            "original_resolution_mutated": False,
            "alpha_or_promotion_authority": False,
        }
        ledger = {
            "schema": LEDGER_SCHEMA,
            "cohorts": [frozen],
            "summary": {"SEMICONDUCTOR_SHARED_RIDGE": {
                "registered_cohorts": 1, "resolved_cohorts": 1, "open_cohorts": 0,
                "mean_ticker_book_excess_vs_smh_bps": -18.3719,
            }},
            "matched_after_cost_projections": {frozen["cohort_id"]: projected},
        }
        original_frozen = json.dumps(frozen, sort_keys=True)
        state = _prospective_state(ledger, "SEMICONDUCTOR_SHARED_RIDGE")
        assert state["mean_ticker_book_excess_vs_smh_bps"] == -18.3719
        assert state["mean_ticker_book_excess_vs_smh_net_bps"] == -8.3719
        assert state["mean_ticker_book_excess_vs_equal_weight_13_net_bps"] == -125.2211
        assert state["current_resolution"]["matched_after_cost"]["ticker_minus_smh_net_bps"] == -8.3719
        chain = _decision_chain([{"program_id": "SEMICONDUCTOR_SHARED_RIDGE", "prospective_evidence": state}])
        assert chain["realized_excess"]["semiconductor_mean_ticker_book_excess_vs_smh_bps"] == -18.3719
        assert chain["realized_excess"]["semiconductor_mean_ticker_book_excess_vs_smh_net_bps"] == -8.3719
        assert chain["realized_excess"]["semiconductor_mean_ticker_book_excess_vs_equal_weight_13_net_bps"] == -125.2211
        assert json.dumps(frozen, sort_keys=True) == original_frozen
        # A RESOLVED historical cohort must not generate a fresh paper ADD,
        # even when its adapter still contains PAPER_COHORT_READY and a positive score.
        resolved_lane = _native_lane(semi, state)
        assert resolved_lane["validation_grade"] == "RESOLVED_COHORT_OBSERVER_ONLY"
        assert resolved_lane["entry_eligible"] is False
        assert resolved_lane["paper_action"]["status"] == "NO_NEW_COHORT_ENTRY"
        assert resolved_lane["source_paper_action_status"] == "PAPER_COHORT_READY"
        assert _decision_chain([resolved_lane])["sectors"]["semiconductor"]["action"] == "NO_NEW_COHORT_ENTRY"
        # An unrelated/new native signal is not admitted by the old cohort ledger.
        mismatched_lane = _native_lane(dict(semi, signal_date="2026-09-12"), state)
        assert mismatched_lane["entry_eligible"] is False
        assert mismatched_lane["validation_grade"] == "RESOLVED_COHORT_OBSERVER_ONLY"
        # Missing ledger is never entry approval, regardless of adapter validation.
        missing_lane = _native_lane(semi)
        assert missing_lane["entry_eligible"] is False
        assert missing_lane["paper_action"]["status"] == "NO_NEW_COHORT_ENTRY"
        del ledger["matched_after_cost_projections"]
        absent = _prospective_state(ledger, "SEMICONDUCTOR_SHARED_RIDGE")
        assert absent["matched_cost_projection_status"] == "MATCHED_COST_PROJECTION_INCOMPLETE"
        assert absent["mean_ticker_book_excess_vs_smh_net_bps"] is None
        ledger["matched_after_cost_projections"] = {frozen["cohort_id"]: dict(projected, ticker_minus_smh_net_bps=True)}
        invalid = _prospective_state(ledger, "SEMICONDUCTOR_SHARED_RIDGE")
        assert invalid["matched_cost_projection_status"] == "MATCHED_COST_PROJECTION_INCOMPLETE"
        assert invalid["mean_ticker_book_excess_vs_smh_net_bps"] is None
    print("FORWARD_MARKET_SCOREBOARD_SELF_TEST=PASS")


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--input-root", default="artifacts")
    ap.add_argument("--output", default="artifacts/forward_market_scoreboard_r1.json")
    ap.add_argument("--self-test", action="store_true")
    args = ap.parse_args()
    if args.self_test:
        self_test()
        return
    out = build(Path(args.input_root))
    target = Path(args.output)
    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_text(json.dumps(out, indent=2, sort_keys=True, allow_nan=False))
    print(json.dumps({"schema": out["schema"], "scored_now": out["coverage"]["scored_now"], "native_result_gaps": out["coverage"]["native_result_gaps"]}, sort_keys=True))


if __name__ == "__main__":
    main()
