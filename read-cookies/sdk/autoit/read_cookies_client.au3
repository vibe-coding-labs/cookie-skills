; read-cookies SDK for AutoIt (ObjCreate WinHttp).
; Daemon: node src/cli.ts serve — docs: read-cookies/docs/api.md
Func RcToken()
    Local $f = FileRead(@HomeDrive & @HomePath & "\.read-cookies\token")
    Return StringStripWS($f, 3)
EndFunc

; Proxy an HTTP request with matching browser cookies injected server-side.
Func ReadCookiesRequest($spec)
    Local $http = ObjCreate("WinHttp.WinHttpRequest.5.1")
    $http.Open("POST", "http://127.0.0.1:7666/v1/request", False)
    $http.SetRequestHeader("content-type", "application/json")
    $http.SetRequestHeader("authorization", "Bearer " & RcToken())
    $http.Send($spec)
    Return $http.ResponseText
EndFunc

; Cookie counts only (never names/values).
Func ReadCookiesCount($spec = "{}")
    Local $http = ObjCreate("WinHttp.WinHttpRequest.5.1")
    $http.Open("POST", "http://127.0.0.1:7666/v1/cookies/count", False)
    $http.SetRequestHeader("content-type", "application/json")
    $http.SetRequestHeader("authorization", "Bearer " & RcToken())
    $http.Send($spec)
    Return $http.ResponseText
EndFunc
