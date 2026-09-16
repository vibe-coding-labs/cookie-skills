// read-cookies SDK for V (stdlib net.http + json).
// Daemon: node src/cli.ts serve — docs: read-cookies/docs/api.md
//
//   mut c := read_cookies_client.new_client()
//   println(c.request({'url': json.Any('https://api.github.com/user')}))
module main
import net.http
import json
import os

pub struct Client {
mut:
	base  string
	token string
}

pub fn new_client() Client {
	token := os.getenv('READ_COOKIES_TOKEN') or {
		os.read_file(os.getenv('READ_COOKIES_TOKEN_FILE') or os.home_dir() + '/.read-cookies/token') or { '' }.trim_space()
	}
	return Client{
		base: os.getenv('READ_COOKIES_BASE_URL') or 'http://127.0.0.1:7666'
		token: token
	}
}

// Proxy an HTTP request with matching browser cookies injected server-side.
pub fn (c Client) request(spec map[string]json.Any) !string {
	return c.post('/v1/request', spec)
}

// Cookie counts only (never names/values).
pub fn (c Client) count(spec map[string]json.Any) !string {
	return c.post('/v1/cookies/count', spec)
}

fn (c Client) post(path string, spec map[string]json.Any) !string {
	cfg := http.FetchConfig{
		method:  .post
		url:     '${c.base}$path'
		data:    json.encode(spec)
		headers: {'content-type': 'application/json', 'authorization': 'Bearer ${c.token}'}
	}
	res := http.fetch(cfg) or { return err }
	if res.status_code != 200 {
		return error('read-cookies API ${res.status_code}: ${res.text}')
	}
	return res.text
}
