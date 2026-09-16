# read-cookies SDK for CoffeeScript (compiles to Node fetch).
# Daemon: node src/cli.ts serve — docs: read-cookies/docs/api.md
#
#   c = new ReadCookiesClient()
#   c.request(url: "https://api.github.com/user").then console.log
fs = require 'fs'
path = require 'path'

DEFAULT_BASE = process.env.READ_COOKIES_BASE_URL ? 'http://127.0.0.1:7666'
DEFAULT_TOKEN_FILE = process.env.READ_COOKIES_TOKEN_FILE ? path.join(process.env.HOME ? '', '.read-cookies', 'token')

class ReadCookiesClient
  constructor: ({@base, @token} = {}) ->
    @base ?= DEFAULT_BASE
    @token ?= process.env.READ_COOKIES_TOKEN ? fs.readFileSync(DEFAULT_TOKEN_FILE, 'utf8').trim()

  # Proxy an HTTP request with matching browser cookies injected server-side.
  request: (spec) -> @_post '/v1/request', spec

  # Cookie counts only (never names/values).
  count: (spec = {}) -> @_post '/v1/cookies/count', spec

  _post: (endpoint, payload) ->
    fetch "#{@base}#{endpoint}",
      method: 'POST'
      headers:
        'content-type': 'application/json'
        'authorization': "Bearer #{@token}"
      body: JSON.stringify payload
    .then (res) ->
      res.text().then (body) ->
        throw new Error "read-cookies API #{res.status}: #{body}" unless res.status is 200
        JSON.parse body

module.exports = { ReadCookiesClient }
