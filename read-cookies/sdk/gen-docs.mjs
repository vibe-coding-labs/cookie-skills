#!/usr/bin/env node
/**
 * Generates per-language usage docs (sdk/<dir>/README.md) for all 100 SDK
 * clients. Each quickstart matches the shipped client's real API.
 *
 * Run: node sdk/gen-docs.mjs [--check]
 */
import { LANGS } from "./lint.mjs";
import { writeFileSync, existsSync, readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const SDK_DIR = dirname(fileURLToPath(import.meta.url));
const B_TRANSPORT = "curl-subprocess";

const USAGE = {
  python: { lang: "python", code: `from read_cookies_client import ReadCookiesClient

client = ReadCookiesClient()          # token read from ~/.read-cookies/token
result = client.request({"url": "https://api.github.com/user"})
print(result["status"], result["body"])

# 只查数量（不解密、不触发钥匙串）
print(client.count({"browser": "chrome", "domain": "github.com"}))` },
  "javascript-node": { lang: "javascript", code: `import { ReadCookiesClient } from "./read-cookies-client.mjs";

const client = new ReadCookiesClient();
const result = await client.request({ url: "https://api.github.com/user" });
console.log(result.status, result.body);

console.log(await client.count({ browser: "chrome" }));` },
  deno: { lang: "typescript", code: `import { ReadCookiesClient } from "./read_cookies.ts";

const client = new ReadCookiesClient();
const result = await client.request({ url: "https://api.github.com/user" });
console.log(result.status, result.body);` },
  go: { lang: "go", code: `client, err := NewClient()   // 读取 ~/.read-cookies/token
result, err := client.Request(map[string]any{"url": "https://api.github.com/user"})
fmt.Println(result["status"], result["body"])

count, _ := client.Count("chrome", "github.com")` },
  java: { lang: "java", code: `ReadCookiesClient client = new ReadCookiesClient();
String body = client.request(Map.of("url", "https://api.github.com/user"));
System.out.println(body);

// 只查数量
System.out.println(client.count(Map.of("browser", "chrome")));` },
  kotlin: { lang: "kotlin", code: `val client = ReadCookiesClient()
println(client.request(mapOf("url" to "https://api.github.com/user")))
println(client.count(mapOf("browser" to "chrome")))` },
  scala: { lang: "scala", code: `val client = new ReadCookiesClient()
println(client.request(Map("url" -> "https://api.github.com/user")))
println(client.count(Map("browser" -> "chrome")))` },
  groovy: { lang: "groovy", code: `def client = new ReadCookiesClient()
println client.request(url: 'https://api.github.com/user')
println client.count(browser: 'chrome')` },
  clojure: { lang: "clojure", code: `(require '[read-cookies.client :as rc])
(def c (rc/->client))
(rc/request c {:url "https://api.github.com/user"})
(rc/count-cookies c {:browser "chrome"})` },
  csharp: { lang: "csharp", code: `var client = new ReadCookiesClient();
var result = await client.RequestAsync(new { url = "https://api.github.com/user" });
Console.WriteLine(result.GetProperty("status"));

var counts = await client.CountAsync(new { browser = "chrome" });` },
  fsharp: { lang: "fsharp", code: `open ReadCookiesClient

let result = request {| url = "https://api.github.com/user" |} |> Async.RunSynchronously
printfn "%A" result
let counts = count {| browser = "chrome" |} |> Async.RunSynchronously` },
  vbnet: { lang: "vb", code: `Dim client As New ReadCookiesClient()
Dim result = Await client.RequestAsync(New With {.url = "https://api.github.com/user"})
Dim counts = Await client.CountAsync(New With {.browser = "chrome"})` },
  swift: { lang: "swift", code: `let client = ReadCookiesClient()
let result = try await client.request(["url": "https://api.github.com/user"])
print(result["status"] ?? "")

try await client.count(["browser": "chrome"])` },
  objectivec: { lang: "objective-c", code: `ReadCookiesClient *client = [[ReadCookiesClient alloc] init];
NSDictionary *result = [client request:@{ @"url": @"https://api.github.com/user" } error:nil];
NSDictionary *counts = [client count:@{ @"browser": @"chrome" } error:nil];` },
  dart: { lang: "dart", code: `final client = ReadCookiesClient();
final result = await client.request({'url': 'https://api.github.com/user'});
print(result['status']);

final counts = await client.count({'browser': 'chrome'});` },
  php: { lang: "php", code: `require 'read_cookies_client.php';
$client = new ReadCookiesClient();
$result = $client->request(['url' => 'https://api.github.com/user']);
echo $result['status'], $result['body'];

$counts = $client->count(['browser' => 'chrome']);` },
  ruby: { lang: "ruby", code: `require_relative 'read_cookies_client'

client = ReadCookiesClient.new
result = client.request({ url: "https://api.github.com/user" })
puts result["status"], result["body"]

puts client.count(browser: "chrome")` },
  perl: { lang: "perl", code: `use lib '.';
use ReadCookiesClient;
my $client = ReadCookiesClient->new;
my $result = $client->request({ url => 'https://api.github.com/user' });
print "$result->{status}\\n";
my $counts = $client->count({ browser => 'chrome' });` },
  powershell: { lang: "powershell", code: `. ./ReadCookiesClient.ps1
$client = [ReadCookiesClient]::new()
$client.Request(@{ url = "https://api.github.com/user" })
$client.Count(@{ browser = "chrome" })` },
  tcl: { lang: "tcl", code: `source read_cookies_client.tcl
set client [ReadCookiesClient::new]
puts [ReadCookiesClient::request $client {url https://api.github.com/user}]
puts [ReadCookiesClient::count $client {browser chrome}]` },
  erlang: { lang: "erlang", code: `{ok, Client} = read_cookies_client:new().
read_cookies_client:request(Client, #{<<"url">> => <<"https://api.github.com/user">>}).
read_cookies_client:count(Client, #{<<"browser">> => <<"chrome">>}).` },
  elixir: { lang: "elixir", code: `client = ReadCookiesClient.new()
ReadCookiesClient.request(client, %{"url" => "https://api.github.com/user"})
ReadCookiesClient.count(client, %{"browser" => "chrome"})` },
  racket: { lang: "racket", code: `(require "read-cookies-client.rkt")
(define client (make-client))
(request client (hasheq 'url "https://api.github.com/user"))
(count-cookies client (hasheq 'browser "chrome"))` },
  guile: { lang: "scheme", code: `(load "read-cookies-client.scm")
(define client (make-client))
(request client '(("url" . "https://api.github.com/user")))
(count client '(("browser" . "chrome")))` },
  pike: { lang: "pike", code: `ReadCookiesClient client = ReadCookiesClient();
write(client->request((["url": "https://api.github.com/user"])));
write(client->count((["browser": "chrome"])));` },
  crystal: { lang: "crystal", code: `require "./read_cookies_client"

client = ReadCookiesClient.new
puts client.request({"url" => "https://api.github.com/user"} of String => JSON::Any)
puts client.count({"browser" => "chrome"} of String => JSON::Any)` },
  nim: { lang: "nim", code: `let client = ReadCookiesClient.init()
echo client.request(%*{"url": "https://api.github.com/user"})
echo client.count(%*{"browser": "chrome"})` },
  zig: { lang: "zig", code: `var client = try ReadCookiesClient.init(allocator);
// spec 直接传 JSON 字符串
const body = try client.count("{\\"browser\\":\\"chrome\\"}");` },
  v: { lang: "v", code: `client := read_cookies.new_client()
client.request({'url': json.Any('https://api.github.com/user')})
client.count({'browser': json.Any('chrome')})` },
  haxe: { lang: "haxe", code: `var client = new ReadCookiesClient();
trace(client.request({ url: "https://api.github.com/user" }));
trace(client.count({ browser: "chrome" }));` },
  coffeescript: { lang: "coffeescript", code: `{ ReadCookiesClient } = require './read-cookies-client.coffee'
client = new ReadCookiesClient
client.request(url: 'https://api.github.com/user').then (r) -> console.log r.status
client.count(browser: 'chrome').then (r) -> console.log r.total` },
  clojurescript: { lang: "clojure", code: `(require '[read-cookies.client :as rc])
;; node 运行时
(go (println (<! (rc/request {:url "https://api.github.com/user"}))))
(go (println (<! (rc/count-cookies {:browser "chrome"}))))` },
  hy: { lang: "hy", code: `(import read-cookies-client)
(read-cookies-client.request {:url "https://api.github.com/user"})
(read-cookies-client.count {:browser "chrome"})` },
  "smalltalk-pharo": { lang: "smalltalk", code: `client := ReadCookiesClient new.
result := client request: { 'url' -> 'https://api.github.com/user' } asDictionary.
counts := client count: { 'browser' -> 'chrome' } asDictionary.` },
  matlab: { lang: "matlab", code: `result = read_cookies_request(struct('url', 'https://api.github.com/user'));
counts = read_cookies_count(struct('browser', 'chrome'));` },
  wolfram: { lang: "wl", code: `Get["read_cookies_client.wl"]
readCookiesRequest[<|"url" -> "https://api.github.com/user"|>]
readCookiesCount[<|"browser" -> "chrome"|>]` },
  sas: { lang: "sas", code: `filename spec temp;
data _null_; file spec; put '{"browser":"chrome"}'; run;
%read_cookies_count(spec)` },
  abap: { lang: "abap", code: `DATA(body) = read_cookies_client=>request(
    iv_spec = '{"url":"https://api.github.com/user"}' ).
DATA(counts) = read_cookies_client=>count( '{"browser":"chrome"}' ).` },
  plsql: { lang: "sql", code: `SELECT read_cookies_request('{"url":"https://api.github.com/user"}') FROM dual;
SELECT read_cookies_count('{"browser":"chrome"}') FROM dual;` },
  tsql: { lang: "sql", code: `-- 直接执行脚本，或：
EXEC sp_invoke_external_rest_endpoint
    @url = N'http://127.0.0.1:7666/v1/cookies/count',
    @method = 'POST',
    @payload = N'{"browser":"chrome"}',
    @headers = N'{"content-type":"application/json","authorization":"Bearer <token>"}',
    @response = @response OUTPUT;` },
  "excel-vba": { lang: "vba", code: `result = ReadCookiesRequest("{""url"":""https://api.github.com/user""}")
counts = ReadCookiesCount("{""browser"":""chrome""}")` },
  vb6: { lang: "vb", code: `result = ReadCookiesRequest("{""url"":""https://api.github.com/user""}")
counts = ReadCookiesCount("{""browser"":""chrome""}")` },
  vbscript: { lang: "vbscript", code: `' cscript //nologo read_cookies_client.vbs（脚本自带两个演示调用）
' 库内函数：
body = RcPost("/v1/request", "{""url"":""https://api.github.com/user""}")` },
  "jscript-wsh": { lang: "javascript", code: `// cscript //nologo read_cookies_client.js（脚本自带演示调用）
var body = rcPost("/v1/request", '{"url":"https://api.github.com/user"}');` },
  autohotkey: { lang: "autohotkey", code: `body := ReadCookiesRequest("{""url"":""https://api.github.com/user""}")
counts := ReadCookiesCount("{""browser"":""chrome""}")` },
  autoit: { lang: "autoit", code: `Local $body = ReadCookiesRequest('{"url":"https://api.github.com/user"}')
Local $counts = ReadCookiesCount('{"browser":"chrome"}')` },
  applescript: { lang: "applescript", code: `-- 保存为 .applescript 后 osascript 运行；或把 handler 复制到你的脚本
on readCookiesCount(specJSON)
    return do shell script "curl -s -X POST 'http://127.0.0.1:7666/v1/cookies/count' -H 'authorization: Bearer ' & (do shell script \\"cat ~/.read-cookies/token\\") & \\" --data-binary '\\" & specJSON & \\"'\\""
end readCookiesCount

set counts to readCookiesCount("{\\"browser\\":\\"chrome\\"}") of me` },
  jxa: { lang: "javascript", code: `// osascript -l JavaScript read_cookies_client.js（脚本自带演示调用）
rcPost("/v1/cookies/count", JSON.stringify({ browser: "chrome" }));` },
  nushell: { lang: "nu", code: `use read_cookies_client.nu

read-cookies request {url: "https://api.github.com/user"}
read-cookies count {browser: "chrome"}` },
  ballerina: { lang: "ballerina", code: `Client client = check new;
json result = check client.request({url: "https://api.github.com/user"});
json counts = check client.count({browser: "chrome"});` },
  gdscript: { lang: "gdscript", code: `# 挂到场景节点后：
var result: Dictionary = await request({"url": "https://api.github.com/user"})
var counts: Dictionary = await count({"browser": "chrome"})` },
  luau: { lang: "lua", code: `local ReadCookiesClient = require(game.ReplicatedStorage.ReadCookiesClient)
local client = ReadCookiesClient.new(token = "<token>")
local result = client:request({ url = "https://api.github.com/user" })` },
  gml: { lang: "gml", code: `var request_id = read_cookies_request('{"url":"https://api.github.com/user"}');
var count_id = read_cookies_count('{"browser":"chrome"}');
-- 响应在 Async - HTTP 事件中处理` },
  rebol: { lang: "rebol", code: `do %read_cookies_client.r
print read-cookies-request {"url":"https://api.github.com/user"}
print read-cookies-count` },
  "powerquery-m": { lang: "m", code: `// 文档入口即为 Count 调用；把 ReadCookiesToken 命名区域放入工作簿后刷新
let
    Source = Count([browser = "chrome"])
in
    Source` },
  apex: { lang: "java", code: `String body = ReadCookiesClient.request('{"url":"https://api.github.com/user"}');
String counts = ReadCookiesClient.count('{"browser":"chrome"}');` },
  suitescript: { lang: "javascript", code: `define(['./read_cookies_client.js'], function(sdk) {
    var result = sdk.request({ url: "https://api.github.com/user" });
    var counts = sdk.count({ browser: "chrome" });
});` },
  "4d": { lang: "4d", code: `$result := read_cookies_request("{\"url\":\"https://api.github.com/user\"}")
$counts := read_cookies_count("{\"browser\":\"chrome\"}")` },
  bash: { lang: "bash", code: `TOKEN=$(cat ~/.read-cookies/token)
BASE=http://127.0.0.1:7666

# 代理请求（Cookie 在 daemon 侧注入，只返回响应）
curl -s -X POST $BASE/v1/request -H "authorization: Bearer $TOKEN" \\
  -H "content-type: application/json" --data-binary '{"url":"https://api.github.com/user"}'

# 只查数量
curl -s -X POST $BASE/v1/cookies/count -H "authorization: Bearer $TOKEN" \\
  -H "content-type: application/json" --data-binary '{"browser":"chrome"}'` },
  zsh: { lang: "zsh", code: `source read_cookies_client.zsh
read-cookies-request '{"url":"https://api.github.com/user"}'
read-cookies-count '{"browser":"chrome"}'` },
  fish: { lang: "fish", code: `source read_cookies_client.fish
read_cookies_request '{"url":"https://api.github.com/user"}'
read_cookies_count '{"browser":"chrome"}'` },
  ksh: { lang: "ksh", code: `. ./read_cookies_client.ksh
read_cookies_request '{"url":"https://api.github.com/user"}'
read_cookies_count '{"browser":"chrome"}'` },
  tcsh: { lang: "tcsh", code: `source read_cookies_client.csh
read_cookies_request '{"url":"https://api.github.com/user"}'
read_cookies_count '{"browser":"chrome"}'` },
  "dos-batch": { lang: "batch", code: `call read_cookies_client.bat count "{\"browser\":\"chrome\"}"
call read_cookies_client.bat request "{\"url\":\"https://api.github.com/user\"}"` },
  xonsh: { lang: "xonsh", code: `from read_cookies_client import read_cookies_request, read_cookies_count
read_cookies_request('{"url": "https://api.github.com/user"}')
read_cookies_count('{"browser": "chrome"}')` },
  gawk: { lang: "awk", code: `# 只查数量
gawk -f read_cookies_client.awk -v cmd=count -v spec='{"browser":"chrome"}'
# 代理请求
gawk -f read_cookies_client.awk -v cmd=request -v spec='{"url":"https://api.github.com/user"}'` },
  make: { lang: "make", code: `make -f ReadCookiesClient.mk count
make -f ReadCookiesClient.mk request SPEC='{"url":"https://api.github.com/user"}'` },
  cmake: { lang: "cmake", code: `cmake -DENDPOINT=/v1/cookies/count -DSPEC={"browser":"chrome"} -P ReadCookiesClient.cmake
cmake -DENDPOINT=/v1/request -DSPEC={"url":"https://api.github.com/user"} -P ReadCookiesClient.cmake` },
  nix: { lang: "nix", code: `nix shell nixpkgs#curl -c curl -s -X POST http://127.0.0.1:7666/v1/cookies/count \\
  -H "content-type: application/json" \\
  -H "authorization: Bearer $(cat ~/.read-cookies/token)" \\
  --data-binary '{"browser":"chrome"}'` },
  octave: { lang: "octave", code: `result = read_cookies_request('{"url":"https://api.github.com/user"}');
counts = read_cookies_count('{"browser":"chrome"}');` },
  scilab: { lang: "scilab", code: `exec('read_cookies_client.sce', -1);
result = read_cookies_request('{"url":"https://api.github.com/user"}');
counts = read_cookies_count('{"browser":"chrome"}');` },
  stata: { lang: "stata", code: `do read_cookies_client.do
read_cookies_count` },
  raku: { lang: "raku", code: `use lib '.'; use ReadCookiesClient;   # 文件需命名 ReadCookiesClient.rakumod 或直接内联
my $c = ReadCookiesClient.new;
say $c.request('{"url":"https://api.github.com/user"}');
say $c.count('{"browser":"chrome"}');` },
  red: { lang: "red", code: `do %read_cookies_client.red
print read-cookies-request {"url":"https://api.github.com/user"}
print read-cookies-count` },
};

Object.assign(USAGE, {
  r: { lang: "r", code: `source("read_cookies_client.R")
client <- ReadCookiesClient()
client$request(list(url = "https://api.github.com/user"))
client$count(list(browser = "chrome"))` },
  julia: { lang: "julia", code: `include("read_cookies_client.jl")
using .ReadCookiesClient
ReadCookiesClient.request(Dict("url" => "https://api.github.com/user"))
ReadCookiesClient.count(Dict("browser" => "chrome"))` },
  lua: { lang: "lua", code: `local ReadCookiesClient = require("read_cookies_client")
local c = ReadCookiesClient.new()
print(c:request({ url = "https://api.github.com/user" }))
print(c:count({ browser = "chrome" }))` },
  d: { lang: "d", code: `// 编译运行（自带 main，演示 count）
dmd read_cookies_client.d -of=rcc && ./rcc

// 作为库：
auto c = ReadCookiesClient();
writeln(c.request(\`{"url":"https://api.github.com/user"}\`));
writeln(c.count(\`{"browser":"chrome"}\`));` },
  c: { lang: "c", code: `/* 编译运行（自带 main，依次演示 /v1/request 与 /v1/cookies/count） */
cc read_cookies_client.c -o rcc && ./rcc

/* 作为库：调用 post("/v1/request", "{\\"url\\":...\}") */` },
  cpp: { lang: "cpp", code: `// 编译运行（自带 main，演示 count）
g++ -std=c++17 read_cookies_client.cpp -o rcc && ./rcc

// 作为库：
ReadCookiesClient client;
std::string body = client.request("{\\"url\\":\\"https://api.github.com/user\\"}");
std::string counts = client.count();` },
  rust: { lang: "rust", code: `// 编译运行（自带 main，演示 count）
rustc --edition 2021 read_cookies_client.rs -o rcc && ./rcc

// 作为库：
let client = ReadCookiesClient::new();
let body = client.request(r#"{"url":"https://api.github.com/user"}"#);
let counts = client.count(r#"{"browser":"chrome"}"#);` },
  haskell: { lang: "haskell", code: `-- 编译运行（自带 main，演示 count）
ghc ReadCookiesClient.hs -o rcc && ./rcc

-- 作为库：
c <- newClient
body <- request c "{\\"url\\":\\"https://api.github.com/user\\"}"
counts <- count c "{\\"browser\\":\\"chrome\\"}"` },
  ocaml: { lang: "ocaml", code: `(* 直接以脚本运行（自带演示 main） *)
ocaml read_cookies_client.ml

(* 作为库： *)
let body = request "{\\"url\\":\\"https://api.github.com/user\\"}" in
let counts = count "{\\"browser\\":\\"chrome\\"}" in` },
  commonlisp: { lang: "common-lisp", code: `(load "read-cookies-client.lisp")
(defparameter *client* (new-client))
(request *client* "{\\"url\\":\\"https://api.github.com/user\\"}")
(count-cookies *client* "{\\"browser\\":\\"chrome\\"}")` },
  "chicken-scheme": { lang: "scheme", code: `(import (chicken process-context))
(load "read-cookies-client.scm")
(request "{\\"url\\":\\"https://api.github.com/user\\"}")
(count "{\\"browser\\":\\"chrome\\"}")` },
  "chez-scheme": { lang: "scheme", code: `(load "read-cookies-client.ss")
(request "{\\"url\\":\\"https://api.github.com/user\\"}")
(count "{\\"browser\\":\\"chrome\\"}")` },
  "gambit-scheme": { lang: "scheme", code: `(load "read-cookies-client.scm")
(request "{\\"url\\":\\"https://api.github.com/user\\"}")
(count "{\\"browser\\":\\"chrome\\"}")` },
  factor: { lang: "factor", code: `USING: read-cookies.client

"{\\"url\\":\\"https://api.github.com/user\\"}" request
"{\\"browser\\":\\"chrome\\"}" count` },
  forth: { lang: "forth", code: `\\ 直接以脚本运行（自带演示）
gforth read_cookies_client.fs

\\ 作为库：
s" {\\"browser\\":\\"chrome\\"}" count` },
  prolog: { lang: "prolog", code: `?- [read_cookies_client].
?- request('{"url":"https://api.github.com/user"}', Body).
?- count('{"browser":"chrome"}', Response).` },
  rexx: { lang: "rexx", code: `/* 直接运行（自带演示调用） */
rexx read_cookies_client.rex` },
  icon: { lang: "icon", code: `# 直接运行（自带 main 演示 count）
icont read_cookies_client.icn -o rcc && ./rcc` },
  newlisp: { lang: "newlisp", code: `(load "read_cookies_client.lsp")
(println (request "{\\"url\\":\\"https://api.github.com/user\\"}"))
(println (count "{\\"browser\\":\\"chrome\\"}"))` },
  io: { lang: "io", code: `doFile("read_cookies_client.io")` },
  vala: { lang: "vala", code: `// 编译运行（自带 main，演示 count）
valac --pkg gio-2.0 read_cookies_client.vala -o rcc && ./rcc` },
  eiffel: { lang: "eiffel", code: `// 编译运行（make 直接演示 count）` },
  fortran: { lang: "fortran", code: `! 编译运行（自带 program，演示两个端点）
gfortran read_cookies_client.f90 -o rcc && ./rcc` },
  ada: { lang: "ada", code: `-- 编译运行（自带 main，演示两个端点）
gnatmake read_cookies_client.adb -o rcc && ./rcc` },
  cobol: { lang: "cobol", code: `*> 编译运行（自带 MAIN-PARA，演示两个端点）
cobc -x read_cookies_client.cbl && ./read_cookies_client` },
  freebasic: { lang: "basic", code: `' 编译运行（自带演示调用）
fbc read_cookies_client.bas && ./read_cookies_client` },
  pony: { lang: "pony", code: `// Main actor 演示 /v1/request；作为库：
// ReadCookiesClient.create(env).request("{\\"url\\":\\"...\\"}")` },
  wren: { lang: "wren", code: `// wren-cli 运行（自带演示）
wren_cli read_cookies_client.wren

// 作为库：
ReadCookiesClient.request("{\\"url\\":\\"...\\"}")
ReadCookiesClient.count("{\\"browser\\":\\"chrome\\"}")` },
  janet: { lang: "janet", code: `(import ./read_cookies_client)
(read_cookies_client/request "{\\"url\\":\\"https://api.github.com/user\\"}")
(read_cookies_client/count "{\\"browser\\":\\"chrome\\"}")` },
  fennel: { lang: "fennel", code: `(local rc (require :read_cookies_client))
(rc:request "{\\"url\\":\\"https://api.github.com/user\\"}")
(rc:count "{\\"browser\\":\\"chrome\\"}")` },
});

const SPEC_TABLE = `| 字段 | 类型 | 说明 |
|---|---|---|
| \`url\` | string | **必填**，目标 URL（http/https） |
| \`method\` | string | 任意动词（GET/POST/PUT/PATCH/DELETE/HEAD、WebDAV 均可），默认 GET |
| \`headers\` | object | 附加请求头（\`cookie\`/\`host\`/\`content-length\` 由工具接管） |
| \`headersList\` | [string,string][] | 保序可重复的请求头数组形式 |
| \`params\` | object / 数组对 | 追加到 URL 的查询参数（自动编码） |
| \`body\` | string | 文本请求体 |
| \`bodyBase64\` | string | 二进制请求体（与 \`body\` 同时给出时优先） |
| \`browser\` | string | Cookie 来源：chrome/edge/brave/arc/opera/vivaldi/chromium/firefox/safari 或 all（默认） |
| \`profiles\` | string[] | profile 目录过滤（如 ["Default"]） |
| \`includeExpired\` | boolean | 是否注入已过期 Cookie（默认否） |
| \`followRedirects\` | boolean | 跟随重定向并逐跳重新注入（默认 false，3xx 原样返回） |
| \`maxRedirects\` / \`timeoutMs\` | number | 重定向上限（5）/ 超时（30000） |`;

function renderDoc(lang) {
  const usage = USAGE[lang.id];
  if (!usage) return null;
  const status = lang.verified
    ? "✅ 已在真实 daemon 上运行验证"
    : "🔎 结构经 lint 校验（本机未装该语言运行时）";
  const transport = lang.transport === B_TRANSPORT ? "curl 子进程（macOS 自带 curl）" : "语言标准库 HTTP（原生）";
  return `# read-cookies SDK — ${lang.name}

用 ${lang.name} 调用本机 read-cookies daemon，复用浏览器登录态发请求。**Cookie 只在 daemon 内注入，不会出现在调用方拿到的响应里。**

- 传输方式：${transport}
- 依赖：零（仅标准库${lang.transport === B_TRANSPORT ? " + macOS 自带 curl" : ""}）
- 状态：${status}
- 完整 API 契约：[docs/api.md](../../docs/api.md)（本页是 ${lang.name} 速查）

## 前置条件

1. 启动 daemon（在 skill 目录）：

\`\`\`bash
node src/cli.ts serve        # 127.0.0.1:7666，token 自动写入 ~/.read-cookies/token
\`\`\`

2. 客户端按以下顺序取 token：\`READ_COOKIES_TOKEN\` 环境变量 → \`READ_COOKIES_TOKEN_FILE\` → \`~/.read-cookies/token\`。daemon 地址可用 \`READ_COOKIES_BASE_URL\` 覆盖（个别客户端见文件头注释）。

3. 首次解密 Chromium 系浏览器 Cookie 时屏幕会弹**钥匙串授权框**，请点"始终允许"（之后缓存，不再弹）。

## 快速开始

\`\`\`${usage.lang}
${usage.code}
\`\`\`

## API

- **request(spec)** → \`POST /v1/request\`：代理一次 HTTP 请求，自动注入与目标域名匹配的本机浏览器 Cookie，返回仅含响应（status/headers/body/cookiesInjected 元数据）。
- **count(spec)** → \`POST /v1/cookies/count\`：只返回 Cookie 数量（不解密、不弹钥匙串、无名称/值）。

### request 的 spec 字段

${SPEC_TABLE}

## 安全说明

- Cookie 值只存在于 daemon 进程内存：注入按域名严格作用域（host-only 不发子域、secure 不发 http），重定向逐跳重注入，跨域丢弃 \`authorization\`；
- 上游 \`Set-Cookie\` 被剥离（只报数量）；任何接口都不返回 Cookie 名/值；
- daemon 只监听 127.0.0.1，所有业务接口需要 Bearer token。

## curl 等价示例

任何语言拿到 token 后都可以先用 curl 验证 daemon 行为，再对照调试自己的客户端：

\`\`\`bash
BASE=http://127.0.0.1:7666
TOKEN=$(cat ~/.read-cookies/token)

# 代理请求（Cookie 在 daemon 内注入，响应里没有 Cookie）
curl -s -X POST $BASE/v1/request \
  -H "authorization: Bearer $TOKEN" \
  -H "content-type: application/json" \
  -d '{"url":"https://api.github.com/user"}'

# 只查数量（不解密、不触发钥匙串）
curl -s -X POST $BASE/v1/cookies/count \
  -H "authorization: Bearer $TOKEN" \
  -H "content-type: application/json" \
  -d '{"browser":"chrome","domain":"github.com"}'
\`\`\`

## 错误码

| 状态码 | 含义 | 常见原因与处理 |
|---|---|---|
| 400 | 请求体非法 | JSON 解析失败、缺 \`url\`、请求头值含 CR/LF（头注入防护） |
| 401 | 鉴权失败 | token 缺失/错误——对齐 \`READ_COOKIES_TOKEN*\` 与 daemon 的 token 文件 |
| 403 | 策略拒绝 / 预算耗尽 | \`policy.json\` 不允许该域名；作用域 token 超出 \`--domains\` 范围；\`--max-requests\` 预算用完（\`usage.json\`） |
| 404 | 路由不存在 | 检查方法与路径（只有 /health、/v1/request、/v1/cookies/count、/v1/check、/v1/metrics） |
| 429 | 限速 | 该 token 的 \`--rate-limit\`（次/分钟）超了，等窗口滑过 |
| 502 | 上游失败 | 目标不可达、超时、重定向超限、**https→http 降级被拦截** |
| 503 | busy | daemon 并发上限（默认 8）已满，稍后重试 |

## 排错

| 现象 | 处理 |
|---|---|
| 401 missing bearer token | daemon 启动时打印的 token 文件与客户端读取的不一致，检查 \`READ_COOKIES_TOKEN*\` 环境变量 |
| 502 + timeout | 目标站点不可达，或钥匙串弹窗 30 秒未点（先单独跑一次 \`node src/cli.ts cookies --browser chrome --count\` 触发授权） |
| cookiesInjected 为空 | 该域名在所选浏览器无有效 Cookie；用 \`count\` 端点确认 |
| Safari 没有数据 | 给宿主终端"完全磁盘访问权限" |
`;
}

function main() {
  const check = process.argv.includes("--check");
  const missing = [];
  for (const lang of LANGS) {
    const docPath = join(SDK_DIR, dirname(lang.file), "README.md");
    if (check) {
      // content-level freshness: existence alone lets a stale README pass
      const doc = renderDoc(lang);
      if (doc === null) continue;
      let current = null;
      try { current = readFileSync(docPath, "utf8"); } catch { /* missing */ }
      if (current !== doc) missing.push(`${lang.id}: ${docPath} is stale (regenerate with gen-docs.mjs)`);
      continue;
    }
    const doc = renderDoc(lang);
    if (doc === null) {
      missing.push(`${lang.id}: no USAGE entry in gen-docs.mjs`);
      continue;
    }
    writeFileSync(docPath, doc);
  }
  if (missing.length > 0) {
    for (const m of missing) console.error("GEN-DOCS:", m);
    process.exit(1);
  }
  console.log(`gen-docs: ${check ? "check OK" : "generated"} docs for ${LANGS.length} languages`);
}

main();
