#!/usr/bin/env python3
"""
read-cookies client SDK (Python, stdlib only) for the local cookie-proxy daemon.

The daemon (started with `node src/cli.ts serve` from the read-cookies skill)
injects browser cookies server-side; cookie values never appear in responses.
See docs/api.md for the full HTTP contract.

Usage as a library:

    from read_cookies_client import ReadCookiesClient
    client = ReadCookiesClient()                      # token read from default file
    result = client.request({"url": "https://api.github.com/user"})
    print(result["status"], result["body"])

Usage as a CLI:

    python3 read_cookies_client.py request --url https://api.github.com/user
    python3 read_cookies_client.py count --domain github.com
"""
from __future__ import annotations

import argparse
import json
import os
import sys
import urllib.error
import urllib.request
from pathlib import Path
from typing import Any

DEFAULT_BASE_URL = "http://127.0.0.1:7666"
DEFAULT_TOKEN_FILE = Path.home() / ".read-cookies" / "token"


class ReadCookiesClient:
    def __init__(self, base_url: str = DEFAULT_BASE_URL, token: str | None = None, token_file: str | os.PathLike | None = None):
        self.base_url = base_url.rstrip("/")
        if token is not None:
            self.token = token
        else:
            path = Path(token_file) if token_file is not None else DEFAULT_TOKEN_FILE
            self.token = path.read_text(encoding="utf-8").strip()

    def _post(self, path: str, payload: dict[str, Any]) -> dict[str, Any]:
        request = urllib.request.Request(
            f"{self.base_url}{path}",
            data=json.dumps(payload).encode("utf-8"),
            headers={"content-type": "application/json", "authorization": f"Bearer {self.token}"},
            method="POST",
        )
        try:
            with urllib.request.urlopen(request, timeout=120) as response:
                return json.loads(response.read().decode("utf-8"))
        except urllib.error.HTTPError as err:
            body = err.read().decode("utf-8", errors="replace")
            raise RuntimeError(f"read-cookies API {err.code}: {body}") from err

    def request(self, spec: dict[str, Any]) -> dict[str, Any]:
        """Proxy an HTTP request with matching browser cookies injected server-side.

        spec fields (all optional except url):
            url, method, headers, body, browser, profiles, includeExpired,
            followRedirects, maxRedirects, timeoutMs
        Returns: {status, headers, body, bodyBase64, bytes, cookiesInjected, ...}
        Cookie names/values are NOT included.
        """
        return self._post("/v1/request", spec)

    def count(self, browser: str | None = None, domain: str | None = None) -> dict[str, Any]:
        """Return cookie counts only (never names/values, never triggers the Keychain)."""
        payload: dict[str, Any] = {}
        if browser is not None:
            payload["browser"] = browser
        if domain is not None:
            payload["domain"] = domain
        return self._post("/v1/cookies/count", payload)


def main(argv: list[str]) -> int:
    parser = argparse.ArgumentParser(description="read-cookies local API client")
    parser.add_argument("--base-url", default=os.environ.get("READ_COOKIES_BASE_URL", DEFAULT_BASE_URL))
    parser.add_argument("--token", default=os.environ.get("READ_COOKIES_TOKEN"))
    parser.add_argument("--token-file", default=os.environ.get("READ_COOKIES_TOKEN_FILE"))
    sub = parser.add_subparsers(dest="command", required=True)

    p_request = sub.add_parser("request", help="proxy an HTTP request with cookies injected")
    p_request.add_argument("--url", required=True)
    p_request.add_argument("--method", default="GET")
    p_request.add_argument("--body", default=None)
    p_request.add_argument("--browser", default=None)
    p_request.add_argument("--follow", action="store_true")

    p_count = sub.add_parser("count", help="cookie counts (no values)")
    p_count.add_argument("--browser", default=None)
    p_count.add_argument("--domain", default=None)

    args = parser.parse_args(argv)
    client = ReadCookiesClient(base_url=args.base_url, token=args.token, token_file=args.token_file)
    if args.command == "request":
        spec: dict[str, Any] = {"url": args.url, "method": args.method}
        if args.body is not None:
            spec["body"] = args.body
        if args.browser is not None:
            spec["browser"] = args.browser
        if args.follow:
            spec["followRedirects"] = True
        result = client.request(spec)
    else:
        result = client.count(browser=args.browser, domain=args.domain)
    print(json.dumps(result, indent=2, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
