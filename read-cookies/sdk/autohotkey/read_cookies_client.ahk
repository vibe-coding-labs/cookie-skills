; read-cookies SDK for AutoHotkey v1 (WinHttp).
; Daemon: node src/cli.ts serve — docs: read-cookies/docs/api.md
ReadCookiesToken() {
    FileRead, t, %A_Home%/.read-cookies/token
    return Trim(t)
}

; Proxy an HTTP request with matching browser cookies injected server-side.
ReadCookiesRequest(spec) {
    http := ComObjCreate("WinHttp.WinHttpRequest.5.1")
    http.Open("POST", "http://127.0.0.1:7666/v1/request", false)
    http.SetRequestHeader("content-type", "application/json")
    http.SetRequestHeader("authorization", "Bearer " ReadCookiesToken())
    http.Send(spec)
    return http.ResponseText
}

; Cookie counts only (never names/values).
ReadCookiesCount(spec := "{}") {
    http := ComObjCreate("WinHttp.WinHttpRequest.5.1")
    http.Open("POST", "http://127.0.0.1:7666/v1/cookies/count", false)
    http.SetRequestHeader("content-type", "application/json")
    http.SetRequestHeader("authorization", "Bearer " ReadCookiesToken())
    http.Send(spec)
    return http.ResponseText
}
