#!/bin/zsh
# read-cookies SDK for zsh (curl).
# Daemon: node src/cli.ts serve — docs: read-cookies/docs/api.md
BASE=${READ_COOKIES_BASE_URL:-http://127.0.0.1:7666}
TOKEN=${READ_COOKIES_TOKEN:-$(<${READ_COOKIES_TOKEN_FILE:-$HOME/.read-cookies/token})}

# Proxy an HTTP request with matching browser cookies injected server-side.
read-cookies-request() {
  curl -s -X POST "$BASE/v1/request" -H "content-type: application/json" \
    -H "authorization: Bearer $TOKEN" --data-binary "$1"
}

# Cookie counts only (never names/values).
read-cookies-count() {
  curl -s -X POST "$BASE/v1/cookies/count" -H "content-type: application/json" \
    -H "authorization: Bearer $TOKEN" --data-binary "${1:-{\}}"
}

read-cookies-count '{"browser":"chrome"}'
