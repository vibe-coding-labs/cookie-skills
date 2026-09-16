// read-cookies SDK for C# (.NET HttpClient only).
// Daemon: node src/cli.ts serve — docs: read-cookies/docs/api.md
//
//   var c = new ReadCookiesClient();
//   Console.WriteLine(await c.RequestAsync(new { url = "https://api.github.com/user" }));
using System;
using System.IO;
using System.Net.Http;
using System.Text;
using System.Text.Json;
using System.Threading.Tasks;

public sealed class ReadCookiesClient
{
    private static readonly string BaseUrl =
        Environment.GetEnvironmentVariable("READ_COOKIES_BASE_URL") ?? "http://127.0.0.1:7666";
    private static readonly string TokenFile = Path.Combine(
        Environment.GetFolderPath(Environment.SpecialFolder.UserProfile), ".read-cookies", "token");

    private readonly HttpClient _http = new();
    private readonly string _token =
        Environment.GetEnvironmentVariable("READ_COOKIES_TOKEN") ?? File.ReadAllText(TokenFile).Trim();

    /// Proxy an HTTP request with matching browser cookies injected server-side.
    public async Task<JsonElement> RequestAsync(object spec)
    {
        using var doc = await PostAsync("/v1/request", spec);
        return doc.RootElement.Clone();
    }

    /// Cookie counts only (never names/values).
    public async Task<JsonElement> CountAsync(object? spec = null)
    {
        using var doc = await PostAsync("/v1/cookies/count", spec ?? new { });
        return doc.RootElement.Clone();
    }

    private async Task<JsonDocument> PostAsync(string path, object payload)
    {
        using var content = new StringContent(JsonSerializer.Serialize(payload), Encoding.UTF8, "application/json");
        using var msg = new HttpRequestMessage(HttpMethod.Post, BaseUrl + path) { Content = content };
        msg.Headers.TryAddWithoutValidation("authorization", $"Bearer {_token}");
        using var res = await _http.SendAsync(msg);
        var body = await res.Content.ReadAsStringAsync();
        if ((int)res.StatusCode != 200) throw new Exception($"read-cookies API {(int)res.StatusCode}: {body}");
        return JsonDocument.Parse(body);
    }
}
