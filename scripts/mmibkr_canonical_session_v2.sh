#!/usr/bin/env bash
set -euo pipefail
umask 077
# Existing canonical materializer and session executor, unchanged workload semantics.
export REQUEST_SOURCE_REF=$(cat "$RUNNER_TEMP/source-commit.txt")

# Materialize exact private source from reusable Fleet vault
set -euo pipefail
umask 077
test "${#REQUEST_SOURCE_REF}" = 40
mkdir -p "$RUNNER_TEMP/mmibkr-source"
printf '%s\n' 'SOURCE_VAULT' > "$RUNNER_TEMP/canonical-stage.txt"
printf '%s\n' 'CC809_V2_CANONICAL_STAGE=SOURCE_VAULT'
python scripts/mmibkr_source_vault_consumer_v1.py \
  --authority-base "$FLEET_AUTHORITY_BASE" \
  --run-id "$GITHUB_RUN_ID" \
  --source-sha "$REQUEST_SOURCE_REF" \
  --public-repo XoticHaze/mm-ibkr-runtime \
  --public-branch mmibkr-source-vault \
  --destination "$RUNNER_TEMP/mmibkr-source/extracted" \
  --archive-output "$RUNNER_TEMP/mmibkr-source/mm-ibkr-source.tar.gz" \
  --output "$RUNNER_TEMP/mmibkr-source/materialization-host.json"
printf '%s\n' 'SOURCE_RECEIPT' > "$RUNNER_TEMP/canonical-stage.txt"
printf '%s\n' 'CC809_V2_CANONICAL_STAGE=SOURCE_RECEIPT'
python scripts/mmibkr_attested_source_to_canonical_receipt_v1.py \
  --input "$RUNNER_TEMP/mmibkr-source/materialization-host.json" \
  --output "$RUNNER_TEMP/mmibkr-source/canonical-source-receipt.json"
printf '%s\n' 'SOURCE_ROOT' > "$RUNNER_TEMP/canonical-stage.txt"
printf '%s\n' 'CC809_V2_CANONICAL_STAGE=SOURCE_ROOT'
python - <<'PY'
import json,os
from pathlib import Path
receipt=json.loads(
    Path(os.environ['RUNNER_TEMP'],'mmibkr-source','canonical-source-receipt.json').read_text(encoding='utf-8')
)
root=str(receipt.get('source_root') or '').strip()
if not root or not Path(root).is_dir():
    raise SystemExit('canonical source receipt source_root missing')
Path(os.environ['RUNNER_TEMP'],'source-root.txt').write_text(root)
print('MMIBKR_CANONICAL_SOURCE_ROOT_BOUND=1')
PY
export MMIBKR_CANONICAL_SOURCE_ROOT=$(cat "$RUNNER_TEMP/source-root.txt")

# Reuse the exact existing corpus refiller only INSIDE the independently
# signed V2 parent. The legacy nested producer is intentionally disabled:
# no caller-supplied run ID, recipient publication or additional job.
# Source bytes remain in the same private run temp; owning dataset validation
# is unchanged (source commit, supplement archive, final digest/bytes/rows).
unset GITHUB_TOKEN GH_TOKEN ACTIONS_ID_TOKEN_REQUEST_URL ACTIONS_ID_TOKEN_REQUEST_TOKEN
mkdir -p "$RUNNER_TEMP/input-root" "$RUNNER_TEMP/mnq-corpus-work"
printf '%s\n' 'CORPUS' > "$RUNNER_TEMP/canonical-stage.txt"
printf '%s\n' 'CC809_V2_CANONICAL_STAGE=CORPUS'
python - <<'PYCODE'
import os
from pathlib import Path
from scripts.mnq_exact_corpus_producer_v1 import ensure_exact_corpus, validate_exact_corpus
root=Path(os.environ["RUNNER_TEMP"])
target=root/"input-root"/"mnq-strategy-backtest-12min.csv"
work=root/"mnq-corpus-work"
if ensure_exact_corpus(target,work)!=target:
    raise SystemExit("canonical corpus output path mismatch")
validate_exact_corpus(target)
PYCODE

mkdir -p "$RUNNER_TEMP/receipts"
# Do not expose the public exchange token or OIDC credential to workload subprocesses.
unset GITHUB_TOKEN GH_TOKEN ACTIONS_ID_TOKEN_REQUEST_URL ACTIONS_ID_TOKEN_REQUEST_TOKEN
# Original runner owns workload dispatch and execution.
printf '%s\n' 'CANONICAL_SESSION' > "$RUNNER_TEMP/canonical-stage.txt"
printf '%s\n' 'CC809_V2_CANONICAL_STAGE=CANONICAL_SESSION'
python scripts/mmibkr_canonical_session_runner_v1.py \
  --session "$RUNNER_TEMP/canonical-session.json" \
  --source-root "$MMIBKR_CANONICAL_SOURCE_ROOT" \
  --source-receipt "$RUNNER_TEMP/mmibkr-source/canonical-source-receipt.json" \
  --receipt-dir "$RUNNER_TEMP/receipts" \
  --input-root "$RUNNER_TEMP/input-root" > "$RUNNER_TEMP/session-terminal.json"
