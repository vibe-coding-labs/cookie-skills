-- read-cookies SDK for Lua (curl subprocess — Lua stdlib has no HTTPS client).
-- Daemon: node src/cli.ts serve — docs: read-cookies/docs/api.md
--
--   local c = require("read_cookies_client")
--   print(c.request({ url = "https://api.github.com/user" }))
local ReadCookiesClient = {}
ReadCookiesClient.__index = ReadCookiesClient

local function json_escape(s)
  local escaped = s:gsub('\\', '\\\\')
  escaped = escaped:gsub('"', '\\"')
  escaped = escaped:gsub('[%z\1-\31]', function(ch)
    return string.format('\\u%04x', ch:byte())
  end)
  return '"' .. escaped .. '"'
end

local function json_encode(t)
  local parts = {}
  for k, v in pairs(t) do
    if type(v) == "table" then v = json_encode(v) elseif type(v) ~= "number" and type(v) ~= "boolean" then v = json_escape(tostring(v)) end
    parts[#parts + 1] = json_escape(k) .. ":" .. v
  end
  return "{" .. table.concat(parts, ",") .. "}"
end

function ReadCookiesClient.new(base, token)
  base = base or os.getenv("READ_COOKIES_BASE_URL") or "http://127.0.0.1:7666"
  token = token or os.getenv("READ_COOKIES_TOKEN")
  if not token then
    local f = assert(io.open(os.getenv("READ_COOKIES_TOKEN_FILE") or (os.getenv("HOME") .. "/.read-cookies/token"), "r"))
    token = f:read("*a"):gsub("^%s+", ""):gsub("%s+$", "")
    f:close()
  end
  return setmetatable({ base = base, token = token }, ReadCookiesClient)
end

-- Proxy an HTTP request with matching browser cookies injected server-side.
function ReadCookiesClient:request(spec) return self:_post("/v1/request", spec) end

-- Cookie counts only (never names/values).
function ReadCookiesClient:count(spec) return self:_post("/v1/cookies/count", spec or {}) end

function ReadCookiesClient:_post(path, payload)
  local tmp = os.tmpname()
  local f = assert(io.open(tmp, "w"))
  f:write(json_encode(payload))
  f:close()
  local handle = assert(io.popen(string.format(
    'curl -s -X POST "%s%s" -H "content-type: application/json" -H "authorization: Bearer %s" --data-binary "@%s"',
    self.base, path, self.token, tmp)))
  local output = handle:read("*a")
  handle:close()
  os.remove(tmp)
  return output
end

return ReadCookiesClient
