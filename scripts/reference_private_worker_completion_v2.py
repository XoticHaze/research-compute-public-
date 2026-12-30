"""Fixed bulk-only completion; incumbent direct MM branch is untouched."""
import os
import shutil
from pathlib import Path
from . import reference_private_placed_job_v2 as protocol
from . import reference_private_media_executor_v1 as media

def complete_media_job(body,work):
    root=Path(os.environ["RUNNER_TEMP"])
    try:
        terminal=media.execute_media(body,work,
            python_bin=os.environ["REFERENCE_MEDIA_PYTHON"],
            cipher_directory=root/"cc-v2-bulk-ciphertext")
        protocol.need(len(protocol.canonical(protocol.terminal_for(body,terminal)))<=262144-8,
                      "V2_RESULT_REQUIRES_CHUNKED_RETURN")
    finally:
        shutil.rmtree(work)
    envelope=protocol.seal_terminal(body,terminal)
    pending=root/"cc-v2-bulk-pending-terminal.json"
    with pending.open("xb") as f:f.write(protocol.canonical(envelope))
    with Path(os.environ["GITHUB_OUTPUT"]).open("a",encoding="utf-8") as f:
        f.write("bulk_artifact_ready=true\n")
    print("REFERENCE_V2_BULK_CIPHERTEXT_READY=1")
