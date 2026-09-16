# read-cookies SDK for GNU Make (curl in recipes).
# Daemon: node src/cli.ts serve — docs: read-cookies/docs/api.md
BASE ?= http://127.0.0.1:7666
TOKEN ?= $(shell cat $$HOME/.read-cookies/token 2>/dev/null)
SPEC  ?= {"browser":"chrome"}

# Proxy an HTTP request with matching browser cookies injected server-side.
request:
	@curl -s -X POST $(BASE)/v1/request -H "content-type: application/json" \
	  -H "authorization: Bearer $(TOKEN)" --data-binary '$(SPEC)'

# Cookie counts only (never names/values).
count:
	@curl -s -X POST $(BASE)/v1/cookies/count -H "content-type: application/json" \
	  -H "authorization: Bearer $(TOKEN)" --data-binary '$(SPEC)'

.PHONY: request count
