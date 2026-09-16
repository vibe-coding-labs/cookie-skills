# read-cookies SDK for PowerShell (Invoke-RestMethod only).
# Daemon: node src/cli.ts serve — docs: read-cookies/docs/api.md
#
#   $c = [ReadCookiesClient]::new()
#   $c.Request(@{ url = "https://api.github.com/user" })
class ReadCookiesClient {
    hidden [string] $base
    hidden [string] $token

    ReadCookiesClient() {
        $this.base = if ($env:READ_COOKIES_BASE_URL) { $env:READ_COOKIES_BASE_URL } else { "http://127.0.0.1:7666" }
        $this.token = if ($env:READ_COOKIES_TOKEN) {
            $env:READ_COOKIES_TOKEN
        } else {
            $file = if ($env:READ_COOKIES_TOKEN_FILE) { $env:READ_COOKIES_TOKEN_FILE } else { "$HOME/.read-cookies/token" }
            (Get-Content $file -Raw).Trim()
        }
    }

    # Proxy an HTTP request with matching browser cookies injected server-side.
    [object] Request([object] $spec) { return $this.Post("/v1/request", $spec) }

    # Cookie counts only (never names/values).
    [object] Count() { return $this.Post("/v1/cookies/count", @{}) }
    [object] Count([object] $spec) { return $this.Post("/v1/cookies/count", $spec) }

    hidden [object] Post([string] $path, [object] $payload) {
        return Invoke-RestMethod -Method Post -Uri ($this.base + $path) `
            -Headers @{ authorization = "Bearer $($this.token)" } `
            -ContentType "application/json" -Body ($payload | ConvertTo-Json -Depth 8)
    }
}
