"""Bounded owning canonical-failure projection. No execution log or source data
is returned. The existing V2 terminal is encrypted to the verified owner key.
"""
from __future__ import annotations
from pathlib import Path
import re

SCHEMA="commandcenter.canonical_autotuner_failure.v1"
STAGES=("SOURCE_VAULT","SOURCE_RECEIPT","SOURCE_ROOT","CORPUS","CANONICAL_SESSION")
MARKER="CC809_V2_CANONICAL_STAGE="
CODES={
    "source_vault_manifest_schema_rejected":"SOURCE_VAULT_MANIFEST_SCHEMA",
    "source_vault_manifest_source_sha_rejected":"SOURCE_VAULT_MANIFEST_SOURCE",
    "source_vault_ciphertext_integrity_rejected":"SOURCE_VAULT_CIPHERTEXT",
    "source_vault_chunk_integrity_rejected":"SOURCE_VAULT_CHUNK_INTEGRITY",
    "source_vault_unwrap_not_approved":"SOURCE_VAULT_UNWRAP_NOT_APPROVED",
    "source_vault_unwrap_identity_rejected":"SOURCE_VAULT_UNWRAP_IDENTITY",
    "source_vault_unwrap_archive_identity_rejected":"SOURCE_VAULT_UNWRAP_ARCHIVE_IDENTITY",
    "source_vault_plaintext_integrity_rejected":"SOURCE_VAULT_PLAINTEXT_INTEGRITY",
    "source_archive_runtime_root_incomplete":"SOURCE_VAULT_RUNTIME_ROOT_INCOMPLETE",
    "source_archive_path_rejected":"SOURCE_VAULT_ARCHIVE_PATH",
    "source_vault_unwrap_retry_exhausted":"SOURCE_VAULT_UNWRAP_RETRY_EXHAUSTED",
    "canonical source receipt source_root missing":"SOURCE_ROOT_MISSING",
    "native_source_commit_mismatch":"CORPUS_SOURCE_COMMIT",
    "corpus_sha256_mismatch":"CORPUS_SHA256",
    "corpus_shape_mismatch":"CORPUS_SHAPE",
    "governed ordinary development derivative identity mismatch":"AUTOTUNER_DEVELOPMENT_DERIVATIVE_IDENTITY",
    "governed development row identity mismatch":"AUTOTUNER_DEVELOPMENT_ROW_IDENTITY",
    "registry did not select the exact governed ordinary derivative":"AUTOTUNER_REGISTRY_DERIVATIVE_IDENTITY",
    "primary backtest parameter identity mismatch":"AUTOTUNER_PARAMETER_IDENTITY",
    "canonical baseline scorer receipt missing":"AUTOTUNER_BASELINE_SCORE_POLICY",
    "canonical result exceeded max_output_bytes":"AUTOTUNER_RESULT_LIMIT",
}
CATEGORIES=frozenset(CODES.values())|frozenset(s+"_FAILED" for s in STAGES)|frozenset({
    "CANONICAL_PREPARE_FAILED","CANONICAL_SESSION_NOT_COMPLETED","CANONICAL_RESULT_SIZE","CANONICAL_TERMINAL_INVALID",
    "SOURCE_VAULT_UNWRAP_401","SOURCE_VAULT_UNWRAP_403","SOURCE_VAULT_UNWRAP_404",
    "SOURCE_VAULT_UNWRAP_409","SOURCE_VAULT_UNWRAP_429","SOURCE_VAULT_UNWRAP_5XX",
})
FORBIDDEN=("strategy_spec_write","runtime_activation","broker_submit","broker_cancel",
           "broker_flatten","promotion_mutation","live_trading")
class CanonicalFailure(RuntimeError):
    def __init__(self,stage,category):
        super().__init__("canonical workload failed")
        self.stage=stage
        self.category=category

def is_autotuner(body):
    try:
        jobs=body["invocation"]["portable_session"]["jobs"]
        return len(jobs)==1 and jobs[0]["request"]["capability_id"]=="AUTOTUNER_CAMPAIGN"
    except (KeyError,TypeError):return False

def classify_private_log(log_path:Path):
    # Only the final bounded working log is interpreted locally. No raw byte,
    # path, exception text or arbitrary regex capture leaves the runner.
    try:
        with log_path.open("rb") as f:
            f.seek(max(0,log_path.stat().st_size-65536))
            lines=f.read(65536).decode("utf-8","replace").splitlines()
    except OSError:
        return CanonicalFailure("CANONICAL_PREPARE","CANONICAL_PREPARE_FAILED")
    stage="CANONICAL_PREPARE"
    stage_file_valid=False
    try:
        stage_value=(log_path.parent/"canonical-stage.txt").read_text(encoding="ascii").strip()
        if stage_value in STAGES:stage=stage_value;stage_file_valid=True
    except (OSError,UnicodeError):pass
    after=[]
    for line in lines:
        if line.startswith(MARKER) and line[len(MARKER):] in STAGES:
            if not stage_file_valid:stage=line[len(MARKER):]
            after=[]
        else:after.append(line)
    if stage=="SOURCE_VAULT":
        for line in reversed(after):
            match=re.search(r"source_vault_unwrap_http_([0-9]{3})(?::|\b)",line)
            if match:
                status=match.group(1)
                category="SOURCE_VAULT_UNWRAP_"+("5XX" if status.startswith("5") else status)
                if category in CATEGORIES:return CanonicalFailure(stage,category)
    for line in reversed(after):
        for needle,category in CODES.items():
            if needle in line:return CanonicalFailure(stage,category)
    return CanonicalFailure(stage,stage+"_FAILED")

def session_failure(terminal):
    # Existing canonical runner emits bounded private dispatcher error fields.
    # Classify only allowlisted fixed strings; no raw diagnostic leaves worker.
    for record in (terminal.get("jobs") or {}).values():
        for field in ("dispatcher_error","dispatcher_error_code"):
            value=str(record.get(field) or "")
            for needle,category in CODES.items():
                if needle in value:return CanonicalFailure("CANONICAL_SESSION",category)
    return CanonicalFailure("CANONICAL_SESSION","CANONICAL_SESSION_NOT_COMPLETED")

def failure_terminal(body,exc):
    if not is_autotuner(body):raise ValueError("canonical failure scope")
    stage=exc.stage if isinstance(exc,CanonicalFailure) else "CANONICAL_PREPARE"
    category=exc.category if isinstance(exc,CanonicalFailure) else "CANONICAL_PREPARE_FAILED"
    if stage not in (*STAGES,"CANONICAL_PREPARE") or category not in CATEGORIES:
        stage,category="CANONICAL_PREPARE","CANONICAL_PREPARE_FAILED"
    inv=body["invocation"]
    return {"schema":inv["expected_receipt_schema"],"job_sha256":inv["job_sha256"],
        "session_id":inv["portable_session"]["session_id"],"status":"failed",
        "authority":{"research_only":True,**{k:False for k in FORBIDDEN}},
        "failure":{"schema":SCHEMA,"stage":stage,"category":category},
        "private_receipt_files":[]}
