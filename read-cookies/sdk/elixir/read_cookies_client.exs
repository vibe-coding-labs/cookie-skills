# read-cookies SDK for Elixir (stdlib :httpc only).
# Daemon: node src/cli.ts serve — docs: read-cookies/docs/api.md
#
#   c = ReadCookiesClient.new()
#   ReadCookiesClient.request(c, %{"url" => "https://api.github.com/user"})
defmodule ReadCookiesClient do
  def new do
    :inets.start()
    :ssl.start()
    token = System.get_env("READ_COOKIES_TOKEN") ||
              (System.get_env("READ_COOKIES_TOKEN_FILE") || Path.join(System.user_home!(), ".read-cookies/token"))
              |> File.read!() |> String.trim()
    %{base: System.get_env("READ_COOKIES_BASE_URL") || "http://127.0.0.1:7666", token: token}
  end

  @doc "Proxy an HTTP request with matching browser cookies injected server-side."
  def request(client, spec), do: post(client, "/v1/request", spec)

  @doc "Cookie counts only (never names/values)."
  def count(client, spec \\ %{}), do: post(client, "/v1/cookies/count", spec)

  defp post(%{base: base, token: token}, path, payload) do
    headers = [{~c"content-type", ~c"application/json"}, {~c"authorization", to_charlist("Bearer " <> token)}]
    {:ok, {{_, 200, _}, _, body}} = :httpc.request(:post, {to_charlist(base <> path), headers, ~c"application/json", Jasonless(payload)}, [], [])
    body
  end

  # stdlib-only JSON encoding via Erlang :json (OTP 27+) with simple fallback
  defp Jasonless(map) when is_map(map) do
    {:ok, encoded} =
      try do
        {:ok, :json.encode(map)}
      rescue
        _ -> {:ok, manual(map)}
      end
    to_charlist(encoded)
  end

  defp manual(map) when is_map(map) do
    "{" <> Enum.map_join(map, ",", fn {k, v} -> "\"#{k}\":#{enc(v)}" end) <> "}"
  end
  defp enc(v) when is_binary(v), do: "\"" <> String.replace(v, "\"", "\\\"") <> "\""
  defp enc(v) when is_integer(v) or is_float(v), do: to_string(v)
end
