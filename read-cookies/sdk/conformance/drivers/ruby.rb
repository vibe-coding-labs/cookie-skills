# Conformance driver: ruby SDK. Env: BASE, TOKEN, UPSTREAM, CASES_FILE.
require "json"
require "net/http"
require_relative "../../ruby/read_cookies_client"

base = ENV.fetch("BASE"); up = ENV.fetch("UPSTREAM")
cases = JSON.parse(File.read(ENV.fetch("CASES_FILE")))
client = ReadCookiesClient.new(base_url: base, token: ENV.fetch("TOKEN"))
fails = 0

def raw_status(base, path, method, auth)
  uri = URI(base + path)
  req = Net::HTTP.const_get(method.capitalize).new(uri)
  req["authorization"] = auth if auth
  Net::HTTP.start(uri.host, uri.port) { |h| h.request(req) }.code.to_i
rescue StandardError
  0
end

cases["cases"].each do |c|
  spec = JSON.parse(JSON.generate(c["spec"]).gsub("@up", up))
  exp = c["expect"] || {}
  ok = true
  begin
    if c["kind"] == "count"
      r = client.count(spec)
      ok = r["total"].is_a?(Integer) if exp["totalIsInteger"]
    else
      spec["scrubSecrets"] = false if c["kind"] == "scrub-off"
      r = client.request(spec)
      ok &&= r["status"] == exp["status"] if exp["status"]
      ok &&= (r["redirectChain"] || []).length >= exp["redirectsGte"] if exp["redirectsGte"]
      ok &&= (r["redirectChain"] || []).length == exp["redirects"] if exp["redirects"]
      body = r["body"].to_s
      ok &&= body.include?(exp["bodyContains"].sub("@secret", cases["secret"])) if exp["bodyContains"]
      ok &&= !body.include?(cases["secret"]) if exp["bodyNotContains"]
      ok &&= (r["redactedOccurrences"] || 0) >= exp["redactedGte"] if exp["redactedGte"]
      ok &&= r["url"].to_s.include?(exp["urlContains"]) if exp["urlContains"]
    end
    ok = raw_status(base, "/v1/request", "post", nil) == 401 if c["id"] == "protocol-401-no-token"
    ok = raw_status(base, "/v1/request", "post", "Bearer wrong") == 401 if c["id"] == "protocol-401-bad-token"
  rescue StandardError => e
    puts "FAIL #{c['id']} exception #{e.message}"; fails += 1; next
  end
  puts ok ? "PASS #{c['id']}" : "FAIL #{c['id']}"
  fails += 1 unless ok
end
exit(fails.zero? ? 0 : 1)
