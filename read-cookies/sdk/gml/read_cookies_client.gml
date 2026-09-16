/// read-cookies SDK for GameMaker Language (async http_request).
/// Daemon: node src/cli.ts serve — docs: read-cookies/docs/api.md
function read_cookies_token() {
    var _f = file_text_open_read(environment_get_variable("READ_COOKIES_TOKEN_FILE"));
    var _t = file_text_read_string(_f);
    file_text_close(_f);
    return string_trim(_t);
}

/// Proxy an HTTP request with matching browser cookies injected server-side.
/// Returns the request id; the response arrives in the Async - HTTP event.
function read_cookies_request(spec_json) {
    var _map = ds_map_create();
    _map[? "content-type"] = "application/json";
    _map[? "authorization"] = "Bearer " + read_cookies_token();
    var _id = http_request("http://127.0.0.1:7666/v1/request", "POST", _map, spec_json);
    ds_map_destroy(_map);
    return _id;
}

/// Cookie counts only (never names/values).
function read_cookies_count(spec_json = "{}") {
    var _map = ds_map_create();
    _map[? "content-type"] = "application/json";
    _map[? "authorization"] = "Bearer " + read_cookies_token();
    var _id = http_request("http://127.0.0.1:7666/v1/cookies/count", "POST", _map, spec_json);
    ds_map_destroy(_map);
    return _id;
}
