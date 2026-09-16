;; read-cookies SDK for ClojureScript (node runtime fetch via js/fetch).
;; Daemon: node src/cli.ts serve — docs: read-cookies/docs/api.md
(ns read-cookies.client
  (:require [cljs.core.async :refer [<! go]]))
(require '[cljs.core.async :refer [<! go]])

(def base (or (.-READ_COOKIES_BASE_URL js/process.env) "http://127.0.0.1:7666"))
(def token (or (.-READ_COOKIES_TOKEN js/process.env)
               (.trim (fs/readFileSync (or (.-READ_COOKIES_TOKEN_FILE js/process.env)
                                           (.join (.-HOME js/process.env) ".read-cookies/token"))
                                       "utf8"))))

(defn- post [path payload]
  (go
    (let [res (<! (js/fetch (str base path)
                            (clj->js {:method "POST"
                                      :headers {"content-type" "application/json"
                                                "authorization" (str "Bearer " token)}
                                      :body (js/JSON.stringify (clj->js payload))})))
          body (.text res)]
      (let [text (<! body)]
        (if (= (.-status res) 200)
          (js/JSON.parse text)
          (throw (ex-info (str "read-cookies API " (.-status res) ": " text) {})))))))

;; Proxy an HTTP request with matching browser cookies injected server-side.
(defn request [spec] (post "/v1/request" spec))
;; Cookie counts only (never names/values).
(defn count-cookies ([] (count-cookies {})) ([spec] (post "/v1/cookies/count" spec)))
