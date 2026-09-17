#!/usr/bin/env python3
"""Conformance driver: python SDK. Env: BASE, TOKEN, UPSTREAM, CASES_FILE."""
import json, os, sys, urllib.request, urllib.error

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "..", "python"))
from read_cookies_client import ReadCookiesClient  # noqa: E402

BASE = os.environ["BASE"]; TOKEN = os.environ["TOKEN"]; UP = os.environ["UPSTREAM"]
cases = json.load(open(os.environ["CASES_FILE"]))
client = ReadCookiesClient(base_url=BASE, token=TOKEN)
fails = 0

def raw_status(path, method="GET", auth=None, body=None):
    req = urllib.request.Request(BASE + path, method=method,
                                 data=body.encode() if body else None)
    if auth is not None:
        req.add_header("authorization", auth)
    try:
        with urllib.request.urlopen(req) as r:
            return r.status
    except urllib.error.HTTPError as e:
        return e.code

for c in cases["cases"]:
    spec = {k: v.replace("@up", UP) if isinstance(v, str) else v for k, v in c["spec"].items()}
    exp = c.get("expect", {})
    try:
        if c.get("kind") == "count":
            r = client.count(spec.get("browser"), spec.get("domain"))
            ok = isinstance(r.get("total"), int) if exp.get("totalIsInteger") else True
        else:
            if c.get("kind") == "scrub-off":
                spec["scrubSecrets"] = False
            r = client.request(spec)
            ok = True
            if "status" in exp: ok = ok and r["status"] == exp["status"]
            if "redirectsGte" in exp: ok = ok and len(r.get("redirectChain", [])) >= exp["redirectsGte"]
            if "redirects" in exp: ok = ok and len(r.get("redirectChain", [])) == exp["redirects"]
            body = r.get("body") or ""
            if "bodyContains" in exp: ok = ok and exp["bodyContains"].replace("@secret", cases["secret"]) in body
            if "bodyNotContains" in exp: ok = ok and cases["secret"] not in body
            if "redactedGte" in exp: ok = ok and r.get("redactedOccurrences", 0) >= exp["redactedGte"]
            if "urlContains" in exp: ok = ok and exp["urlContains"] in r.get("url", "")
        if c["id"] == "protocol-401-no-token":
            ok = raw_status("/v1/request", "POST") == 401
        if c["id"] == "protocol-401-bad-token":
            ok = raw_status("/v1/request", "POST", "Bearer wrong") == 401
    except Exception as e:  # noqa: BLE001
        print(f"FAIL {c['id']} exception {e}"); fails += 1; continue
    if ok: print(f"PASS {c['id']}")
    else: print(f"FAIL {c['id']}"); fails += 1
sys.exit(1 if fails else 0)
