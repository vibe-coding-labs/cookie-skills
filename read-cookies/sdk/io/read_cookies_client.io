// read-cookies SDK for Io (URL with fetch, native).
// Daemon: node src/cli.ts serve — docs: read-cookies/docs/api.md
ReadCookiesClient := Object clone do(
    base := "http://127.0.0.1:7666"
    token := method(
        System getEnvironmentVariable("READ_COOKIES_TOKEN") ifNonNil(return it)
        f := File with(System getEnvironmentVariable("READ_COOKIES_TOKEN_FILE") ifNonNil(
            Path with(System getEnvironmentVariable("HOME"), ".read-cookies/token")))
        f contents strip
    )
    // Proxy an HTTP request with matching browser cookies injected server-side.
    request := method(spec, post("/v1/request", spec))
    // Cookie counts only (never names/values).
    count := method(spec, post("/v1/cookies/count", spec))
    post := method(path, spec,
        u := URL with(base .. path) setMethod("POST") setBody(spec)
        u setHeader("authorization", "Bearer " .. token)
        u setHeader("content-type", "application/json")
        u fetch
    )
)
