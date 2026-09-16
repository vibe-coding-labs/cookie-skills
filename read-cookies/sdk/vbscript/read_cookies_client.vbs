' read-cookies SDK for VBScript (cscript.exe, MSXML2.ServerXMLHTTP).
' Daemon: node src/cli.ts serve — docs: read-cookies/docs/api.md
Function RcPost(path, body)
    Dim http, home, f, token
    Set http = CreateObject("MSXML2.ServerXMLHTTP")
    home = CreateObject("WScript.Shell").ExpandEnvironmentStrings("%HOMEDRIVE%%HOMEPATH%")
    Set f = CreateObject("Scripting.FileSystemObject").OpenTextFile(home & "\.read-cookies\token", 1)
    token = Trim(f.ReadAll): f.Close
    http.Open "POST", "http://127.0.0.1:7666" & path, False
    http.setRequestHeader "content-type", "application/json"
    http.setRequestHeader "authorization", "Bearer " & token
    http.send body
    If http.Status <> 200 Then Err.Raise vbObjectError + 1, , "read-cookies API " & http.Status
    RcPost = http.responseText
End Function

' Proxy an HTTP request with matching browser cookies injected server-side.
WScript.Echo RcPost("/v1/request", "{""url"":""https://api.github.com/user""}")
' Cookie counts only (never names/values).
WScript.Echo RcPost("/v1/cookies/count", "{""browser"":""chrome""}")
