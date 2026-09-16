// read-cookies SDK for F# (.NET HttpClient only).
// Daemon: node src/cli.ts serve — docs: read-cookies/docs/api.md
//
//   let c = ReadCookiesClient()
//   c.Request {| url = "https://api.github.com/user" |} |> Async.RunSynchronously |> printfn "%A"
module ReadCookiesClient

open System
open System.IO
open System.Net.Http
open System.Text
open System.Text.Json

let private baseUrl = Environment.GetEnvironmentVariable("READ_COOKIES_BASE_URL")
                      |> Option.ofObj |> Option.defaultValue "http://127.0.0.1:7666"
let private token =
    match Environment.GetEnvironmentVariable("READ_COOKIES_TOKEN") with
    | t when not (isNull t) -> t
    | _ -> File.ReadAllText(Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.UserProfile), ".read-cookies", "token")).Trim()
let private http = new HttpClient()

let private post (path: string) (payload: obj) : Async<JsonElement> = async {
    use content = new StringContent(JsonSerializer.Serialize payload, Encoding.UTF8, "application/json")
    use msg = new HttpRequestMessage(HttpMethod.Post, baseUrl + path, Content = content)
    msg.Headers.TryAddWithoutValidation("authorization", $"Bearer {token}") |> ignore
    use! res = http.SendAsync(msg) |> Async.AwaitTask
    let! body = res.Content.ReadAsStringAsync() |> Async.AwaitTask
    if int res.StatusCode <> 200 then return failwith $"read-cookies API {int res.StatusCode}: {body}"
    else return (JsonDocument.Parse body).RootElement.Clone()
}

/// Proxy an HTTP request with matching browser cookies injected server-side.
let request (spec: obj) : Async<JsonElement> = post "/v1/request" spec
/// Cookie counts only (never names/values).
let count (spec: obj) : Async<JsonElement> = post "/v1/cookies/count" (if isNull (box spec) then box {| |} else spec)
