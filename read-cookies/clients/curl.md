# curl — read-cookies local API quick client

The daemon prints its bearer-token file at startup (default `~/.read-cookies/token`).

```bash
TOKEN=$(cat ~/.read-cookies/token)
BASE=http://127.0.0.1:7666

# readiness (no auth needed)
curl -s $BASE/health

# proxy a request with cookies injected server-side (values never returned)
curl -s -X POST $BASE/v1/request \
  -H "authorization: Bearer $TOKEN" \
  -H "content-type: application/json" \
  -d '{"url":"https://api.github.com/user","headers":{"accept":"application/vnd.github+json"}}'

# proxy with a body, following redirects
curl -s -X POST $BASE/v1/request \
  -H "authorization: Bearer $TOKEN" \
  -H "content-type: application/json" \
  -d '{"url":"https://example.com/login","method":"POST","body":"user=a&pass=b","followRedirects":true}'

# cookie counts only (never values, never triggers the Keychain)
curl -s -X POST $BASE/v1/cookies/count \
  -H "authorization: Bearer $TOKEN" \
  -H "content-type: application/json" \
  -d '{"browser":"chrome","domain":"github.com"}'
```

Tip: append `| jq .body -r` to extract just the response body text.
