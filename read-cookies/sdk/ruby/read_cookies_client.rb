# read-cookies SDK for Ruby (stdlib net/http only; works on Ruby 2.6+).
# Daemon: node src/cli.ts serve — docs: read-cookies/docs/api.md
#
#   c = ReadCookiesClient.new
#   pp c.request({ url: "https://api.github.com/user" })
require 'net/http'
require 'json'

class ReadCookiesClient
  def initialize(base_url: ENV['READ_COOKIES_BASE_URL'] || 'http://127.0.0.1:7666',
                 token: ENV['READ_COOKIES_TOKEN'] ||
                       File.read(ENV['READ_COOKIES_TOKEN_FILE'] ||
                                 File.join(Dir.home, '.read-cookies', 'token')).strip)
    @base = base_url.sub(%r{/\z}, '')
    @token = token
  end

  # Proxy an HTTP request with matching browser cookies injected server-side.
  def request(spec)
    post('/v1/request', spec)
  end

  # Cookie counts only (never names/values).
  def count(spec = {})
    post('/v1/cookies/count', spec)
  end

  private

  def post(path, payload)
    uri = URI("#{@base}#{path}")
    req = Net::HTTP::Post.new(uri)
    req['content-type'] = 'application/json'
    req['authorization'] = "Bearer #{@token}"
    req.body = JSON.generate(payload)
    res = Net::HTTP.start(uri.host, uri.port, use_ssl: uri.scheme == 'https') { |http| http.request(req) }
    raise "read-cookies API #{res.code}: #{res.body}" unless res.code == '200'
    JSON.parse(res.body)
  end
end
