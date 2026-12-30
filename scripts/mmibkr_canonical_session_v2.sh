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
python scripts/mmibkr_source_vault_consumer_v1.py \
  --authority-base "$FLEET_AUTHORITY_BASE" \
  --run-id "$GITHUB_RUN_ID" \
  --source-sha "$REQUEST_SOURCE_REF" \
  --public-repo XoticHaze/mm-ibkr-runtime \
  --public-branch mmibkr-source-vault \
  --destination "$RUNNER_TEMP/mmibkr-source/extracted" \
  --archive-output "$RUNNER_TEMP/mmibkr-source/mm-ibkr-source.tar.gz" \
  --output "$RUNNER_TEMP/mmibkr-source/materialization-host.json"
python scripts/mmibkr_attested_source_to_canonical_receipt_v1.py \
  --input "$RUNNER_TEMP/mmibkr-source/materialization-host.json" \
  --output "$RUNNER_TEMP/mmibkr-source/canonical-source-receipt.json"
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

# Generate one-run MNQ corpus recipient
set -euo pipefail
umask 077
python - <<'PY'
import base64,hashlib,json,os
from pathlib import Path
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric import x25519
private=x25519.X25519PrivateKey.generate()
private_raw=private.private_bytes(serialization.Encoding.Raw,serialization.PrivateFormat.Raw,serialization.NoEncryption())
public_raw=private.public_key().public_bytes(serialization.Encoding.Raw,serialization.PublicFormat.Raw)
Path(os.environ['RUNNER_TEMP'],'mnq-corpus-private.b64').write_text(base64.b64encode(private_raw).decode('ascii'))
recipient={'schema':'mnq-corpus-ephemeral-recipient-v1','run_id':os.environ['GITHUB_RUN_ID'],
  'recipient_b64':base64.b64encode(public_raw).decode('ascii'),
  'recipient_key_id':'sha256:'+hashlib.sha256(public_raw).hexdigest()}
Path(os.environ['RUNNER_TEMP'],'mnq-corpus-recipient.json').write_text(json.dumps(recipient,sort_keys=True)+'\n')
PY

# Publish run-bound corpus recipient
set -euo pipefail
recipient_path="${RECIPIENT_ROOT}/${GITHUB_RUN_ID}-mnq-corpus.json"
payload="$(base64 -w0 "$RUNNER_TEMP/mnq-corpus-recipient.json")"
body="$(python - "$payload" "$EXCHANGE_REF" <<'PY'
import json,sys
content,branch=sys.argv[1:]
print(json.dumps({'message':'rendezvous: publish one-run canonical-session corpus recipient','content':content,'branch':branch}))
PY
)"
curl -fsSL -X PUT -H "Authorization: Bearer ${GH_TOKEN}" -H 'Accept: application/vnd.github+json' \
  -H 'X-GitHub-Api-Version: 2022-11-28' \
  "https://api.github.com/repos/${GITHUB_REPOSITORY}/contents/${recipient_path}" -d "$body" >/dev/null

# Dispatch exact admitted MNQ corpus producer
set -euo pipefail
python - <<'PY'
import json, os
from urllib.request import Request, urlopen

repo = os.environ["GITHUB_REPOSITORY"]
run_id = os.environ["GITHUB_RUN_ID"]
url = (
    f"https://api.github.com/repos/{repo}/actions/workflows/"
    "mnq-exact-corpus-producer-r1.yml/dispatches"
)
body = json.dumps(
    {"ref": "main", "inputs": {"run_id": run_id}},
    separators=(",", ":"),
).encode("utf-8")
req = Request(
    url,
    data=body,
    method="POST",
    headers={
        "Authorization": "Bearer " + os.environ["GH_TOKEN"],
        "Accept": "application/vnd.github+json",
        "Content-Type": "application/json",
        "X-GitHub-Api-Version": "2022-11-28",
        "User-Agent": "mmibkr-canonical-session-corpus-dispatch/1",
    },
)
with urlopen(req, timeout=30) as response:
    if response.status != 204:
        raise SystemExit(
            f"MNQ corpus producer dispatch failed HTTP {response.status}"
        )
print("MNQ_EXACT_CORPUS_PRODUCER_DISPATCHED=1")
print("MNQ_EXACT_CORPUS_TARGET_RUN_ID=" + run_id)
PY

