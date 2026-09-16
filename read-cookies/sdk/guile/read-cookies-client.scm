;;; read-cookies SDK for Guile (stdlib (web client)).
;;; Daemon: node src/cli.ts serve — docs: read-cookies/docs/api.md
;;;
;;;   (define c (make-client))
;;;   (request c '(("url" . "https://api.github.com/user")))
(use-modules (web client) (web response) (json))

(define (make-client)
  (let ((token (or (getenv "READ_COOKIES_TOKEN")
                   (let ((f (open-input-file (or (getenv "READ_COOKIES_TOKEN_FILE")
                                                 (string-append (getenv "HOME") "/.read-cookies/token")))))
                     (let loop ((acc "")) (let ((ch (read-char f))) (if (eof-object? ch) acc (loop (string-append acc (string ch)))))))))) 
    `((base . ,(or (getenv "READ_COOKIES_BASE_URL") "http://127.0.0.1:7666"))
      (token . ,(string-trim-both token)))))

;; Proxy an HTTP request with matching browser cookies injected server-side.
(define (request client spec) (post client "/v1/request" spec))
;; Cookie counts only (never names/values).
(define (count client . spec) (post client "/v1/cookies/count" (if (null? spec) '() (car spec))))

(define (post client path payload)
  (let* ((res (http-post (string-append (cdr (assq 'base client)) path)
                         (scm->json-string payload)
                         #:headers `((authorization . #(bytevector ,(string->utf8 (string-append "Bearer " (cdr (assq 'token client))))))))))
    (let ((code (response-code res)))
      (unless (= code 200) (error "read-cookies API" code)))
    res))
