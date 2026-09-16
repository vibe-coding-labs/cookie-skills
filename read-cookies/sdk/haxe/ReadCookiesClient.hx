// read-cookies SDK for Haxe (std haxe.Http).
// Daemon: node src/cli.ts serve — docs: read-cookies/docs/api.md
class ReadCookiesClient {
    public var base(default, null):String;
    public var token(default, null):String;

    public function new(?base:String, ?token:String) {
        this.base = base ?? Sys.getEnv("READ_COOKIES_BASE_URL") ?? "http://127.0.0.1:7666";
        this.token = token ?? Sys.getEnv("READ_COOKIES_TOKEN") ?? sys.io.File.getContent(
            Sys.getEnv("READ_COOKIES_TOKEN_FILE") ?? Sys.getEnv("HOME") + "/.read-cookies/token").trim();
    }

    /** Proxy an HTTP request with matching browser cookies injected server-side. */
    public function request(spec:{ url:String }):String return post("/v1/request", spec);

    /** Cookie counts only (never names/values). */
    public function count(?spec:{ browser:String }):String return post("/v1/cookies/count", spec);

    function post(path:String, spec:Dynamic):String {
        var h = new haxe.Http(base + path);
        h.setHeader("content-type", "application/json");
        h.setHeader("authorization", "Bearer " + token);
        h.setPostData(haxe.Json.stringify(spec));
        h.onError = function(msg) throw "read-cookies API error: " + msg;
        var out = "";
        h.onData = function(data) out = data;
        h.request(true);
        return out;
    }
}
