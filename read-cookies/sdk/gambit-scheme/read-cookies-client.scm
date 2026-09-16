;;; read-cookies SDK for Gambit Scheme (shell-command + curl).
;;; Daemon: node src/cli.ts serve — docs: read-cookies/docs/api.md
(define (rc-token)
  (or (getenv "READ_COOKIES_TOKEN")
      (with-input-from-file
          (or (getenv "READ_COOKIES_TOKEN_FILE")
              (string-append (getenv "HOME") "/.read-cookies/token"))
        (lambda () (read-line)))))

(define (rc-post path spec-json)
  (with-output-to-string
    (lambda ()
      (shell-command
        (string-append "curl -s -X POST 'http://127.0.0.1:7666" path "'"
                       " -H 'content-type: application/json'"
                       " -H 'authorization: Bearer " (rc-token) "'"
                       " --data-binary '" spec-json "'")))))

;;; Proxy an HTTP request with matching browser cookies injected server-side.
(define (request spec-json) (rc-post "/v1/request" spec-json))
;;; Cookie counts only (never names/values).
(define (count #!optional (spec-json "{}")) (rc-post "/v1/cookies/count" spec-json))
