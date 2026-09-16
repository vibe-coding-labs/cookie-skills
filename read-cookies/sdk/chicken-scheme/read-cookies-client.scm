;;; read-cookies SDK for Chicken Scheme (posix + curl subprocess).
;;; Daemon: node src/cli.ts serve — docs: read-cookies/docs/api.md
(import (chicken io) (chicken string) (chicken process) (chicken process-context))

(define (rc-token)
  (or (get-environment-variable "READ_COOKIES_TOKEN")
      (with-input-from-file
          (or (get-environment-variable "READ_COOKIES_TOKEN_FILE")
              (string-append (get-environment-variable "HOME") "/.read-cookies/token"))
        read-string)))

(define (rc-post path spec-json)
  (with-input-from-pipe
      (sprintf "curl -s -X POST 'http://127.0.0.1:7666~a' -H 'content-type: application/json' -H 'authorization: Bearer ~a' --data-binary '~a'"
               path (rc-token) spec-json)
    read-string))

;;; Proxy an HTTP request with matching browser cookies injected server-side.
(define (request spec-json) (rc-post "/v1/request" spec-json))
;;; Cookie counts only (never names/values).
(define (count #!optional (spec-json "{}")) (rc-post "/v1/cookies/count" spec-json))
