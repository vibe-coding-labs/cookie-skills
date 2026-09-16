#!/usr/bin/env raku
# read-cookies SDK for Raku (run() + system curl — HTTP modules are ecosystem).
# Daemon: node src/cli.ts serve — docs: read-cookies/docs/api.md
class ReadCookiesClient {
    has Str $.base = %*ENV<READ_COOKIES_BASE_URL> // 'http://127.0.0.1:7666';
    has Str $.token = %*ENV<READ_COOKIES_TOKEN> // .trim with slurp
        (%*ENV<READ_COOKIES_TOKEN_FILE> // "$*HOME/.read-cookies/token");

    # Proxy an HTTP request with matching browser cookies injected server-side.
    method request(Str $spec-json) { self!post('/v1/request', $spec-json) }

    # Cookie counts only (never names/values).
    method count(Str $spec-json = '{}') { self!post('/v1/cookies/count', $spec-json) }

    method !post(Str $path, Str $spec-json) {
        my $proc = run 'curl', '-s', '-X', 'POST', "$.base$path",
            '-H', 'content-type: application/json',
            '-H', "authorization: Bearer $.token",
            '--data-binary', $spec-json, :out;
        $proc.out.slurp
    }
}

say ReadCookiesClient.new.count('{"browser":"chrome"}');
