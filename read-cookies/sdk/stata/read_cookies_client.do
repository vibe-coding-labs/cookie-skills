* read-cookies SDK for Stata (shell curl — Stata's copy cannot POST).
* Daemon: node src/cli.ts serve — docs: read-cookies/docs/api.md
program define read_cookies_request
    * Proxy an HTTP request with matching browser cookies injected server-side.
    shell curl -s -X POST "http://127.0.0.1:7666/v1/request" -H "content-type: application/json" -H "authorization: Bearer $(cat ~/.read-cookies/token 2>/dev/null)" --data-binary '`"'"`0'"'"'"'
end

program define read_cookies_count
    * Cookie counts only (never names/values).
    shell curl -s -X POST "http://127.0.0.1:7666/v1/cookies/count" -H "content-type: application/json" -H "authorization: Bearer $(cat ~/.read-cookies/token 2>/dev/null)" --data-binary '{"browser":"chrome"}'
end

read_cookies_count
