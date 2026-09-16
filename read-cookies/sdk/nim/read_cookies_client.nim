## read-cookies SDK for Nim (stdlib httpclient).
## Daemon: node src/cli.ts serve — docs: read-cookies/docs/api.md
##
##   let c = ReadCookiesClient.init()
##   echo c.request(%*{"url": "https://api.github.com/user"})
import std/[httpclient, json, os]

type ReadCookiesClient* = object
  base*: string
  token*: string

proc init*(ReadCookiesClient: typedesc[ReadCookiesClient]): ReadCookiesClient =
  let token = getEnv("READ_COOKIES_TOKEN")
  ReadCookiesClient(
    base: getEnv("READ_COOKIES_BASE_URL", "http://127.0.0.1:7666"),
    token: if token.len > 0: token
           else: strip(readFile(getEnv("READ_COOKIES_TOKEN_FILE", getHomeDir() & ".read-cookies/token"))),
  )

## Proxy an HTTP request with matching browser cookies injected server-side.
proc request*(c: ReadCookiesClient, spec: JsonNode): JsonNode =
  post(c.base & "/v1/request", $spec, {httpHeader: "authorization: Bearer " & c.token})

## Cookie counts only (never names/values).
proc count*(c: ReadCookiesClient, spec: JsonNode = newJObject()): JsonNode =
  post(c.base & "/v1/cookies/count", $spec, {httpHeader: "authorization: Bearer " & c.token})

when isMainModule:
  let c = ReadCookiesClient.init()
  echo c.count(%*{"browser": "chrome"})
