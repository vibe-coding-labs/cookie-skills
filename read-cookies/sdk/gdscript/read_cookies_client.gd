# read-cookies SDK for GDScript (Godot 4 HTTPRequest node usage pattern).
# Daemon: node src/cli.ts serve — docs: read-cookies/docs/api.md
extends Node

func _token() -> String:
	var f := FileAccess.open(OS.get_environment("READ_COOKIES_TOKEN_FILE") if OS.get_environment("READ_COOKIES_TOKEN_FILE") != "" else OS.get_environment("HOME") + "/.read-cookies/token", FileAccess.READ)
	return f.get_as_text().strip_edges() if f else OS.get_environment("READ_COOKIES_TOKEN")

func _post(path: String, spec: Dictionary) -> Dictionary:
	var http := HTTPRequest.new()
	add_child(http)
	http.use_threads = true
	var body := JSON.stringify(spec)
	var headers := PackedStringArray(["content-type: application/json", "authorization: Bearer " + _token()])
	http.request("http://127.0.0.1:7666" + path, headers, HTTPClient.METHOD_POST, body)
	var result: Array = await http.request_completed
	http.queue_free()
	assert(result[0] == HTTPRequest.RESULT_SUCCESS and result[1] == 200, "read-cookies API error")
	return JSON.parse_string(result[3].get_string_from_utf8())

# Proxy an HTTP request with matching browser cookies injected server-side.
func request(spec: Dictionary) -> Dictionary:
	return await _post("/v1/request", spec)

# Cookie counts only (never names/values).
func count(spec: Dictionary = {}) -> Dictionary:
	return await _post("/v1/cookies/count", spec)
