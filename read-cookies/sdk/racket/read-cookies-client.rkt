;; read-cookies SDK for Racket (stdlib net/http).
;; Daemon: node src/cli.ts serve — docs: read-cookies/docs/api.md
;;
;;   (define c (make-client))
;;   (request c (hasheq 'url "https://api.github.com/user"))
#lang racket/base
(require net/http-client json racket/string)

(define (make-client
         #:base-url [base (or (getenv "READ_COOKIES_BASE_URL") "http://127.0.0.1:7666")]
         #:token [token (or (getenv "READ_COOKIES_TOKEN")
                            (string-trim (file->lines
                                          (or (getenv "READ_COOKIES_TOKEN_FILE")
                                              (build-path (find-system-path 'home-dir) ".read-cookies" "token")))
                                         #:repeat? #t))])
  (hasheq 'base base 'token token))

;; Proxy an HTTP request with matching browser cookies injected server-side.
(define (request client spec) (post client "/v1/request" spec))
;; Cookie counts only (never names/values).
(define (count-cookies client [spec (hasheq)]) (post client "/v1/cookies/count" spec))

(define (post client path payload)
  (define-values (status headers body)
    (http-sendrecv (hash-ref client 'base) path
                   #:method #"POST"
                   #:headers (list (string-append "authorization: Bearer " (hash-ref client 'token))
                                   "content-type: application/json")
                   #:data (jsexpr->string payload)))
  (define code (string->number (substring (bytes->string/utf-8 status) 9 12)))
  (unless (= code 200) (error 'read-cookies "API ~a: ~a" code body))
  (read-json (open-input-string (bytes->string/utf-8 body))))
