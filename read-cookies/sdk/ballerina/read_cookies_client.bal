// read-cookies SDK for Ballerina (native http module — Ballerina is HTTP-first).
// Daemon: node src/cli.ts serve — docs: read-cookies/docs/api.md
import ballerina/http;

public type ReadCookiesClient readonly & object {
    public function request(map<json> spec) returns json|error;   // /v1/request
    public function count(map<json> spec) returns json|error;     // /v1/cookies/count
};

public isolated client class Client {
    final http:Client httpEp;
    final string token;

    public function init() returns error? {
        self.httpEp = check new ("http://127.0.0.1:7666");
        self.token = check string:fromBytes(check stdio:readFile("~/.read-cookies/token"));
    }

    public function request(map<json> spec) returns json|error {
        map<string> headers = {"authorization": "Bearer " + self.token};
        json res = check self.httpEp->post("/v1/request", spec, headers);
        return res;
    }

    public function count(map<json> spec = {}) returns json|error {
        map<string> headers = {"authorization": "Bearer " + self.token};
        json res = check self.httpEp->post("/v1/cookies/count", spec, headers);
        return res;
    }
}
