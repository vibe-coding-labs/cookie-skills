// read-cookies SDK for Kotlin (stdlib java.net.http only).
// Daemon: node src/cli.ts serve — docs: read-cookies/docs/api.md
//
//   val c = ReadCookiesClient()
//   println(c.request(mapOf("url" to "https://api.github.com/user")))
import java.net.URI
import java.net.http.HttpClient
import java.net.http.HttpRequest
import java.net.http.HttpResponse
import java.nio.file.Files
import java.nio.file.Path

class ReadCookiesClient(
    private val base: String = System.getenv("READ_COOKIES_BASE_URL") ?: "http://127.0.0.1:7666",
    tokenFile: Path = Path.of(System.getenv("READ_COOKIES_TOKEN_FILE") ?: "${System.getProperty("user.home")}/.read-cookies/token"),
) {
    private val token: String = System.getenv("READ_COOKIES_TOKEN") ?: Files.readString(tokenFile).trim()
    private val http = HttpClient.newHttpClient()

    /** {"url":..., "method":..., "headers":..., "body":...} — cookies injected server-side. */
    fun request(spec: Map<String, Any?>): String = post("/v1/request", spec)

    /** Counts only — no cookie names/values. */
    fun count(spec: Map<String, Any?> = emptyMap()): String = post("/v1/cookies/count", spec)

    private fun post(path: String, payload: Map<String, Any?>): String {
        val req = HttpRequest.newBuilder(URI.create("$base$path"))
            .header("content-type", "application/json")
            .header("authorization", "Bearer $token")
            .POST(HttpRequest.BodyPublishers.ofString(payload.entries.joinToString(",", "{", "}") { (k, v) ->
                "${json(k)}:${if (v is Map<*, *>) v.entries.joinToString(",", "{", "}") { (k2, v2) -> "${json(k2.toString())}:${json(v2.toString())}" } else json(v.toString())}"
            }))
            .build()
        val res = http.send(req, HttpResponse.BodyHandlers.ofString())
        check(res.statusCode() == 200) { "read-cookies API ${res.statusCode()}: ${res.body()}" }
        return res.body()
    }

    private fun json(s: String?): String {
        val escaped = s.toString().replace("\\", "\\\\").replace("\"", "\\\"").replace("\n", "\\n").replace("\r", "\\r").replace("\t", "\\t")
        return "\"$escaped\""
    }
}
