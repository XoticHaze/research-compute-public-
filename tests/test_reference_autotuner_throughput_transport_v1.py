# Pure offline transport tests: no mutation or workload execution.
import base64, hashlib, json, unittest
from unittest.mock import patch
from scripts import reference_placed_job_worker_v2 as worker
class AutoTunerThroughputTransport(unittest.TestCase):
    def test_request_blob_fallback_and_identity(self):
        path="proof/live/123456789/request.json"
        raw=json.dumps({"ciphertext_b64":"A"*1400000}).encode()
        git=hashlib.sha1(b"blob "+str(len(raw)).encode()+b"\0"+raw).hexdigest()
        meta={"path":path,"type":"file","sha":git,"size":len(raw),"encoding":"none","content":""}
        b={"sha":git,"size":len(raw),"encoding":"base64","content":base64.b64encode(raw).decode()}
        with patch.object(worker.transport,"_api",side_effect=lambda url:b if "/git/blobs/" in url else meta):
            self.assertEqual(worker.get_exact_request(path),json.loads(raw))
            b["size"]+=1
            with self.assertRaises(Exception):worker.get_exact_request(path)
            b["size"]-=1;b["content"]=base64.b64encode(raw[:-1]+b"x").decode()
            with self.assertRaises(Exception):worker.get_exact_request(path)
    def test_pack_bounded_identity(self):
        import zlib
        raw=b"verified exact file contents"*12000
        item=worker.exact_receipt_entry("receipts/test.json",raw,True)
        self.assertEqual(zlib.decompress(base64.b64decode(item["content_b64"])),raw)
        self.assertEqual(item["sha256"],hashlib.sha256(raw).hexdigest())
        self.assertEqual(worker.exact_receipt_entry("receipts/test.json",raw,False)["content_b64"],base64.b64encode(raw).decode())
