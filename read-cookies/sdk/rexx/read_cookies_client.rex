/* read-cookies SDK for Rexx (ADDRESS SYSTEM + curl). */
/* Daemon: node src/cli.ts serve — docs: read-cookies/docs/api.md */
token = ''
call SysFile2Token
If token = '' Then Do
    home = VALUE('HOME',, 'ENVIRONMENT')
    Do While Lines(home || '/.read-cookies/token') > 0
        token = LINEIN(home || '/.read-cookies/token')
    End
    token = STRIP(token)
End

/* Proxy an HTTP request with matching browser cookies injected server-side. */
request = "curl -s -X POST http://127.0.0.1:7666/v1/request" ,
    "-H 'content-type: application/json'" ,
    "-H 'authorization: Bearer" token "'",
    "--data-binary '{""url"":""https://api.github.com/user""}'"
ADDRESS SYSTEM request

/* Cookie counts only (never names/values). */
countCmd = "curl -s -X POST http://127.0.0.1:7666/v1/cookies/count" ,
    "-H 'content-type: application/json'" ,
    "-H 'authorization: Bearer" token "'",
    "--data-binary '{""browser"":""chrome""}'"
ADDRESS SYSTEM countCmd
Exit 0
SysFile2Token:
Return
