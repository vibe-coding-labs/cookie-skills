Red [
    Title:  "read-cookies SDK for Red (call curl via call/waitin)"
    Author: "read-cookies"
]
; Daemon: node src/cli.ts serve — docs: read-cookies/docs/api.md
read-cookies-token: func [/local f s] [
    either f: attempt [open read to-file any [system/env/READ_COOKIES_TOKEN_FILE join system/env/HOME "/.read-cookies/token"]] [
        s: trim copy read f close f s
    ][copy ""]
]

; Proxy an HTTP request with matching browser cookies injected server-side.
read-cookies-request: func [spec-json /local out] [
    out: copy ""
    call/waitin rejoin [{curl -s -X POST http://127.0.0.1:7666/v1/request -H "content-type: application/json" -H "authorization: Bearer " read-cookies-token " --data-binary '" spec-json "'"}] out
    out
]

; Cookie counts only (never names/values).
read-cookies-count: func [/local out] [
    out: copy ""
    call/waitin rejoin [{curl -s -X POST http://127.0.0.1:7666/v1/cookies/count -H "content-type: application/json" -H "authorization: Bearer " read-cookies-token " --data-binary {\"browser\":\"chrome\"}"}] out
    out
]
