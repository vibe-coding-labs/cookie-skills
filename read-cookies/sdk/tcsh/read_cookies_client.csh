#!/bin/tcsh
# read-cookies SDK for (t)csh (curl).
# Daemon: node src/cli.ts serve — docs: read-cookies/docs/api.md
if (! $?READ_COOKIES_BASE_URL) setenv READ_COOKIES_BASE_URL "http://127.0.0.1:7666"
if (! $?READ_COOKIES_TOKEN) setenv READ_COOKIES_TOKEN "`cat $HOME/.read-cookies/token`"

# Proxy an HTTP request with matching browser cookies injected server-side.
alias read_cookies_request 'curl -s -X POST $READ_COOKIES_BASE_URL/v1/request -H "content-type: application/json" -H "authorization: Bearer $READ_COOKIES_TOKEN" --data-binary \!^'

# Cookie counts only (never names/values).
alias read_cookies_count 'curl -s -X POST $READ_COOKIES_BASE_URL/v1/cookies/count -H "content-type: application/json" -H "authorization: Bearer $READ_COOKIES_TOKEN" --data-binary \!^'

read_cookies_count '{"browser":"chrome"}'
