-- read-cookies SDK for AppleScript (do shell script + system curl).
-- Daemon: node src/cli.ts serve — docs: read-cookies/docs/api.md
on rcToken()
	return do shell script "cat ~/.read-cookies/token 2>/dev/null"
end rcToken

-- Proxy an HTTP request with matching browser cookies injected server-side.
on readCookiesRequest(specJSON)
	return do shell script "curl -s -X POST 'http://127.0.0.1:7666/v1/request' -H 'content-type: application/json' -H 'authorization: Bearer " & my rcToken() & "' --data-binary '" & specJSON & "'"
end readCookiesRequest

-- Cookie counts only (never names/values).
on readCookiesCount(specJSON)
	return do shell script "curl -s -X POST 'http://127.0.0.1:7666/v1/cookies/count' -H 'content-type: application/json' -H 'authorization: Bearer " & my rcToken() & "' --data-binary '" & specJSON & "'"
end readCookiesCount

readCookiesCount("{\"browser\":\"chrome\"}")
