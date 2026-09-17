<?php
// Conformance driver: php SDK. Env: BASE, TOKEN, UPSTREAM, CASES_FILE.
require __DIR__ . "/../../php/read_cookies_client.php";

$base = getenv("BASE"); $up = getenv("UPSTREAM");
$cases = json_decode(file_get_contents(getenv("CASES_FILE")), true);
$client = new ReadCookiesClient($base, getenv("TOKEN"));
$fails = 0;

function raw_status($base, $path, $method, $auth) {
    $ctx = stream_context_create(["http" => ["method" => $method, "ignore_errors" => true,
        "header" => $auth ? "authorization: $auth" : ""]]);
    $body = @file_get_contents($base . $path, false, $ctx);
    if ($body === false && !isset($http_response_header[0])) return 0;
    preg_match("/\s(\d{3})\s/", $http_response_header[0] ?? "", $m);
    return (int)($m[1] ?? 0);
}

foreach ($cases["cases"] as $c) {
    $spec = json_decode(str_replace("@up", $up, json_encode($c["spec"])), true);
    $exp = $c["expect"] ?? [];
    $ok = true;
    try {
        if (($c["kind"] ?? "") === "count") {
            $r = $client->count($spec);
            if (!empty($exp["totalIsInteger"])) $ok = $ok && is_int($r["total"]);
        } else {
            if (($c["kind"] ?? "") === "scrub-off") $spec["scrubSecrets"] = false;
            $r = $client->request($spec);
            if (isset($exp["status"])) $ok = $ok && $r["status"] === $exp["status"];
            if (isset($exp["redirectsGte"])) $ok = $ok && count($r["redirectChain"] ?? []) >= $exp["redirectsGte"];
            if (isset($exp["redirects"])) $ok = $ok && count($r["redirectChain"] ?? []) === $exp["redirects"];
            $body = $r["body"] ?? "";
            if (isset($exp["bodyContains"])) $ok = $ok && str_contains($body, str_replace("@secret", $cases["secret"], $exp["bodyContains"]));
            if (!empty($exp["bodyNotContains"])) $ok = $ok && !str_contains($body, $cases["secret"]);
            if (isset($exp["redactedGte"])) $ok = $ok && ($r["redactedOccurrences"] ?? 0) >= $exp["redactedGte"];
            if (isset($exp["urlContains"])) $ok = $ok && str_contains($r["url"] ?? "", $exp["urlContains"]);
        }
        if ($c["id"] === "protocol-401-no-token") $ok = raw_status($base, "/v1/request", "POST", null) === 401;
        if ($c["id"] === "protocol-401-bad-token") $ok = raw_status($base, "/v1/request", "POST", "Bearer wrong") === 401;
    } catch (Throwable $e) {
        echo "FAIL {$c['id']} exception {$e->getMessage()}\n"; $fails++; continue;
    }
    echo $ok ? "PASS {$c['id']}\n" : "FAIL {$c['id']}\n";
    if (!$ok) $fails++;
}
exit($fails ? 1 : 0);
