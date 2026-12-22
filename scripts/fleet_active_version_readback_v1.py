"""Classify a current Cloudflare deployment without disclosing provider metadata."""
from datetime import datetime
from hashlib import sha256
from uuid import UUID

def active_version_fingerprint(payload):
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
    return sha256(version.encode("ascii")).hexdigest()
