! read-cookies SDK for Factor (http.client vocab + system curl fallback below).
! Daemon: node src/cli.ts serve — docs: read-cookies/docs/api.md
USING: accessors http.client io json namespaces sequences ;
IN: read-cookies.client

: token ( -- str )
    "READ_COOKIES_TOKEN" os-env
    [ home ".read-cookies/token" append-path utf8 file-contents ] [ || ] if-empty ;

: rc-post ( path json -- str )
    [ "http://127.0.0.1:7666" prepend ] dip
    '{ { "content-type" "application/json" } { "authorization" "Bearer " token } } http-post nip ;

: request ( json -- str )  ! Proxy an HTTP request with cookies injected server-side.
    "/v1/request" swap rc-post ;

: count ( json -- str )   ! Cookie counts only (never names/values).
    "/v1/cookies/count" swap rc-post ;
