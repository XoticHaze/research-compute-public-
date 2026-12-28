#!/usr/bin/env python3
"""Produce an artifact of public npm cache bytes + the pinned browser ZIP only.

This is a review toolchain scope, not a private-source build/deploy.
No private checkout, OIDC, secrets or browser execution beyond --version.
"""
import base64
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tarfile
import zipfile

LOCK_SHA256 = "65e7908a12d6165abbca5d78473b1d5ae8511e3a642183b303b2a2a01225dc9f"
LOCK_BLOB = "1746492b42bf379e0804cf5112f9d261464e35a9"
BROWSER_URL = "https://cdn.playwright.dev/builds/cft/151.0.7922.34/linux64/chrome-headless-shell-linux64.zip"
BROWSER_VERSION = "151.0.7922.34"
NPM_URL = re.compile(r"https://registry\.npmjs\.org/[^?#\s]+\.tgz\Z")

def digest(path, alg):
    h = hashlib.new(alg)
    with path.open("rb") as f:
        for block in iter(lambda: f.read(1024 * 1024), b""):
            h.update(block)
    return h.hexdigest()

def run(args, *, env, cwd):
    result = subprocess.run(args, env=env, cwd=cwd, text=True,
                            stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=180)
    if result.returncode:
        # Public-only bounded diagnostic; do not echo process environment or raw logs.
        error = result.stderr.lower()
        category = ("CONFIG_COLLISION" if "double-loading config" in error else
                    "INTEGRITY" if "eintegrity" in error or "integrity checksum" in error else
                    "HTTP_OR_NETWORK" if any(x in error for x in ("e403", "e404", "e429", "econn", "etimedout", "enotfound", "fetch failed", "http error", "curl:")) else
                    "PERMISSION" if "eacces" in error or "permission denied" in error else "OTHER")
        raise RuntimeError(f"PUBLIC_TOOLCHAIN_COMMAND_FAILED:{Path(args[0]).name}:{category}:exit={result.returncode}")
    return result

