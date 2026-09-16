# read-cookies SDK for Nushell (native http post).
# Daemon: node src/cli.ts serve — docs: read-cookies/docs/api.md
#
#   use read_cookies_client.nu
#   read-cookies request {url: "https://api.github.com/user"}
def token [] {
  $env.READ_COOKIES_TOKEN? | default ($env.READ_COOKIES_TOKEN_FILE? | default ($env.HOME | path join ".read-cookies" "token") | open | str trim)
}
def base [] { $env.READ_COOKIES_BASE_URL? | default "http://127.0.0.1:7666" }

# Proxy an HTTP request with matching browser cookies injected server-side.
export def request [spec: record] {
  http post -H {authorization: $"Bearer (token)"} $"(base)/v1/request" $spec
}

# Cookie counts only (never names/values).
export def count [spec: record = {}] {
  http post -H {authorization: $"Bearer (token)"} $"(base)/v1/cookies/count" $spec
}
