import ast,json,types
from pathlib import Path
s=(Path(__file__).resolve().parents[1]/"scripts"/"reference_private_media_cpu_executor_v1.py").read_text(encoding="utf-8")
a=ast.parse(s)
D=next(n.value.value for n in a.body if isinstance(n,ast.Assign) and any(isinstance(t,ast.Name) and t.id=="DRIVER" for t in n.targets))
d=ast.parse(D);compile(D,"<driver>","exec")
h=next(x for x in d.body if isinstance(x,ast.Try)).handlers[0]
m=ast.Module(body=h.body,type_ignores=[]);c=compile(m,"<handler>","exec")
class Status:
 def __init__(self):self.v=None
 def write_text(self,s,encoding):self.v=json.loads(s)
def test(stage,exc,code):
 p=Status()
 try:exec(c,{"stage":stage,"exc":exc,"status_path":p,"json":json})
 except SystemExit as e:assert e.code==1
 assert p.v=={"stage":stage,"code":code},p.v
class HTTPError(Exception):pass
e=HTTPError("private details");e.response=types.SimpleNamespace(status_code=403)
test("MODEL_DOWNLOAD",e,"MODEL_HTTP_403")
test("MODEL_DOWNLOAD",TimeoutError("private details"),"MODEL_TIMEOUT")
test("MODEL_DIGEST",RuntimeError("model bin pin"),"MODEL_DIGEST_MISMATCH")
test("MODEL_DIGEST",OSError("private path"),"UNCLASSIFIED_EXCEPTION")
test("NATIVE_RUN",ValueError("invalid transcript timestamps"),"ASR_TIMESTAMP_INVALID")
test("NATIVE_RUN",ValueError("private transcript"),"NATIVE_VALUE_ERROR")
test("NATIVE_PREPARE",OSError(28,"private path"),"DISK_RESERVE")
test("NATIVE_RUN",RuntimeError("private inference detail"),"NATIVE_RUNTIME_ERROR")
ns={"protocol":types.SimpleNamespace(Held=ValueError),"json":json}
selected=[n for n in a.body if (isinstance(n,ast.Assign) and any(isinstance(t,ast.Name) and t.id in {"CPU_STAGES","CPU_CODES"} for t in n.targets)) or (isinstance(n,(ast.ClassDef,ast.FunctionDef)) and n.name in {"CpuFailure","child_failure","failure_terminal"})]
exec(compile(ast.Module(body=selected,type_ignores=[]),"<outer>","exec"),ns)
class Read:
 def __init__(self,v):self.raw=json.dumps(v).encode()
 def is_symlink(self):return False
 def is_file(self):return True
 def stat(self):return types.SimpleNamespace(st_size=len(self.raw))
 def read_bytes(self):return self.raw
for rc,v,exp in [(1,{"stage":"MODEL_DOWNLOAD","code":"MODEL_HTTP_403"},("MODEL_DOWNLOAD","MODEL_HTTP_403")),(-9,{"stage":"NATIVE_RUN","code":"RUNNING"},("NATIVE_RUN","CHILD_SIGNAL")),(1,{"stage":"NATIVE_RUN","code":"private text"},("CHILD_PROCESS","CHILD_NO_STATUS"))]:
 f=ns["child_failure"](Read(v),rc);assert (f.stage,f.code)==exp
ns.update(RECEIPT="incomeengine.transcription_receipt.v1",FAILURES={"MEDIA_CPU_TRANSCRIPTION"})
body={"invocation":{"job_sha256":"x","portable_session":{"plan":{"plan_id":"id"}}}}
f=ns["child_failure"](Read({"stage":"MODEL_DOWNLOAD","code":"MODEL_HTTP_403"}),1)
assert ns["failure_terminal"](body,f)=={"schema":"incomeengine.transcription_receipt.v1","job_sha256":"x","status":"failed","plan_id":"id","failure_category":"MEDIA_CPU_TRANSCRIPTION","failure_stage":"MODEL_DOWNLOAD","failure_code":"MODEL_HTTP_403"}
print("CPU_DIAGNOSTIC_FOCUSED_TESTS_PASS 12")