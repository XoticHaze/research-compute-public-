import unittest
from hashlib import sha256
from scripts.fleet_active_version_readback_v1 import active_version_fingerprint,active_version_id,exact_module_matches
V="11111111-1111-4111-8111-111111111111"
W="22222222-2222-4222-8222-222222222222"
def row(t,versions=None):
    return {"created_on":t,"strategy":"percentage","versions":versions or [{"version_id":V,"percentage":100}],"author_email":"ignored@example.invalid"}
def payload(*rows):
    return {"success":True,"result":{"deployments":list(rows)}}
class TestReadback(unittest.TestCase):
    def test_single(self):
        self.assertEqual(active_version_fingerprint(payload(row("2026-11-15T11:43:03Z"))),sha256(V.encode()).hexdigest())
    def test_unsorted(self):
        older=row("2026-11-15T10:00:00Z",[{"version_id":W,"percentage":100}])
        self.assertEqual(active_version_fingerprint(payload(older,row("2026-11-15T11:43:03Z"))),sha256(V.encode()).hexdigest())
    def test_split(self):
        with self.assertRaisesRegex(ValueError,"SINGLE_ACTIVE"):
            active_version_fingerprint(payload(row("2026-11-15T11:43:03Z",[{"version_id":V,"percentage":75},{"version_id":W,"percentage":25}])))
    def test_tie(self):
        with self.assertRaisesRegex(ValueError,"AMBIGUOUS"):
            active_version_fingerprint(payload(row("2026-11-15T11:43:03Z"),row("2026-11-15T11:43:03Z")))
    def test_missing(self):
        for x in ({},payload(),{"success":False},payload(row("not-date"))):
            with self.assertRaises(ValueError): active_version_fingerprint(x)
    def test_invalid_uuid(self):
        with self.assertRaisesRegex(ValueError,"VERSION_ID_INVALID"):
            active_version_fingerprint(payload(row("2026-11-15T11:43:03Z",[{"version_id":"invalid","percentage":100}])))
    def test_exact_version(self):
        self.assertEqual(active_version_id(payload(row("2026-11-15T11:43:03Z"))),V)
    def test_exact_raw_module(self):
        self.assertTrue(exact_module_matches(b"x","application/javascript",b"x"))
        self.assertFalse(exact_module_matches(b"x","application/javascript",b"y"))
        self.assertFalse(exact_module_matches(b"x","application/json",b"x"))
    def test_multipart_exact_module(self):
        raw=b'--b\r\nContent-Disposition: form-data; name="index.js"; filename="index.js"\r\nContent-Type: application/javascript\r\n\r\nx\r\n--b--\r\n'
        self.assertTrue(exact_module_matches(raw,"multipart/form-data; boundary=b",b"x"))
        self.assertFalse(exact_module_matches(raw,"multipart/form-data; boundary=b",b"y"))
