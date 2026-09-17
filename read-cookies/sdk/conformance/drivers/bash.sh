#!/usr/bin/env bash
# Conformance driver: bash + curl. Env: BASE, TOKEN, UPSTREAM, CASES_FILE.
# Each client case is executed as its curl equivalent; assertions via grep.
set -u
BASE="${BASE:?}"; TOKEN="${TOKEN:?}"; UP="${UPSTREAM:?}"
fails=0

req() { # $1=url $2=extra-curl-args...
  curl -s -X POST "$BASE/v1/request" -H "authorization: Bearer $TOKEN" \
    -H "content-type: application/json" "$@" ; echo
}

# request-json-body
out=$(req -d '{"url":"'"$UP"'/echo","method":"POST","headers":{"content-type":"application/json"},"body":"{\"ping\":1}"}')
grep -q '"status": *200\|"status":200' <<<"$out" && echo "PASS request-json-body" || { echo "FAIL request-json-body"; fails=$((fails+1)); }

# count-domain
out=$(curl -s -X POST "$BASE/v1/cookies/count" -H "authorization: Bearer $TOKEN" \
  -H "content-type: application/json" -d '{"browser":"chrome","domain":"127.0.0.1"}')
grep -q '"total"' <<<"$out" && echo "PASS count-domain" || { echo "FAIL count-domain"; fails=$((fails+1)); }

# redirect-follow-3
out=$(req -d '{"url":"'"$UP"'/redirect/3","followRedirects":true}')
grep -q '"status": *200\|"status":200' <<<"$out" && grep -q '"redirectChain"' <<<"$out" \
  && echo "PASS redirect-follow-3" || { echo "FAIL redirect-follow-3"; fails=$((fails+1)); }

# redirect-no-follow
out=$(req -d '{"url":"'"$UP"'/redirect/2"}')
grep -q '"status": *302\|"status":302' <<<"$out" && echo "PASS redirect-no-follow" \
  || { echo "FAIL redirect-no-follow"; fails=$((fails+1)); }

# scrub-echo-default
out=$(req -d '{"url":"'"$UP"'/echo"}')
if grep -q "CONFORMANCE_SECRET_do_not_leak" <<<"$out"; then echo "FAIL scrub-echo-default"; fails=$((fails+1));
else echo "PASS scrub-echo-default"; fi

# scrub-off-byte-faithful
out=$(req -d '{"url":"'"$UP"'/echo","scrubSecrets":false}')
grep -q "CONFORMANCE_SECRET_do_not_leak" <<<"$out" && echo "PASS scrub-off-byte-faithful" \
  || { echo "FAIL scrub-off-byte-faithful"; fails=$((fails+1)); }

# webdav-verb-propfind
out=$(req -d '{"url":"'"$UP"'/propfind","method":"PROPFIND"}')
grep -q '"status": *207\|"status":207' <<<"$out" && echo "PASS webdav-verb-propfind" \
  || { echo "FAIL webdav-verb-propfind"; fails=$((fails+1)); }

# query-params
out=$(req -d '{"url":"'"$UP"'/echo","params":{"q":"a b"}}')
grep -q '"status": *200\|"status":200' <<<"$out" && echo "PASS query-params" \
  || { echo "FAIL query-params"; fails=$((fails+1)); }

# protocol cases
code=$(curl -s -o /dev/null -w '%{http_code}' -X POST "$BASE/v1/request" -H "content-type: application/json" -d '{}')
[ "$code" = 401 ] && echo "PASS protocol-401-no-token" || { echo "FAIL protocol-401-no-token"; fails=$((fails+1)); }
code=$(curl -s -o /dev/null -w '%{http_code}' -X POST "$BASE/v1/request" -H "authorization: Bearer wrong" -H "content-type: application/json" -d '{}')
[ "$code" = 401 ] && echo "PASS protocol-401-bad-token" || { echo "FAIL protocol-401-bad-token"; fails=$((fails+1)); }
code=$(curl -s -o /dev/null -w '%{http_code}' "$BASE/v1/nope" -H "authorization: Bearer $TOKEN")
[ "$code" = 404 ] && echo "PASS protocol-404-unknown-route" || { echo "FAIL protocol-404-unknown-route"; fails=$((fails+1)); }
code=$(curl -s -o /dev/null -w '%{http_code}' -X POST "$BASE/v1/request" -H "authorization: Bearer $TOKEN" -H "content-type: application/json" -d '{not json')
[ "$code" = 400 ] && echo "PASS protocol-400-bad-json" || { echo "FAIL protocol-400-bad-json"; fails=$((fails+1)); }
code=$(curl -s -o /dev/null -w '%{http_code}' -X POST "$BASE/v1/request" -H "authorization: Bearer $TOKEN" -H "content-type: application/json" -d '{"url":"http://127.0.0.1:1/x","timeoutMs":500}')
[ "$code" = 502 ] && echo "PASS protocol-502-unreachable" || { echo "FAIL protocol-502-unreachable"; fails=$((fails+1)); }
code=$(curl -s -o /dev/null -w '%{http_code}' "$BASE/health")
[ "$code" = 200 ] && echo "PASS protocol-health-no-auth" || { echo "FAIL protocol-health-no-auth"; fails=$((fails+1)); }
code=$(curl -s -o /dev/null -w '%{http_code}' "$BASE/v1/metrics")
[ "$code" = 403 ] && echo "PASS protocol-metrics-admin-only" || { echo "FAIL protocol-metrics-admin-only"; fails=$((fails+1)); }

exit $((fails > 0 ? 1 : 0))
