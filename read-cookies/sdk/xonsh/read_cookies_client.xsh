# read-cookies SDK for xonsh (Python-mode + curl subprocess).
# Daemon: node src/cli.ts serve — docs: read-cookies/docs/api.md
import os

BASE = os.environ.get("READ_COOKIES_BASE_URL", "http://127.0.0.1:7666")
TOKEN = os.environ.get("READ_COOKIES_TOKEN") or open(
    os.environ.get("READ_COOKIES_TOKEN_FILE", os.path.expanduser("~/.read-cookies/token"))
).read().strip()


def read_cookies_request(spec_json):
    """Proxy an HTTP request with matching browser cookies injected server-side."""
    curl -s -X POST @(BASE + "/v1/request") -H "content-type: application/json" \
        -H @("authorization: Bearer " + TOKEN) --data-binary @(spec_json)


def read_cookies_count(spec_json="{}"):
    """Cookie counts only (never names/values)."""
    curl -s -X POST @(BASE + "/v1/cookies/count") -H "content-type: application/json" \
        -H @("authorization: Bearer " + TOKEN) --data-binary @(spec_json)
