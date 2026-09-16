Attribute VB_Name = "ReadCookiesClient"
' read-cookies SDK for Excel VBA (MSXML2.ServerXMLHTTP).
' Daemon: node src/cli.ts serve — docs: read-cookies/docs/api.md
Option Explicit

Private Function RcToken() As String
    RcToken = Trim(CreateObject("Scripting.FileSystemObject") _
        .OpenTextFile(Environ("HOME") & "/.read-cookies/token", 1).ReadAll)
End Function

' Proxy an HTTP request with matching browser cookies injected server-side.
Public Function ReadCookiesRequest(ByVal spec As String) As String
    ReadCookiesRequest = RcPost("/v1/request", spec)
End Function

' Cookie counts only (never names/values).
Public Function ReadCookiesCount(Optional ByVal spec As String = "{}") As String
    ReadCookiesCount = RcPost("/v1/cookies/count", spec)
End Function

Private Function RcPost(ByVal path As String, ByVal body As String) As String
    Dim http As Object
    Set http = CreateObject("MSXML2.ServerXMLHTTP")
    http.Open "POST", "http://127.0.0.1:7666" & path, False
    http.setRequestHeader "content-type", "application/json"
    http.setRequestHeader "authorization", "Bearer " & RcToken()
    http.send body
    If http.Status <> 200 Then Err.Raise vbObjectError + 1, , "read-cookies API " & http.Status & ": " & http.responseText
    RcPost = http.responseText
End Function
