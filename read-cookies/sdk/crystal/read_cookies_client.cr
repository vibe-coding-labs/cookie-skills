# read-cookies SDK for Crystal (stdlib HTTP::Client).
# Daemon: node src/cli.ts serve — docs: read-cookies/docs/api.md
#
#   c = ReadCookiesClient.new
#   puts c.request({url: "https://api.github.com/user"})
require "json"
require "http/client"

class ReadCookiesClient
  @base : String
  @token : String

  def initialize(base : String? = nil, token : String? = nil)
    @base = base || ENV["READ_COOKIES_BASE_URL"]? || "http://127.0.0.1:7666"
    @token = token || ENV["READ_COOKIES_TOKEN"]? ||
             File.read(ENV["READ_COOKIES_TOKEN_FILE"]? || File.expand_path("~/.read-cookies/token")).strip
  end

  # Proxy an HTTP request with matching browser cookies injected server-side.
  def request(spec : Hash) : String
    post("/v1/request", spec)
  end

  # Cookie counts only (never names/values).
  def count(spec : Hash = {} of String => String) : String
    post("/v1/cookies/count", spec)
  end

  private def post(path : String, payload : Hash) : String
    headers = HTTP::Headers{
      "content-type"  => "application/json",
      "authorization" => "Bearer #{@token}",
    }
    res = HTTP::Client.post("#{@base}#{path}", headers: headers, body: payload.to_json)
    raise "read-cookies API #{res.status_code}: #{res.body}" unless res.status_code == 200
    res.body
  end
end
