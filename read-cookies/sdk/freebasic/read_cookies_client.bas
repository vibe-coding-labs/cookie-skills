' read-cookies SDK for FreeBASIC (Shell + system curl).
' Daemon: node src/cli.ts serve — docs: read-cookies/docs/api.md
' Build & run: fbc read_cookies_client.bas && ./read_cookies_client
Sub CurlPost(ByRef path As String, ByRef jsonBody As String)
    Dim cmd As String
    cmd = "curl -s -X POST ""http://127.0.0.1:7666" & path & """ & _
          " -H ""content-type: application/json""" & _
          " -H ""authorization: Bearer $(cat ~/.read-cookies/token 2>/dev/null)""" & _
          " --data-binary '" & jsonBody & "'"
    Shell cmd
End Sub

' Proxy an HTTP request with matching browser cookies injected server-side.
CurlPost "/v1/request", "{""url"":""https://api.github.com/user""}"
' Cookie counts only (never names/values).
CurlPost "/v1/cookies/count", "{""browser"":""chrome""}"
