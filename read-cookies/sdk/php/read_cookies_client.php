<?php
// read-cookies SDK for PHP (stream context only — no extensions).
// Daemon: node src/cli.ts serve — docs: read-cookies/docs/api.md
//
//   $c = new ReadCookiesClient();
//   print_r($c->request(['url' => 'https://api.github.com/user']));
class ReadCookiesClient {
    private string $base;
    private string $token;

    public function __construct(?string $baseUrl = null, ?string $token = null) {
        $this->base = rtrim($baseUrl ?? getenv('READ_COOKIES_BASE_URL') ?: 'http://127.0.0.1:7666', '/');
        $this->token = $token ?? getenv('READ_COOKIES_TOKEN') ?: trim(
            file_get_contents(getenv('READ_COOKIES_TOKEN_FILE') ?: getenv('HOME') . '/.read-cookies/token'));
    }

    /** Proxy an HTTP request with matching browser cookies injected server-side. */
    public function request(array $spec): array { return $this->post('/v1/request', $spec); }

    /** Cookie counts only (never names/values). */
    public function count(array $spec = []): array { return $this->post('/v1/cookies/count', $spec); }

    private function post(string $path, array $payload): array {
        $ctx = stream_context_create(['http' => [
            'method' => 'POST',
            'header' => "content-type: application/json\r\nauthorization: Bearer {$this->token}\r\n",
            'content' => json_encode($payload),
            'ignore_errors' => true,
        ]]);
        $body = file_get_contents($this->base . $path, false, $ctx);
        $status = 0;
        foreach ($http_response_header ?? [] as $h) if (preg_match('#HTTP/\S+\s+(\d+)#', $h, $m)) $status = (int)$m[1];
        if ($status !== 200) throw new RuntimeException("read-cookies API $status: $body");
        return json_decode($body, true);
    }
}
