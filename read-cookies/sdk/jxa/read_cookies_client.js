// read-cookies SDK for JavaScript for Automation (JXA, osascript -l JavaScript).
// JXA has no fetch/NSURLSession bridging that supports async — we shell curl.
// Daemon: node src/cli.ts serve — docs: read-cookies/docs/api.md
function rcToken() {
    return $.NSProcessInfo.processInfo.environment.objectForKey("READ_COOKIES_TOKEN").js ||
        app.doShellScript("cat ~/.read-cookies/token 2>/dev/null");
}
function rcPost(path, body) {
    return app.doShellScript([
        "curl -s -X POST 'http://127.0.0.1:7666" + path + "'",
        "-H 'content-type: application/json'",
        "-H 'authorization: Bearer " + rcToken() + "'",
        "--data-binary '" + body + "'"
    ].join(" "));
}
// Proxy an HTTP request with matching browser cookies injected server-side.
rcPost("/v1/request", JSON.stringify({ url: "https://api.github.com/user" }));
// Cookie counts only (never names/values).
rcPost("/v1/cookies/count", JSON.stringify({ browser: "chrome" }));
