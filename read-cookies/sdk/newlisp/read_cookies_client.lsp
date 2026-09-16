;; read-cookies SDK for newLISP (get-url native HTTP).
;; Daemon: node src/cli.ts serve — docs: read-cookies/docs/api.md
(define (rc-token)
  (or (env "READ_COOKIES_TOKEN")
      (begin
        (set 'f (open (or (env "READ_COOKIES_TOKEN_FILE")
                          (string (env "HOME") "/.read-cookies/token"))))
        (set 's (read-line f))
        (close f)
        s)))

(define (rc-post path spec-json)
  (get-url (string "http://127.0.0.1:7666" path)
           (string spec-json)
           (list (string "authorization: Bearer " (rc-token)))
           "post"))

;; Proxy an HTTP request with matching browser cookies injected server-side.
(define (request spec-json) (rc-post "/v1/request" spec-json))
;; Cookie counts only (never names/values).
(define (count spec-json) (rc-post "/v1/cookies/count" spec-json))

(println (count "{\"browser\":\"chrome\"}"))
