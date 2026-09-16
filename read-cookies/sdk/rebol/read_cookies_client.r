REBOL [
    Title: "read-cookies SDK for REBOL (native http scheme)"
    File: %read_cookies_client.r
]
; Daemon: node src/cli.ts serve — docs: read-cookies/docs/api.md
read-cookies-token: func [/local f s] [
    either f: attempt [open read join system/options/home %".read-cookies/token"] [
        s: trim copy read f close f s
    ][copy ""]
]

; Proxy an HTTP request with matching browser cookies injected server-side.
read-cookies-request: func [spec-json] [
    read/custom http://127.0.0.1:7666/v1/request compose [
        POST (spec-json)
        header [Authorization: (join "Bearer " read-cookies-token) Content-Type: "application/json"]
    ]
]

; Cookie counts only (never names/values).
read-cookies-count: func [/local token] [
    token: read-cookies-token
    read/custom http://127.0.0.1:7666/v1/cookies/count compose [
        POST ({"browser":"chrome"})
        header [Authorization: (join "Bearer " token) Content-Type: "application/json"]
    ]
]
