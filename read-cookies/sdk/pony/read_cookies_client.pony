// read-cookies SDK for Pony (Process actor + system curl; stdlib has no HTTP client).
// Daemon: node src/cli.ts serve — docs: read-cookies/docs/api.md
use "process"
use "files"

actor ReadCookiesClient
  let _auth: AmbientAuth
  let _env: Env

  new create(env: Env) =>
    _auth = try env.root as AmbientAuth else error end
    _env = env

  // Proxy an HTTP request with matching browser cookies injected server-side.
  fun ref request(spec_json: String) =>
    _post("/v1/request", spec_json)

  // Cookie counts only (never names/values).
  fun ref count(spec_json: String = "{}") =>
    _post("/v1/cookies/count", spec_json)

  fun ref _post(path: String, spec_json: String) =>
    let token = try
      let file = File(FilePath(_auth, ".read-cookies/token"))
      String.from_array(file.read(0, 4096)).trim()
    else
      ""
    end
    let notify: ProcessNotify iso = ProcessClient(_env) iso
    let cmd = "curl -s -X POST http://127.0.0.1:7666" + path +
      " -H 'content-type: application/json'" +
      " -H 'authorization: Bearer " + token + "'" +
      " --data-binary '" + spec_json + "'"
    try Process(_auth, consume notify, cmd) end

actor ProcessClient is ProcessNotify
  let _env: Env
  new create(env: Env) => _env = env
  fun ref stdout(data: Array[U8] iso) => _env.out.print(String.from_array(consume data))
  fun ref stderr(data: Array[U8] iso) => _env.err.print(String.from_array(consume data))
  fun ref failed(process: ProcessMonitor) => _env.err.print("read-cookies: curl failed")
