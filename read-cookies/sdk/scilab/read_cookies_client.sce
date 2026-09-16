// read-cookies SDK for Scilab (unix_w + system curl).
// Daemon: node src/cli.ts serve — docs: read-cookies/docs/api.md
function result = read_cookies_request(spec_json)
    // Proxy an HTTP request with matching browser cookies injected server-side.
    result = curl_post("/v1/request", spec_json)
endfunction

function result = read_cookies_count(spec_json)
    // Cookie counts only (never names/values).
    if argn(2) < 1 then spec_json = "{""browser"":""chrome""}", end
    result = curl_post("/v1/cookies/count", spec_json)
endfunction

function out = curl_post(path, spec_json)
    cmd = msprintf("curl -s -X POST ""http://127.0.0.1:7666%s"" -H ""content-type: application/json"" -H ""authorization: Bearer $(cat ~/.read-cookies/token 2>/dev/null)"" --data-binary ''%s''", path, spec_json)
    out = unix_w(cmd)
endfunction

read_cookies_count("{""browser"":""chrome""}")
