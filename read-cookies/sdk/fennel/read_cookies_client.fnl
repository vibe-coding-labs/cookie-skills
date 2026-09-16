;; read-cookies SDK for Fennel (on Lua — io.popen + system curl).
;; Daemon: node src/cli.ts serve — docs: read-cookies/docs/api.md
(fn read-token []
  (or (os.getenv "READ_COOKIES_TOKEN")
      (let [f (assert (io.open (or (os.getenv "READ_COOKIES_TOKEN_FILE")
                                   (.. (os.getenv "HOME") "/.read-cookies/token")) "r"))
            s (f:read "*a")]
        (f:close)
        ((s:gsub "^%s+" "") :gsub "%s+$" ""))))

(fn post [path spec-json]
  (let [handle (assert (io.popen
                         (.. "curl -s -X POST 'http://127.0.0.1:7666" path "'"
                             " -H 'content-type: application/json'"
                             " -H 'authorization: Bearer " (read-token) "'"
                             " --data-binary '" spec-json "'")))
        out (handle:read "*a")]
    (handle:close)
    out))

;; Proxy an HTTP request with matching browser cookies injected server-side.
{: request (fn [_ spec] (post "/v1/request" spec))
 ;; Cookie counts only (never names/values).
 : count (fn [_ spec] (post "/v1/cookies/count" (or spec "{}")))}
