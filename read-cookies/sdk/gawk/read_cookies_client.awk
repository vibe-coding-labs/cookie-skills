#!/usr/bin/env gawk -f
# read-cookies SDK for GNU awk (gawk TCP /inet — the daemon is plain http on loopback).
# Daemon: node src/cli.ts serve — docs: read-cookies/docs/api.md
#
# Usage: gawk -f read_cookies_client.awk -v cmd=count -v spec='{"browser":"chrome"}'
function post(path, spec,    token, file, line, full, service) {
    token = ENVIRON["READ_COOKIES_TOKEN"]
    if (token == "") {
        file = ENVIRON["READ_COOKIES_TOKEN_FILE"]
        if (file == "") file = ENVIRON["HOME"] "/.read-cookies/token"
        getline token < file
        close(file)
    }
    service = "/inet/tcp/0/127.0.0.1/7666"
    full = path
    print "POST " full " HTTP/1.1" |& service
    print "Host: 127.0.0.1" |& service
    print "content-type: application/json" |& service
    print "authorization: Bearer " token |& service
    print "content-length: " length(spec) |& service
    print "connection: close" |& service
    print "" |& service
    print spec |& service
    while ((service |& getline line) > 0) print line
    close(service)
}
BEGIN {
    if (cmd == "request") post("/v1/request", spec)      # cookies injected server-side
    else post("/v1/cookies/count", spec)                 # counts only, no values
}
