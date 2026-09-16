// read-cookies SDK for Pike (stdlib Protocols.HTTP).
// Daemon: node src/cli.ts serve — docs: read-cookies/docs/api.md
//
//   ReadCookiesClient c = ReadCookiesClient();
//   write(c->request((["url": "https://api.github.com/user"])));
class ReadCookiesClient {
    string base = getenv("READ_COOKIES_BASE_URL") || "http://127.0.0.1:7666";
    string token = getenv("READ_COOKIES_TOKEN") ||
        String.trim_all_whites(Stdio.read_bytes(getenv("READ_COOKIES_TOKEN_FILE") ||
            combine_path(getenv("HOME"), ".read-cookies/token")));

    // Proxy an HTTP request with matching browser cookies injected server-side.
    string request(mapping spec) { return post("/v1/request", spec); }

    // Cookie counts only (never names/values).
    string count(void|mapping spec) { return post("/v1/cookies/count", spec || ([])); }

    string post(string path, mapping spec) {
        Protocols.HTTP.Query q = Protocols.HTTP.Query();
        mapping headers = ([ "content-type": "application/json", "authorization": "Bearer " + token ]);
        q->set_request_callback(lambda(mixed ... args) { });
        if (!q->sync_request(base + path, "POST", headers, ["body": Standards.JSON.encode(spec)]))
            error("read-cookies request failed\n");
        if (q->status != 200) error("read-cookies API %d: %s\n", q->status, q->data());
        return q->data();
    }
}