def main():
    manifest_path = Path(__file__).with_name("mmibkr_v4_public_render_inputs_v1.json")
    manifest = json.loads(manifest_path.read_text())
    assert manifest["schema"] == "mmibkr.v4.public_render_toolchain_inputs.v1"
    assert manifest["lock_sha256"] == LOCK_SHA256
    assert manifest["lock_blob_sha1"] == LOCK_BLOB
    assert manifest["browser"]["url"] == BROWSER_URL
    assert manifest["browser"]["version"] == BROWSER_VERSION
    dependencies = manifest["dependencies"]
    assert len(dependencies) == 112
    assert len({d["url"] for d in dependencies}) == 112
    for item in dependencies:
        assert set(item) == {"url", "integrity"}
        assert NPM_URL.fullmatch(item["url"])
        assert item["integrity"].startswith("sha512-")
        assert len(base64.b64decode(item["integrity"][7:], validate=True)) == 64

    base = Path(sys.argv[1]).resolve()
    base.mkdir(mode=0o700)
    home = base / "empty-home"
    home.mkdir(mode=0o700)
    cache = base / "npm-cache"
    cache.mkdir(mode=0o700)
    artifact = base / "artifact"
    artifact.mkdir(mode=0o700)
    # Deliberately no inherited token, npmrc, proxy credential or private path.
    # npm rejects two config sources pointing to the same file, including /dev/null.
    user_config = home / "user.npmrc"
    global_config = home / "global.npmrc"
    user_config.touch(mode=0o600)
    global_config.touch(mode=0o600)
    env = {"PATH": os.environ["PATH"], "HOME": str(home), "CI": "true",
           "NPM_CONFIG_USERCONFIG": str(user_config), "NPM_CONFIG_GLOBALCONFIG": str(global_config)}
    npm = shutil.which("npm")
    curl = shutil.which("curl")
    assert npm and curl
    # Confirm the isolated config and cache directory are accepted before network.
    run([npm, "cache", "ls", "--cache", str(cache)], env=env, cwd=home)
    print("PUBLIC_TOOLCHAIN_ISOLATED_NPM_CONFIG_ACCEPTED", flush=True)
    for item in dependencies:
        run([npm, "cache", "add", item["url"], "--cache", str(cache),
             "--registry=https://registry.npmjs.org", "--ignore-scripts",
             "--no-audit", "--no-fund"], env=env, cwd=home)
        raw = base64.b64decode(item["integrity"][7:], validate=True).hex()
        cached = cache / "_cacache" / "content-v2" / "sha512" / raw[:2] / raw[2:4] / raw[4:]
        assert cached.is_file() and not cached.is_symlink()
        assert digest(cached, "sha512") == raw, "NPM_TARBALL_INTEGRITY_MISMATCH"
    print("PUBLIC_TOOLCHAIN_ALL_NPM_TARBALLS_VERIFIED", flush=True)
    run([npm, "cache", "verify", "--cache", str(cache)], env=env, cwd=home)
    # Confirm npm's verification retained all requested immutable contents.
    for item in dependencies:
        raw = base64.b64decode(item["integrity"][7:], validate=True).hex()
        cached = cache / "_cacache" / "content-v2" / "sha512" / raw[:2] / raw[2:4] / raw[4:]
        assert cached.is_file() and digest(cached, "sha512") == raw
    cache_root = cache / "_cacache"
    for member in cache_root.rglob("*"):
        assert not member.is_symlink()
        assert member.is_file() or member.is_dir()
    cache_archive = artifact / "npm-public-cache.tar.gz"
    with tarfile.open(cache_archive, "w:gz", format=tarfile.PAX_FORMAT) as tar:
        def sanitize(info):
            info.uid = info.gid = 0
            info.uname = info.gname = ""
            info.mtime = 0
            info.pax_headers = {}
            return info
        tar.add(cache_root, arcname="_cacache", filter=sanitize)

    assert cache_archive.stat().st_size <= 500 * 1024 * 1024
    browser_zip = artifact / "chrome-headless-shell-linux64.zip"
    run([curl, "--fail", "--location", "--proto", "=https", "--proto-redir",
         "=https", "--max-time", "180", "--output", str(browser_zip), BROWSER_URL],
        env=env, cwd=home)
    assert browser_zip.stat().st_size <= 500 * 1024 * 1024
    # Inspect structure and ZIP CRC without extracting outside temp.
    with zipfile.ZipFile(browser_zip) as archive:
        files = archive.infolist()
        assert len(files) < 1000
        assert sum(f.file_size for f in files) <= 1024 * 1024 * 1024
        assert all(not Path(f.filename).is_absolute()
                   and ".." not in Path(f.filename).parts
                   and f.filename.startswith("chrome-headless-shell-linux64/")
                   for f in files)
        assert archive.testzip() is None
        executable = "chrome-headless-shell-linux64/chrome-headless-shell"
        assert executable in archive.namelist()
        # Extract into isolated temp; ZIP extraction does not preserve modes.
        unpack = base / "browser-verify"
        archive.extractall(unpack)
    binary = unpack / executable
    binary.chmod(0o700)
    # This is a public browser binary, version check only; no source/browser data.
    version = run([str(binary), "--version"], env=env, cwd=home).stdout.strip()
    assert BROWSER_VERSION in version

    print("PUBLIC_TOOLCHAIN_BROWSER_VERSION_VERIFIED", flush=True)
    receipt = {
        "schema": "mmibkr.v4.public_render_toolchain_receipt.v1",
        "lock_sha256": LOCK_SHA256, "lock_blob_sha1": LOCK_BLOB,
        "public_npm_tarballs_integrity_verified": len(dependencies),
        "npm_version": run([npm, "--version"], env=env, cwd=home).stdout.strip(),
        "browser_version": version, "browser_url": BROWSER_URL,
        "browser_sha256": digest(browser_zip, "sha256"),
        "browser_bytes": browser_zip.stat().st_size,
        "npm_cache_sha256": digest(cache_archive, "sha256"),
        "npm_cache_bytes": cache_archive.stat().st_size,
        "manifest_sha256": digest(manifest_path, "sha256"),
        "private_source_materialized": False, "provider_mutation": False,
        "browser_render_attempted": False,
    }
    (artifact / "receipt.json").write_text(json.dumps(receipt, indent=2, sort_keys=True) + "\n")
    print("PUBLIC_RENDER_TOOLCHAIN_READY")

if __name__ == "__main__":
    main()
