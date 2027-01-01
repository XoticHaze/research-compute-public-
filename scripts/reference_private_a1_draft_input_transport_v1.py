"""Fixed temporary GitHub draft-asset input for existing A1 Media CPU.
Source review only; no live route or authorization implied. Never public Git
objects, published release, owner auth forwarded, or unencrypted media.
"""
from __future__ import annotations
import contextlib,hashlib,json,os,re,stat,urllib.parse,urllib.request,zipfile
from pathlib import Path
from . import reference_private_placed_job_v2 as protocol
from . import reference_private_a1_input_review as a1
from . import live_reference_harness_v1 as github

REPO="XoticHaze/research-compute-public-"
SCHEMA="commandcenter.private_a1_draft_input.v1"
GROUP=256
MAX_ZIP=GROUP*(a1.MAX_WIRE+1024)
HEX=re.compile(r"[a-f0-9]{64}")
HEAD=re.compile(r"[a-f0-9]{40}")
MEMBER=re.compile(r"000[01]-[0-9]{8}\.json")

def need(ok,code):protocol.need(bool(ok),code)
def sha(path):
    with path.open("rb") as f:return hashlib.file_digest(f,"sha256").hexdigest()

def tag_for(body):return "cc-v2-input-"+body["binding"]["run_id"]
def name_for(index):return f"input-{index:04d}.zip"

def expected_members(body):
    m=body["invocation"]["portable_session"]["private_bulk_input"]
    need(type(m) is list and len(m)==2 and [x.get("slot") for x in m]==[0,1],"DRAFT_INPUT_SLOTS")
    names=[]
    for x in m:
        expected=a1.base(body,x["slot"],x["bytes"],x["sha256"])
        need(set(x)==set(expected)|{"ciphertext_sequence_sha256"}
             and all(x[k]==v for k,v in expected.items())
             and HEX.fullmatch(x["ciphertext_sequence_sha256"]),"DRAFT_INPUT_MANIFEST")
        names.extend(a1.name(x["slot"],i) for i in range(x["count"]))
    return names

def validate_transport(body,expected_head):
    t=body["invocation"]["portable_session"]["private_bulk_transport"]
    names=expected_members(body)
    need(type(t) is dict and set(t)=={"schema","release_id","tag","target_commitish","assets"}
         and t["schema"]==SCHEMA and type(t["release_id"]) is int and t["release_id"]>0
         and t["tag"]==tag_for(body) and HEAD.fullmatch(expected_head)
         and t["target_commitish"]==expected_head and type(t["assets"]) is list
         and len(t["assets"])==(len(names)+GROUP-1)//GROUP,"DRAFT_INPUT_TRANSPORT")
    seen=set()
    for i,a in enumerate(t["assets"]):
        need(type(a) is dict and set(a)=={"id","name","bytes","sha256"} and type(a["id"]) is int
             and a["id"]>0 and a["id"] not in seen and a["name"]==name_for(i)
             and type(a["bytes"]) is int and 0<a["bytes"]<=MAX_ZIP and HEX.fullmatch(a["sha256"]),
             "DRAFT_INPUT_ASSET_IDENTITY")
        seen.add(a["id"])
    return t,names

def verify_release(row,transport):
    need(isinstance(row,dict) and row.get("id")==transport["release_id"]
         and row.get("draft") is True and row.get("published_at") is None
         and row.get("tag_name")==transport["tag"]
         and row.get("target_commitish")==transport["target_commitish"]
         and isinstance(row.get("assets"),list) and len(row["assets"])==len(transport["assets"]),
         "DRAFT_INPUT_RELEASE_NOT_PRIVATE")
    indexed={x["id"]:x for x in row["assets"]}
    for a in transport["assets"]:
        x=indexed.get(a["id"],{})
        need(x.get("name")==a["name"] and x.get("state")=="uploaded" and x.get("size")==a["bytes"]
             and x.get("digest") in (None,"sha256:"+a["sha256"]),"DRAFT_INPUT_RELEASE_ASSET_CHANGED")
    return True

class NoCredentialRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self,req,fp,code,msg,headers,newurl):
        u=urllib.parse.urlsplit(newurl)
        need(u.scheme=="https" and not u.username and not u.password and
             (u.hostname=="api.github.com" or (u.hostname or "").endswith(".githubusercontent.com")),
             "DRAFT_INPUT_DOWNLOAD_REDIRECT")
        nxt=super().redirect_request(req,fp,code,msg,headers,newurl)
        if nxt is not None and u.hostname!="api.github.com":
            nxt.remove_header("Authorization")
        return nxt

def download_exact_asset(a,destination):
    req=urllib.request.Request(f"https://api.github.com/repos/{REPO}/releases/assets/{a['id']}",
        headers={"Authorization":"Bearer "+os.environ["GITHUB_TOKEN"],"Accept":"application/octet-stream",
                 "X-GitHub-Api-Version":"2022-11-28","User-Agent":"cc-v2-private-input"})
    h=hashlib.sha256();size=0
    with urllib.request.build_opener(NoCredentialRedirect()).open(req,timeout=90) as src,destination.open("xb") as dst:
        for chunk in iter(lambda:src.read(1024*1024),b""):
            size+=len(chunk);need(size<=a["bytes"],"DRAFT_INPUT_ASSET_SIZE")
            h.update(chunk);dst.write(chunk)
    need(size==a["bytes"] and h.hexdigest()==a["sha256"],"DRAFT_INPUT_ASSET_DIGEST")

@contextlib.contextmanager
def open_reader(body,work,*,expected_head,metadata_get=github._api,download=download_exact_asset):
    """Only after actual signed body + broker offer verification. Worker
    uses its own same-repo job-scoped token; no owner credentials or URL.
    """
    transport,names=validate_transport(body,expected_head)
    row=metadata_get(f"/repos/{REPO}/releases/{transport['release_id']}")
    verify_release(row,transport)
    root=work/"draft-input-ciphertext";root.mkdir(mode=0o700)
    with contextlib.ExitStack() as stack:
        index={}
        for i,a in enumerate(transport["assets"]):
            p=root/a["name"];download(a,p)
            need(p.is_file() and not p.is_symlink() and p.stat().st_size==a["bytes"] and sha(p)==a["sha256"],
                 "DRAFT_INPUT_DOWNLOADED_ASSET")
            z=stack.enter_context(zipfile.ZipFile(p))
            members=z.infolist();expected=names[i*GROUP:(i+1)*GROUP]
            need(len(members)==len(expected) and {m.filename for m in members}==set(expected),
                 "DRAFT_INPUT_ZIP_MEMBERS")
            for m in members:
                need(MEMBER.fullmatch(m.filename) and m.filename not in index and m.compress_type==zipfile.ZIP_STORED
                     and not m.flag_bits&1 and not m.is_dir() and stat.S_IFMT(m.external_attr>>16) in (0,stat.S_IFREG)
                     and 0<m.file_size<=a1.MAX_WIRE,"DRAFT_INPUT_ZIP_MEMBER")
                index[m.filename]=(z,m)
        need(set(index)==set(names),"DRAFT_INPUT_ALL_CHUNKS")
        def get(member):
            need(member in index,"DRAFT_INPUT_MEMBER_NOT_IN_SIGNED_MANIFEST")
            z,m=index[member]
            return z.read(m)
        yield get
