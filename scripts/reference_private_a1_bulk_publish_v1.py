"""Future post-upload result publication; exact existing put_once route.
Only runs after the same workflow's fixed ciphertext artifact upload succeeds.
No dispatch, decryption or provider mutation beyond existing result publication.
"""
import base64
import hashlib
import json
import os
from pathlib import Path
from . import reference_private_placed_job_v2 as protocol
from . import reference_private_a1_artifact_v1 as artifact
from . import live_reference_harness_v1 as transport
from .reference_placed_job_worker_v2 import put_once, REPO
from .opaque_bidirectional_capsule_p256_aesgcm_v1 import FIELDS, SCHEMA

def main():
    run_id=os.environ["GITHUB_RUN_ID"]; head=os.environ["GITHUB_SHA"]
    protocol.need(os.environ["GITHUB_REPOSITORY"]==REPO
        and os.environ["GITHUB_RUN_ATTEMPT"]=="1" and os.environ["GITHUB_EVENT_NAME"]=="push"
        and protocol.valid(protocol.RUN,run_id) and protocol.valid(protocol.HEX40,head),
        "V2_BULK_RUN_CONTEXT")
    raw_id=os.environ["BULK_ARTIFACT_ID"]; expected_digest=os.environ["BULK_ARTIFACT_DIGEST"]
    protocol.need(raw_id.isdigit() and int(raw_id)>0,"V2_BULK_UPLOAD_ID")
    if not expected_digest.startswith("sha256:"):
        expected_digest="sha256:"+expected_digest
    protocol.need(protocol.valid(protocol.KEY,expected_digest),"V2_BULK_UPLOAD_DIGEST")
    found=transport._api(f"/repos/{REPO}/actions/artifacts/{raw_id}")
    native=artifact.authenticated_artifact([found],body={"binding":{"run_id":run_id,
                 "run_attempt":1}},expected_head_sha=head)
    protocol.need(native["id"]==int(raw_id) and native["digest"]==expected_digest,
                  "V2_BULK_UPLOAD_IDENTITY")
    pending=Path(os.environ["RUNNER_TEMP"])/"cc-v2-bulk-pending-terminal.json"
    protocol.need(pending.is_file() and not pending.is_symlink() and
                  0<pending.stat().st_size<=400000,"V2_BULK_PENDING_RESULT")
    envelope=json.loads(pending.read_bytes(),object_pairs_hook=protocol._unique)
    protocol.need(set(envelope)==FIELDS and envelope["schema"]==SCHEMA
        and envelope["direction"]=="result" and envelope["run_id"]==run_id
        and protocol.valid(protocol.KEY,envelope["recipient_key_id"])
        and hashlib.sha256(base64.b64decode(envelope["ciphertext_b64"],validate=True)).hexdigest()
               ==envelope["ciphertext_sha256"],"V2_BULK_PENDING_RESULT_IDENTITY")
    # Create-only fixed same-ID terminal after upload readback, no retries.
    put_once(f"proof/live/{run_id}/result.json",envelope)
    pending.unlink()
    print("REFERENCE_V2_PRIVATE_RESULT_PUBLISHED=1")
if __name__=="__main__":
    try: main()
    except Exception:
        print("REFERENCE_V2_BULK_PUBLICATION_HELD=1")
        raise SystemExit(1)
