// read-cookies SDK for C++17 (curl subprocess — no standard C++ HTTP).
// Daemon: node src/cli.ts serve — docs: read-cookies/docs/api.md
#include <cstdlib>
#include <cstdio>
#include <string>
#include <iostream>

class ReadCookiesClient {
public:
    explicit ReadCookiesClient(std::string base
        = std::getenv("READ_COOKIES_BASE_URL") ? std::getenv("READ_COOKIES_BASE_URL")
                                               : "http://127.0.0.1:7666")
        : base_(std::move(base)) {
        const char *env = std::getenv("READ_COOKIES_TOKEN");
        if (env) { token_ = env; }
        else if (const char *home = std::getenv("HOME")) {
            token_ = std::string(home) + "/.read-cookies/token";
        }
    }

    // Proxy an HTTP request with matching browser cookies injected server-side.
    std::string request(const std::string &specJson) { return post("/v1/request", specJson); }

    // Cookie counts only (never names/values).
    std::string count(const std::string &specJson = "{}") { return post("/v1/cookies/count", specJson); }

private:
    std::string post(const std::string &path, const std::string &jsonBody) const {
        std::string auth = token_.find("Bearer ") == 0 ? token_ : "Bearer " + token_;
        std::string cmd = "curl -s -X POST '" + base_ + path + "' -H 'content-type: application/json' "
                          "-H 'authorization: " + auth + "' --data-binary '" + jsonBody + "'";
        std::string out;
        FILE *p = popen(cmd.c_str(), "r"); // curl handles JSON escaping of args poorly; prefer --data @file in production
        char buf[4096];
        while (fgets(buf, sizeof(buf), p)) out += buf;
        pclose(p);
        return out;
    }
    std::string base_;
    std::string token_;
};

int main() {
    ReadCookiesClient client;
    std::cout << client.count() << std::endl;
}
