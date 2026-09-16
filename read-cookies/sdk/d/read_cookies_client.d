// read-cookies SDK for D (std.process executeShell + system curl).
// Daemon: node src/cli.ts serve — docs: read-cookies/docs/api.md
// Build & run: dmd read_cookies_client.d -of=rcc && ./rcc
import std.process : executeShell;
import std.stdio : writeln;
import std.file : read;
import std.string : strip;

struct ReadCookiesClient {
    string baseUrl;
    string token;

    static ReadCookiesClient opCall() {
        string token = environment.get("READ_COOKIES_TOKEN", "");
        if (token.empty) token = strip(cast(string) read(environment.get(
            "READ_COOKIES_TOKEN_FILE", environment.get("HOME") ~ "/.read-cookies/token")));
        return ReadCookiesClient(
            environment.get("READ_COOKIES_BASE_URL", "http://127.0.0.1:7666"), token);
    }

    // Proxy an HTTP request with matching browser cookies injected server-side.
    string request(string specJson) { return post("/v1/request", specJson); }

    // Cookie counts only (never names/values).
    string count(string specJson = "{}") { return post("/v1/cookies/count", specJson); }

private:
    string post(string path, string specJson) {
        auto result = executeShell(
            `curl -s -X POST '` ~ baseUrl ~ path ~ `'` ~
            ` -H 'content-type: application/json'` ~
            ` -H 'authorization: Bearer ` ~ token ~ `'` ~
            ` --data-binary '` ~ specJson ~ `'`);
        return result.output;
    }
}

void main() {
    auto c = ReadCookiesClient();
    writeln(c.count(`{"browser":"chrome"}`));
}
