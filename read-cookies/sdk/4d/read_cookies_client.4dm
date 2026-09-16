// read-cookies SDK for 4D (HTTP Request command).
// Daemon: node src/cli.ts serve — docs: read-cookies/docs/api.md
// $token must be loaded from secure storage, e.g.:
// $token:=Trim(Read token file via File/Text document commands)

// Proxy an HTTP request with matching browser cookies injected server-side.
Function read_cookies_request($spec : Text) -> $result : Text
	var $request_body : Text
	$request_body:=$spec
	$status:=HTTP Request("POST"; "http://127.0.0.1:7666/v1/request"; $request_body; $result; $headers)
	
	$headers:=New collection
	$headers.push("content-type: application/json")
	$headers.push("authorization: Bearer "+$token)

// Cookie counts only (never names/values).
Function read_cookies_count($spec : Text) -> $result : Text
	$headers:=New collection
	$headers.push("content-type: application/json")
	$headers.push("authorization: Bearer "+$token)
	$status:=HTTP Request("POST"; "http://127.0.0.1:7666/v1/cookies/count"; $spec; $result; $headers)
