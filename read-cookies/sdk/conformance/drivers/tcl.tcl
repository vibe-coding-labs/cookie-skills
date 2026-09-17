# Conformance driver: tcl SDK (count coverage; other cases -> SKIP).
set script_dir [file dirname [info script]]
source [file join $script_dir .. .. tcl read_cookies_client.tcl]
set ::env(READ_COOKIES_TOKEN) $::env(TOKEN)
set ::env(READ_COOKIES_BASE_URL) $::env(BASE)
set client [ReadCookiesClient::new]
set fails 0

# count-domain
set r [ReadCookiesClient::count $client {browser chrome domain 127.0.0.1}]
if {[regexp {"total": *(-?\d+)} $r -> total]} {
    puts "PASS count-domain"
} else {
    puts "FAIL count-domain no total in response"
    incr fails
}

# the remaining client cases need JSON parsing this driver does not implement
foreach id {request-json-body redirect-follow-3 redirect-no-follow scrub-echo-default scrub-off-byte-faithful webdav-verb-propfind query-params} {
    puts "SKIP $id (tcl driver covers count only)"
}
exit [expr {$fails > 0 ? 1 : 0}]
