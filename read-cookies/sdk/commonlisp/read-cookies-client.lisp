;;; read-cookies SDK for Common Lisp (uiop:run-program + system curl).
;;; Daemon: node src/cli.ts serve — docs: read-cookies/docs/api.md
(defpackage :read-cookies.client
  (:use :cl)
  (:export :new-client :request :count-cookies))
(in-package :read-cookies.client)

(defun new-client ()
  (let ((token (or (uiop:getenv "READ_COOKIES_TOKEN")
                   (let ((file (or (uiop:getenv "READ_COOKIES_TOKEN_FILE")
                                   (merge-pathnames ".read-cookies/token" (user-homedir-pathname)))))
                     (string-trim '(#\Space #\Newline #\Return) (uiop:read-file-string file))))))
    (list :base (or (uiop:getenv "READ_COOKIES_BASE_URL") "http://127.0.0.1:7666")
          :token token)))

(defun post (client path json-body)
  (uiop:run-program
   (list "curl" "-s" "-X" "POST" (concatenate 'string (getf client :base) path)
         "-H" "content-type: application/json"
         "-H" (concatenate 'string "authorization: Bearer " (getf client :token))
         "--data-binary" json-body)
   :output :string :error-output :interactive))

;;; Proxy an HTTP request with matching browser cookies injected server-side.
(defun request (client spec-json) (post client "/v1/request" spec-json))

;;; Cookie counts only (never names/values).
(defun count-cookies (client &optional (spec-json "{}")) (post client "/v1/cookies/count" spec-json))
