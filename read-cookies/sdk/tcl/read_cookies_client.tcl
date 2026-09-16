# read-cookies SDK for Tcl (stdlib http package).
# Daemon: node src/cli.ts serve — docs: read-cookies/docs/api.md
#
#   set c [ReadCookiesClient::new]
#   puts [ReadCookiesClient::request $c {url https://api.github.com/user}]
package require http

namespace eval ReadCookiesClient {
    proc new {} {
        set token $::env(READ_COOKIES_TOKEN)
        if {![info exists token] || $token eq ""} {
            set f [open [expr {[info exists ::env(READ_COOKIES_TOKEN_FILE)] ?
                    $::env(READ_COOKIES_TOKEN_FILE) : "$::env(HOME)/.read-cookies/token"}] r]
            set token [string trim [read $f]]
            close $f
        }
        return [list [expr {[info exists ::env(READ_COOKIES_BASE_URL)] ?
                $::env(READ_COOKIES_BASE_URL) : "http://127.0.0.1:7666"}] $token]
    }
    # Proxy an HTTP request with matching browser cookies injected server-side.
    proc request {client spec} { return [post $client /v1/request $spec] }
    # Cookie counts only (never names/values).
    proc count {client {spec {}}} { return [post $client /v1/cookies/count $spec] }
    proc post {client path spec} {
        lassign $client base token
        set payload [json_encode $spec]
        set r [::http::geturl "$base$path" -query $payload -type application/json \
                -headers [list authorization "Bearer $token"]]
        set body [::http::data $r]
        set code [::http::ncode $r]
        ::http::cleanup $r
        if {$code != 200} { error "read-cookies API $code: $body" }
        return $body
    }
    proc json_encode {dictVal} {
        set parts {}
        dict for {k v} $dictVal {
            if {[string is integer -strict $v] || [string is double -strict $v]} {
                lappend parts "\"$k\":$v"
            } else {
                lappend parts "\"$k\":\"[string map {\\ \\\\ \" \\\"  \n \\n} $v]\""
            }
        }
        return "\{[join $parts ,]\}"
    }
}
