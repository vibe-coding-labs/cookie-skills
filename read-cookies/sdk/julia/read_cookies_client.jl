# read-cookies SDK for Julia (stdlib Downloads.request, 1.9+).
# Daemon: node src/cli.ts serve — docs: read-cookies/docs/api.md
#
#   c = ReadCookiesClient()
#   c.request(Dict("url" => "https://api.github.com/user"))
module ReadCookiesClient
using Downloads
using JSON  # `import Pkg; Pkg.add("JSON")` once — Julia stdlib has no JSON encoder

const BASE = get(ENV, "READ_COOKIES_BASE_URL", "http://127.0.0.1:7666")
const TOKEN = get(ENV, "READ_COOKIES_TOKEN") do
    strip(read(get(ENV, "READ_COOKIES_TOKEN_FILE", joinpath(homedir(), ".read-cookies", "token")), String))
end

"""Proxy an HTTP request with matching browser cookies injected server-side."""
function request(spec::AbstractDict)
    return _post("/v1/request", spec)
end

"""Cookie counts only (never names/values)."""
function count(spec::AbstractDict = Dict())
    return _post("/v1/cookies/count", spec)
end

function _post(path, payload)
    output = IOBuffer()
    Downloads.request(
        string(BASE, path);
        method = "POST",
        headers = ["content-type" => "application/json", "authorization" => "Bearer $TOKEN"],
        body = sprint(JSON.print, payload),
        output = output,
        throw = false,
    )
    return String(take!(output))
end

end # module