# Wait for run-bound corpus envelope
set -euo pipefail
response_root="${RESPONSE_ROOT}/${GITHUB_RUN_ID}"
envelope_path="${response_root}/mnq-corpus-envelope.json"
api="https://api.github.com/repos/${GITHUB_REPOSITORY}/contents/${envelope_path}?ref=${EXCHANGE_REF}"
found=0
for _ in $(seq 1 360); do
  if curl -fsSL -H "Authorization: Bearer ${GH_TOKEN}" -H 'Accept: application/vnd.github.raw+json' "$api" -o "$RUNNER_TEMP/mnq-corpus-envelope.json"; then found=1; break; fi
  sleep 5
done
test "$found" = 1 || { echo 'run-bound MNQ corpus envelope did not arrive'; exit 42; }
export MNQ_CORPUS_RESPONSE_ROOT="${response_root}"

# Reassemble authenticated corpus ciphertext
set -euo pipefail
python - <<'PY'
import base64,hashlib,json,os
from pathlib import Path
from urllib.request import Request,urlopen
env=json.loads(Path(os.environ['RUNNER_TEMP'],'mnq-corpus-envelope.json').read_text())
chunks=env.get('chunks')
if not isinstance(chunks,list) or not chunks or len(chunks)>64: raise SystemExit('invalid chunk list')
expected=f"rendezvous/responses/{os.environ['GITHUB_RUN_ID']}/"; pieces=[]; seen=set()
for node in chunks:
    if set(node)!={'path','sha256','chars'}: raise SystemExit('invalid chunk descriptor')
    path=str(node['path'])
    if not path.startswith(expected) or path in seen or '..' in path.split('/'): raise SystemExit('invalid chunk path')
    seen.add(path)
    url=f"https://api.github.com/repos/{os.environ['GITHUB_REPOSITORY']}/contents/{path}?ref={os.environ['EXCHANGE_REF']}"
    req=Request(url,headers={'Authorization':'Bearer '+os.environ['GH_TOKEN'],'Accept':'application/vnd.github.raw+json','X-GitHub-Api-Version':'2022-11-28'})
    raw=urlopen(req,timeout=30).read()
    if len(raw)!=int(node['chars']) or hashlib.sha256(raw).hexdigest()!=node['sha256']: raise SystemExit('chunk identity mismatch')
    pieces.append(raw.decode('ascii'))
ciphertext=base64.b64decode(''.join(pieces).encode('ascii'),validate=True)
if hashlib.sha256(ciphertext).hexdigest()!=env.get('ciphertext_sha256'): raise SystemExit('ciphertext digest mismatch')
Path(os.environ['RUNNER_TEMP'],'mnq-corpus-ciphertext.bin').write_bytes(ciphertext)
PY

# Materialize governed MNQ member into canonical input_root
set -euo pipefail
mkdir -p "$RUNNER_TEMP/input-root"
python scripts/mnq_corpus_ephemeral_materialize_v1.py \
  --envelope "$RUNNER_TEMP/mnq-corpus-envelope.json" \
  --ciphertext "$RUNNER_TEMP/mnq-corpus-ciphertext.bin" \
  --private-key "$RUNNER_TEMP/mnq-corpus-private.b64" \
  --run-id "$GITHUB_RUN_ID" \
  --response-root "$MNQ_CORPUS_RESPONSE_ROOT" \
  --output-root "$RUNNER_TEMP/input-root"

mkdir -p "$RUNNER_TEMP/receipts"
# Do not expose the public exchange token or OIDC credential to workload subprocesses.
unset GITHUB_TOKEN GH_TOKEN ACTIONS_ID_TOKEN_REQUEST_URL ACTIONS_ID_TOKEN_REQUEST_TOKEN
# Original runner owns workload dispatch and execution.
python scripts/mmibkr_canonical_session_runner_v1.py \
  --session "$RUNNER_TEMP/canonical-session.json" \
  --source-root "$MMIBKR_CANONICAL_SOURCE_ROOT" \
  --source-receipt "$RUNNER_TEMP/mmibkr-source/canonical-source-receipt.json" \
  --receipt-dir "$RUNNER_TEMP/receipts" \
  --input-root "$RUNNER_TEMP/input-root" > "$RUNNER_TEMP/session-terminal.json"
