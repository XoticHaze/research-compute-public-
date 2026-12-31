"""Fixed Media terminal completion; incumbent direct MM branch untouched."""
import os
import shutil
from pathlib import Path
from . import reference_private_placed_job_v2 as protocol
from . import reference_private_media_executor_v1 as media

def complete_media_job(body,work,*,publish_private_terminal):
    root=Path(os.environ["RUNNER_TEMP"])
    cipher_directory=root/"cc-v2-bulk-ciphertext"
    failed=False
    try:
        try:
            terminal=media.execute_media(body,work,
                python_bin=os.environ.get("REFERENCE_MEDIA_PYTHON",""),
                cipher_directory=cipher_directory)
            try:
                protocol.need(len(protocol.canonical(protocol.terminal_for(body,terminal)))<=262144-8,
                              "V2_MEDIA_TERMINAL_SIZE")
            except Exception:
                raise media.MediaFailure("MEDIA_NATIVE_TERMINAL_INVALID") from None
        except Exception as exc:
            failed=True
            terminal=media.failure_terminal(body,media.safe_failure_category(exc))
            # Bulk stage must never be uploaded for a failed workload.
            if cipher_directory.exists():shutil.rmtree(cipher_directory)
    finally:
        # A cleanup failure still fails closed before claiming the signed
        # terminal's cleanup contract. No return of raw working files/logs.
        shutil.rmtree(work)
    envelope=protocol.seal_terminal(body,terminal)
    if failed:
        # The existing direct encrypted result path, no bulk artifact. The
        # provider job succeeded at reporting a terminal, not acquiring media.
        publish_private_terminal(envelope)
        print("REFERENCE_V2_PRIVATE_RESULT_PUBLISHED=1")
        return
    pending=root/"cc-v2-bulk-pending-terminal.json"
    with pending.open("xb") as f:f.write(protocol.canonical(envelope))
    with Path(os.environ["GITHUB_OUTPUT"]).open("a",encoding="utf-8") as f:
        f.write("bulk_artifact_ready=true\n")
    print("REFERENCE_V2_BULK_CIPHERTEXT_READY=1")
