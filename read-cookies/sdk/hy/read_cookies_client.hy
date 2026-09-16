;; read-cookies SDK for Hy (Lisp on Python — stdlib urllib).
;; Daemon: node src/cli.ts serve — docs: read-cookies/docs/api.md
(import json urllib.request os.path pathlib)

(defn token []
  (or (os.environ.get "READ_COOKIES_TOKEN")
      (with [f (open (os.environ.get "READ_COOKIES_TOKEN_FILE")
                     (os.path.expanduser "~/.read-cookies/token"))]
        (.strip (f.read)))))

(defn base [] (or (os.environ.get "READ_COOKIES_BASE_URL") "http://127.0.0.1:7666"))

(defn post [path payload]
  (setv req (urllib.request.Request
              (+ (base) path)
              :data (json.dumps payload).encode
              :headers {"content-type" "application/json"
                        "authorization" (+ "Bearer " (token))}
              :method "POST"))
  (with [res (urllib.request.urlopen req)]
    (json.loads (res.read))))

;; Proxy an HTTP request with matching browser cookies injected server-side.
(defn request [spec] (post "/v1/request" spec))
;; Cookie counts only (never names/values).
(defn count [&optional [spec {}]] (post "/v1/cookies/count" spec))
