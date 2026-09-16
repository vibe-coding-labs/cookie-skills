// read-cookies SDK for Groovy (stdlib java.net.* only).
// Daemon: node src/cli.ts serve — docs: read-cookies/docs/api.md
//
//   def c = new ReadCookiesClient()
//   println c.request(url: 'https://api.github.com/user')
import groovy.json.JsonBuilder
import groovy.json.JsonSlurper
import java.net.http.HttpClient
import java.net.http.HttpRequest
import java.net.http.HttpResponse

class ReadCookiesClient {
    private String base = System.getenv('READ_COOKIES_BASE_URL') ?: 'http://127.0.0.1:7666'
    private String token = System.getenv('READ_COOKIES_TOKEN') ?:
            new File(System.getenv('READ_COOKIES_TOKEN_FILE') ?: "${System.properties['user.home']}/.read-cookies/token").text.trim()
    private HttpClient http = HttpClient.newHttpClient()

    /** Proxy an HTTP request with cookies injected server-side. */
    String request(Map spec) { post('/v1/request', spec) }

    /** Cookie counts only (no names/values). */
    String count(Map spec = [:]) { post('/v1/cookies/count', spec) }

    private String post(String path, Map spec) {
        def req = HttpRequest.newBuilder(URI.create("${base}${path}"))
                .header('content-type', 'application/json').header('authorization', "Bearer ${token}")
                .POST(HttpRequest.BodyPublishers.ofString(new JsonBuilder(spec).toString())).build()
        def res = http.send(req, HttpResponse.BodyHandlers.ofString())
        assert res.statusCode() == 200 : "read-cookies API ${res.statusCode()}: ${res.body()}"
        return new JsonSlurper().parseText(res.body()).toString()
    }
}
