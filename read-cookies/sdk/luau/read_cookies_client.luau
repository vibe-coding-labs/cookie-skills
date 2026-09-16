-- read-cookies SDK for Luau / Roblox (HttpService — enable HTTP requests in
-- Game Settings; the daemon is only reachable from Studio/local servers).
-- Daemon: node src/cli.ts serve — docs: read-cookies/docs/api.md
local HttpService = game:GetService("HttpService")

local ReadCookiesClient = {}
ReadCookiesClient.__index = ReadCookiesClient

function ReadCookiesClient.new(baseUrl, token)
	return setmetatable({
		base = baseUrl or "http://127.0.0.1:7666",
		token = token or error("read-cookies: token required (READ_COOKIES_TOKEN)"),
	}, ReadCookiesClient)
end

-- Proxy an HTTP request with matching browser cookies injected server-side.
function ReadCookiesClient:request(spec)
	return self:_post("/v1/request", spec)
end

-- Cookie counts only (never names/values).
function ReadCookiesClient:count(spec)
	return self:_post("/v1/cookies/count", spec or {})
end

function ReadCookiesClient:_post(path, spec)
	local res = HttpService:RequestAsync({
		Url = self.base .. path,
		Method = "POST",
		Headers = {
			["content-type"] = "application/json",
			["authorization"] = "Bearer " .. self.token,
		},
		Body = HttpService:JSONEncode(spec),
	})
	assert(res.Success, "read-cookies API " .. res.StatusCode .. ": " .. res.Body)
	return HttpService:JSONDecode(res.Body)
end

return ReadCookiesClient
