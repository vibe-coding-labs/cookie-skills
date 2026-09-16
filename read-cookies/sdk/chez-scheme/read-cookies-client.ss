;;; read-cookies SDK for Chez Scheme (system + curl).
;;; Daemon: node src/cli.ts serve — docs: read-cookies/docs/api.md
(define (rc-token)
  (or (getenv "READ_COOKIES_TOKEN")
      (let ([p (open-input-file
                 (or (getenv "READ_COOKIES_TOKEN_FILE")
                     (format "~a/.read-cookies/token" (getenv "HOME"))))])
        (let ([s (get-line p)]) (close-input-port p) s))))

(define (rc-post path spec-json)
  (let-values ([(to from pid) (open-process-ports
    (format "curl -s -X POST 'http://127.0.0.1:7666~a' -H 'content-type: application/json' -H 'authorization: Bearer ~a' --data-binary '~a'"
            path (rc-token) spec-json)
    'line)]) 
    (let ([out (get-line from)]) (close-input-port from) out)))

;;; Proxy an HTTP request with matching browser cookies injected server-side.
(define (request spec-json) (rc-post "/v1/request" spec-json))
;;; Cookie counts only (never names/values).
(define (count [spec-json "{}"]) (rc-post "/v1/cookies/count" spec-json))
