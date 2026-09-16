#!/bin/ksh
# read-cookies SDK for Korn shell (curl).
# Daemon: node src/cli.ts serve — docs: read-cookies/docs/api.md
BASE=${READ_COOKIES_BASE_URL:-http://127.0.0.1:7666}
TOKEN=${READ_COOKIES_TOKEN:-$(cat ${READ_COOKIES_TOKEN_FILE:-$HOME/.read-cookies/token} 2>/dev/null)}

# Proxy an HTTP request with matching browser cookies injected server-side.
read_cookies_request() {
    curl -s -X POST "$BASE/v1/request" -H "content-type: application/json" \
        -H "authorization: Bearer $TOKEN" --data-binary "$1"
}

# Cookie counts only (never names/values).
read_cookies_count() {
    curl -s -X POST "$BASE/v1/cookies/count" -H "content-type: application/json" \
        -H "authorization: Bearer $TOKEN" --data-binary "${1:-{}}"
}

read_cookies_count '{"browser":"chrome"}'
