import json,tempfile,unittest
from pathlib import Path
from scripts.reference_private_canonical_failure_v1 import (
    CanonicalFailure,classify_private_log,failure_terminal,is_autotuner,session_failure
)
def body():
    return {"invocation":{"portable_session":{"session_id":"test-session","jobs":[{"request":{"capability_id":"AUTOTUNER_CAMPAIGN","arguments":{"private_example":"NOT_RETURNED"}}}]},"expected_receipt_schema":"mmibkr.canonical_session_receipt.v1","job_sha256":"a"*64}}

class CanonicalFailureTests(unittest.TestCase):
    def test_earliest_private_stage_and_http_status_without_details(self):
        with tempfile.TemporaryDirectory() as d:
            root=Path(d);log=root/"execution.log"
            (root/"canonical-stage.txt").write_text("SOURCE_VAULT\n")
            log.write_text("CC809_V2_CANONICAL_STAGE=SOURCE_VAULT\nsource_vault_unwrap_http_403: sensitive_example\n")
            exc=classify_private_log(log)
            self.assertEqual((exc.stage,exc.category),("SOURCE_VAULT","SOURCE_VAULT_UNWRAP_403"))
            terminal=failure_terminal(body(),exc)
            out=json.dumps(terminal)
            self.assertNotIn("sensitive_example",out);self.assertNotIn("NOT_RETURNED",out)
            self.assertEqual("failed",terminal["status"])
            self.assertEqual([],terminal["private_receipt_files"])
    def test_stage_file_survives_log_tail_truncation(self):
        with tempfile.TemporaryDirectory() as d:
            root=Path(d);(root/"canonical-stage.txt").write_text("CORPUS\n")
            log=root/"execution.log";log.write_text("CC809_V2_CANONICAL_STAGE=CORPUS\n"+"x"*70000)
            exc=classify_private_log(log)
            self.assertEqual((exc.stage,exc.category),("CORPUS","CORPUS_FAILED"))
    def test_existing_session_error_exact_class_only(self):
        exc=session_failure({"jobs":{"a":{"dispatcher_error":"governed ordinary development derivative identity mismatch /private/source"}}})
        self.assertEqual(exc.category,"AUTOTUNER_DEVELOPMENT_DERIVATIVE_IDENTITY")
        self.assertNotIn("/private/source",json.dumps(failure_terminal(body(),exc)))
    def test_other_canonical_jobs_unchanged(self):
        b=body();b["invocation"]["portable_session"]["jobs"][0]["request"]["capability_id"]="REGISTRY_BACKTEST"
        self.assertFalse(is_autotuner(b))
        with self.assertRaises(ValueError):failure_terminal(b,CanonicalFailure("CORPUS","CORPUS_FAILED"))
