// read-cookies SDK for Java (11+, stdlib java.net.http only).
// The local daemon injects browser cookies server-side; values never appear in responses.
// Docs: read-cookies/docs/api.md — start the daemon: node src/cli.ts serve
//
//   ReadCookiesClient c = new ReadCookiesClient();
//   String body = c.request(Map.of("url", "https://api.github.com/user"));
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpRequest.BodyPublishers;
import java.net.http.HttpResponse;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Duration;
import java.util.Map;

public class ReadCookiesClient {
    private static final String DEFAULT_BASE = System.getenv().getOrDefault("READ_COOKIES_BASE_URL", "http://127.0.0.1:7666");
    private final HttpClient http = HttpClient.newBuilder().connectTimeout(Duration.ofSeconds(5)).build();
    private final String base;
    private final String token;

    public ReadCookiesClient() throws Exception {
        this.base = DEFAULT_BASE;
        String envToken = System.getenv("READ_COOKIES_TOKEN");
        this.token = envToken != null ? envToken
                : Files.readString(Path.of(System.getenv().getOrDefault("READ_COOKIES_TOKEN_FILE",
                        System.getProperty("user.home") + "/.read-cookies/token"))).trim();
    }

    /** Proxy an HTTP request with matching browser cookies injected server-side.
     *  spec: {"url": "...", "method": "...", "headers": {...}, "body": "...", "params": {...}, "bodyBase64": "..."} */
    public String request(Map<String, Object> spec) throws Exception {
        return post("/v1/request", spec);
    }

    /** Cookie counts only (never names/values). spec keys: browser, domain. */
    public String count(Map<String, Object> spec) throws Exception {
        return post("/v1/cookies/count", spec);
    }

    private String post(String path, Map<String, Object> payload) throws Exception {
        HttpRequest req = HttpRequest.newBuilder(URI.create(base + path))
                .header("content-type", "application/json")
                .header("authorization", "Bearer " + token)
                .timeout(Duration.ofSeconds(120))
                .POST(BodyPublishers.ofString(toJson(payload)))
                .build();
        HttpResponse<String> res = http.send(req, HttpResponse.BodyHandlers.ofString());
        if (res.statusCode() != 200) throw new RuntimeException("read-cookies API " + res.statusCode() + ": " + res.body());
        return res.body();
    }

    /** Smoke run: java ReadCookiesClient.java — prints cookie counts via /v1/cookies/count. */
    public static void main(String[] args) throws Exception {
        ReadCookiesClient c = new ReadCookiesClient();
        System.out.println(c.count(Map.of("browser", "chrome")));
    }

    private static String toJson(Map<String, Object> map) {
        StringBuilder sb = new StringBuilder("{");
        boolean first = true;
        for (Map.Entry<String, Object> e : map.entrySet()) {
            if (!first) sb.append(',');
            first = false;
            sb.append(quote(e.getKey())).append(':');
            Object v = e.getValue();
            if (v instanceof Map<?, ?> m) sb.append(toJson(castMap(m)));
            else if (v instanceof Number || v instanceof Boolean) sb.append(v);
            else sb.append(quote(String.valueOf(v)));
        }
        return sb.append('}').toString();
    }

    @SuppressWarnings("unchecked")
    private static Map<String, Object> castMap(Map<?, ?> m) { return (Map<String, Object>) m; }

    private static String quote(String s) {
        StringBuilder sb = new StringBuilder("\"");
        for (char c : s.toCharArray()) {
            switch (c) {
                case '"' -> sb.append("\\\"");
                case '\\' -> sb.append("\\\\");
                case '\n' -> sb.append("\\n");
                case '\r' -> sb.append("\\r");
                case '\t' -> sb.append("\\t");
                default -> { if (c < 0x20) sb.append(String.format("\\u%04x", (int) c)); else sb.append(c); }
            }
        }
        return sb.append('"').toString();
    }
}
