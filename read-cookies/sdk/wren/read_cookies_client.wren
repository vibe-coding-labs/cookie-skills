// read-cookies SDK for Wren CLI (Process module + system curl; no stdlib HTTP).
// Daemon: node src/cli.ts serve — docs: read-cookies/docs/api.md
//
// Requires wren-cli. Process.write callbacks stream curl output to stdout.
class ReadCookiesClient {
  static request(specJson) {
    // Proxy an HTTP request with matching browser cookies injected server-side.
    post("/v1/request", specJson)
  }

  static count(specJson) {
    // Cookie counts only (never names/values).
    post("/v1/cookies/count", specJson)
  }

  static post(path, specJson) {
    var token = System.getEnvironmentVariable("READ_COOKIES_TOKEN")
    if (!token) {
      var home = System.getEnvironmentVariable("HOME") ?? ""
      var file = System.getEnvironmentVariable("READ_COOKIES_TOKEN_FILE") ?? (home + "/.read-cookies/token")
      token = File.read(file).trim()
    }
    Process.create("curl", ["curl", "-s", "-X", "POST",
      "http://127.0.0.1:7666" + path,
      "-H", "content-type: application/json",
      "-H", "authorization: Bearer " + token,
      "--data-binary", specJson], System.print, System.print)
  }
}

ReadCookiesClient.count("{}")
