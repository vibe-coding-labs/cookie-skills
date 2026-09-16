// read-cookies SDK for Scala (stdlib java.net.http only).
// Daemon: node src/cli.ts serve — docs: read-cookies/docs/api.md
//
//   val c = new ReadCookiesClient()
//   println(c.request(Map("url" -> "https://api.github.com/user")))
import java.net.URI
import java.net.http.{HttpClient, HttpRequest, HttpResponse}
import java.nio.file.{Files, Path}
import scala.jdk.CollectionConverters._

class ReadCookiesClient(val base: String = "http://127.0.0.1:7666") {
  private val token: String = sys.env.getOrElse("READ_COOKIES_TOKEN",
    Files.readString(Path.of(sys.env.getOrElse("READ_COOKIES_TOKEN_FILE", s"${System.getProperty("user.home")}/.read-cookies/token"))).trim)
  private val http = HttpClient.newHttpClient()

  /** POST /v1/request — cookies injected server-side, response only. */
  def request(spec: Map[String, Any]): String = post("/v1/request", spec)

  /** POST /v1/cookies/count — counts only, no names/values. */
  def count(spec: Map[String, Any] = Map.empty): String = post("/v1/cookies/count", spec)

  private def post(path: String, payload: Map[String, Any]): String = {
    val body = payload.map { case (k, v) => s"""${jsonStr(k)}:${jsonStr(String.valueOf(v))}""" }.mkString("{", ",", "}")
    val req = HttpRequest.newBuilder(URI.create(s"$base$path"))
      .header("content-type", "application/json").header("authorization", s"Bearer $token")
      .POST(HttpRequest.BodyPublishers.ofString(body)).build()
    val res = http.send(req, HttpResponse.BodyHandlers.ofString())
    require(res.statusCode() == 200, s"read-cookies API ${res.statusCode()}: ${res.body()}")
    res.body()
  }

  private def jsonStr(s: String): String =
    "\"" + s.replace("\\", "\\\\").replace("\"", "\\\"").replace("\n", "\\n").replace("\r", "\\r").replace("\t", "\\t") + "\""
}
