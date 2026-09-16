' read-cookies SDK for Visual Basic .NET (HttpClient only).
' Daemon: node src/cli.ts serve — docs: read-cookies/docs/api.md
'
'   Dim c As New ReadCookiesClient()
'   Console.WriteLine(Await c.RequestAsync(New With {.url = "https://api.github.com/user"}))
Imports System
Imports System.IO
Imports System.Net.Http
Imports System.Text
Imports System.Text.Json
Imports System.Threading.Tasks

Public Class ReadCookiesClient
    Private Shared ReadOnly BaseUrl As String =
        If(Environment.GetEnvironmentVariable("READ_COOKIES_BASE_URL"), "http://127.0.0.1:7666")
    Private ReadOnly _http As New HttpClient()
    Private ReadOnly _token As String =
        If(Environment.GetEnvironmentVariable("READ_COOKIES_TOKEN"),
           File.ReadAllText(Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.UserProfile), ".read-cookies", "token")).Trim())

    ''' Proxy an HTTP request with matching browser cookies injected server-side.
    Public Async Function RequestAsync(spec As Object) As Task(Of String)
        Return Await PostAsync("/v1/request", spec)
    End Function

    ''' Cookie counts only (never names/values).
    Public Async Function CountAsync(Optional spec As Object = Nothing) As Task(Of String)
        Return Await PostAsync("/v1/cookies/count", If(spec, New Object()))
    End Function

    Private Async Function PostAsync(path As String, payload As Object) As Task(Of String)
        Using content As New StringContent(JsonSerializer.Serialize(payload), Encoding.UTF8, "application/json")
            Using msg As New HttpRequestMessage(HttpMethod.Post, BaseUrl & path) With {.Content = content}
                msg.Headers.TryAddWithoutValidation("authorization", "Bearer " & _token)
                Using res As HttpResponseMessage = Await _http.SendAsync(msg)
                    Dim body As String = Await res.Content.ReadAsStringAsync()
                    If CInt(res.StatusCode) <> 200 Then Throw New Exception($"read-cookies API {CInt(res.StatusCode)}: {body}")
                    Return body
                End Using
            End Using
        End Using
    End Function
End Class
