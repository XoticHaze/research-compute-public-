"""Fixed public, CPU-only R19 model recipe; no campaign media in bootstrap.
The owner can calculate the same model identity before GH has downloaded it.
Legacy existing local model identities are unchanged by this optional recipe.
"""
from __future__ import annotations
import hashlib
import json
from pathlib import Path
from importlib.metadata import version

REPO="Systran/faster-whisper-small"
REVISION="536b0662742c02347bc0e980a01041f333bce120"
VERSION="1.2.1"
MARKER="r19-model-pin.json"
FILES={
    "config.json": {"bytes":2370,"algorithm":"git-blob-sha1","digest":"e5047537059bd8f182d9ca64c470201585015187"},
    "model.bin": {"bytes":483546902,"algorithm":"sha256","digest":"3e305921506d8872816023e4c273e75d2419fb89b24da97b4fe7bce14170d671"},
    "tokenizer.json": {"bytes":2203239,"algorithm":"git-blob-sha1","digest":"7818adb6de9fa3064d3ff81226fdd675be1f6344"},
    "vocabulary.txt": {"bytes":459861,"algorithm":"git-blob-sha1","digest":"c9074644d9d1205686f16d411564729461324b75"},
}

def canonical(node):
    return json.dumps(node,sort_keys=True,separators=(",",":")).encode()

def expected_identity():
    identity={"schema":"incomeengine.r19_public_cpu_model_identity.v1","repository":REPO,"revision":REVISION,
              "files":FILES,"faster_whisper_version":VERSION,"device":"cpu","compute":"int8",
              "beam_size":3,"vad":True,"word_timestamps":True}
    return identity,hashlib.sha256(canonical(identity)).hexdigest()

def verify(model, *, require_marker=True):
    model=Path(model).absolute()
    if not model.is_dir() or model.resolve()!=model:
        raise ValueError("R19 model directory")
    identity,pin=expected_identity()
    if version("faster-whisper")!=VERSION:
        raise ValueError("R19 faster-whisper version")
    # No extra model/config/tokenizer files may affect inference.
    members={p.name for p in model.iterdir()}
    allowed=set(FILES)|({MARKER} if require_marker else set())
    if members!=allowed:
        raise ValueError("R19 model inventory")
    if require_marker and ((model/MARKER).is_symlink() or (model/MARKER).read_bytes()!=canonical(identity)):
        raise ValueError("R19 model marker")
    for name,entry in FILES.items():
        p=model/name
        if p.is_symlink() or not p.is_file() or p.resolve()!=p or p.stat().st_size!=entry["bytes"]:
            raise ValueError("R19 model member")
        h=hashlib.sha256() if entry["algorithm"]=="sha256" else hashlib.sha1()
        if entry["algorithm"]=="git-blob-sha1":
            h.update(b"blob "+str(entry["bytes"]).encode()+b"\0")
        with p.open("rb") as f:
            while block:=f.read(1024*1024):h.update(block)
        if h.hexdigest()!=entry["digest"]:
            raise ValueError("R19 model digest")
    return identity,pin

def provision(model):
    """Download only the fixed, public snapshot, not an arbitrary model URL."""
    import os
    import shutil
    import tempfile
    from huggingface_hub import snapshot_download
    model=Path(model).absolute()
    if model.exists():return verify(model)
    if model.parent.resolve()!=model.parent or not model.parent.is_dir():
        raise ValueError("R19 model parent")
    os.environ["HF_HUB_DISABLE_IMPLICIT_TOKEN"]="1"
    # A separate cache dir keeps Hugging Face metadata out of the execution model.
    with tempfile.TemporaryDirectory(dir=model.parent,prefix="r19-model-download-") as td:
        snapshot=Path(snapshot_download(repo_id=REPO,revision=REVISION,allow_patterns=list(FILES),
            cache_dir=td,token=False,max_workers=2,endpoint="https://huggingface.co"))
        model.mkdir(mode=0o700)
        try:
            for name in FILES:shutil.copyfile(snapshot/name,model/name)
            identity,pin=verify(model,require_marker=False)
            with (model/MARKER).open("xb") as f:f.write(canonical(identity))
        except BaseException:
            shutil.rmtree(model);raise
    return verify(model)

if __name__=="__main__":
    import argparse
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument("--provision",type=Path)
    args=p.parse_args()
    identity,pin=provision(args.provision) if args.provision else expected_identity()
    print(json.dumps({"identity":identity,"model_identity_sha256":pin},sort_keys=True))
