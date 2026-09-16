\ read-cookies SDK for Gforth (S" ... " system — curl subprocess).
\ Daemon: node src/cli.ts serve — docs: read-cookies/docs/api.md

: rc-post ( addr1 u1 addr2 u2 -- )  \ ( path spec )
    2swap {: path-addr path-len :}
    ." curl -s -X POST http://127.0.0.1:7666" path-addr path-len type
    ."  -H 'content-type: application/json'"
    ."  -H ""authorization: Bearer $(cat ~/.read-cookies/token 2>/dev/null)"""
    ."  --data-binary '" 2swap type ." '" cr system drop ;

: request ( spec -- )  \ Proxy an HTTP request with cookies injected server-side.
    s" /v1/request" rc-post ;

: count ( spec -- )  \ Cookie counts only (never names/values).
    s" /v1/cookies/count" rc-post ;

s" {\"browser\":\"chrome\"}" count
