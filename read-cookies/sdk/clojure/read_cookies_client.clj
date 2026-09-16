;; read-cookies SDK for Clojure (JVM stdlib only).
;; Daemon: node src/cli.ts serve — docs: read-cookies/docs/api.md
;;
;;   (def c (read-cookies.client/->client))
;;   (read-cookies.client/request c {:url "https://api.github.com/user"})
(ns read-cookies.client
  (:import (java.net URI http HttpClient HttpRequest HttpRequest$BodyPublishers HttpResponse$BodyHandlers)
           (java.nio.file Files Path)))

(defn ->client
  ([] (->client "http://127.0.0.1:7666"
                (or (System/getenv "READ_COOKIES_TOKEN")
                    (str (Files/readString (Path/of (or (System/getenv "READ_COOKIES_TOKEN_FILE")
                                                        (str (System/getProperty "user.home") "/.read-cookies/token"))
                                                   (make-array String 0)))
                         ""))))
  ([base token] {:base base :token token}))

(defn- json-str [v]
  (cond
    (map? v) (str "{" (clojure.string/join "," (map (fn [[k val]] (str (json-str (name k)) ":" (json-str val))) v)) "}")
    (or (number? v) (boolean? v)) (str v)
    :else (-> (str v) (clojure.string/replace "\\" "\\\\") (clojure.string/replace "\"" "\\\""))))

(defn- post [{:keys [base token]} path payload]
  (let [http (HttpClient/newHttpClient)
        req  (-> (HttpRequest/newBuilder (URI/create (str base path)))
                 (.header "content-type" "application/json")
                 (.header "authorization" (str "Bearer " token))
                 (.POST (HttpRequest$BodyPublishers/ofString (json-str payload)))
                 (.build))
        res  (.body (.send http req HttpResponse$BodyHandlers/ofString))]
    res))

(defn request [client spec] (post client "/v1/request" spec))
(defn count-cookies ([client] (count-cookies client {})) ([client spec] (post client "/v1/cookies/count" spec)))
