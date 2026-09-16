# read-cookies SDK for Janet (os/execute + system curl; net module has no TLS).
# Daemon: node src/cli.ts serve — docs: read-cookies/docs/api.md

(defn- token []
  (or (os/getenv "READ_COOKIES_TOKEN")
      (string/trim (slurp (or (os/getenv "READ_COOKIES_TOKEN_FILE")
                              (string (os/getenv "HOME") "/.read-cookies/token"))))))

(defn- post [path spec-json]
  (def [out _] (with-dyns [:out stdout]
    (os/execute "curl" ["curl" "-s" "-X" "POST"
                        (string "http://127.0.0.1:7666" path)
                        "-H" "content-type: application/json"
                        "-H" (string "authorization: Bearer " (token))
                        "--data-binary" spec-json] :p)))
  out)

# Proxy an HTTP request with matching browser cookies injected server-side.
(defn request [spec-json] (post "/v1/request" spec-json))
# Cookie counts only (never names/values).
(defn count [&opt spec-json] (post "/v1/cookies/count" (or spec-json "{}")))
