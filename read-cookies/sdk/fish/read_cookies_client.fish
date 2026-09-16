# read-cookies SDK for fish shell (curl).
# Daemon: node src/cli.ts serve — docs: read-cookies/docs/api.md
function read_cookies_token
    set -q READ_COOKIES_TOKEN; and echo $READ_COOKIES_TOKEN; and return
    set -l file (set -q READ_COOKIES_TOKEN_FILE; and echo $READ_COOKIES_TOKEN_FILE; or echo "$HOME/.read-cookies/token")
    read -l t < $file; echo $t
end

function read_cookies_request
    # Proxy an HTTP request with matching browser cookies injected server-side.
    curl -s -X POST (set -q READ_COOKIES_BASE_URL; and echo $READ_COOKIES_BASE_URL; or echo "http://127.0.0.1:7666")/v1/request \
        -H "content-type: application/json" -H "authorization: Bearer "(read_cookies_token) --data-binary $argv[1]
end

function read_cookies_count
    # Cookie counts only (never names/values).
    curl -s -X POST (set -q READ_COOKIES_BASE_URL; and echo $READ_COOKIES_BASE_URL; or echo "http://127.0.0.1:7666")/v1/cookies/count \
        -H "content-type: application/json" -H "authorization: Bearer "(read_cookies_token) --data-binary $argv[1]
end
