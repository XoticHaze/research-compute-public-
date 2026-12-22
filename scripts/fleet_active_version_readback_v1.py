"""Classify a current Cloudflare deployment without disclosing provider metadata."""
from datetime import datetime
from hashlib import sha256
from uuid import UUID

def active_version_id(payload):
    if not isinstance(payload, dict) or payload.get("success") is not True:
        raise ValueError("PROVIDER_REJECTED")
    result = payload.get("result")
    deployments = result.get("deployments") if isinstance(result, dict) else None
    if not isinstance(deployments, list) or not deployments or len(deployments)>100:
        raise ValueError("DEPLOYMENT_LIST_INVALID")
    try:
        dated=[(datetime.fromisoformat(d["created_on"].replace("Z","+00:00")),d) for d in deployments]
        if any(t.tzinfo is None for t,_ in dated): raise ValueError()
        latest=max(t for t,_ in dated)
        matches=[d for t,d in dated if t==latest]
    except (KeyError,TypeError,AttributeError,ValueError):
        raise ValueError("DEPLOYMENT_ORDER_INVALID") from None
    if len(matches)!=1: raise ValueError("DEPLOYMENT_ORDER_AMBIGUOUS")
    d=matches[0]
    v=d.get("versions")
    if d.get("strategy")!="percentage" or not isinstance(v,list) or len(v)!=1:
        raise ValueError("SINGLE_ACTIVE_VERSION_NOT_PROVEN")
    if not isinstance(v[0],dict) or v[0].get("percentage")!=100:
        raise ValueError("SINGLE_ACTIVE_VERSION_NOT_PROVEN")
    try: version=str(UUID(v[0]["version_id"]))
    except (ValueError,TypeError,AttributeError,KeyError):
        raise ValueError("VERSION_ID_INVALID") from None
    return version

def active_version_fingerprint(payload):
    return sha256(active_version_id(payload).encode("ascii")).hexdigest()


def exact_module_matches(payload, content_type, local_bytes):
    from email import policy
    from email.parser import BytesParser
    if not isinstance(content_type,str) or "\r" in content_type or "\n" in content_type:
        return False
    if content_type.lower().startswith("multipart/"):
        msg=BytesParser(policy=policy.default).parsebytes(
            ("Content-Type: "+content_type+"\r\nMIME-Version: 1.0\r\n\r\n").encode("ascii")+payload)
        modules=[p.get_payload(decode=True) for p in msg.iter_parts()
                 if p.get_filename()=="index.js" or p.get_param("name",header="content-disposition")=="index.js"]
        return len(modules)==1 and modules[0]==local_bytes
    if content_type.split(";",1)[0].strip().lower() in {"application/javascript","text/javascript","application/ecmascript"}:
        return payload==local_bytes
    return False
