// read-cookies SDK for Salesforce Apex (HttpRequest callouts — the daemon is
// only reachable from orgs with access to your machine via External Services;
// typically used from a local sfdx scratch-org tunnel).
// Daemon: node src/cli.ts serve — docs: read-cookies/docs/api.md
public class ReadCookiesClient {
    private static String base() {
        return 'http://127.0.0.1:7666';
    }
    private static String token() {
        // Never hardcode: fetch from Protected Custom Setting / Named Credential.
        return '<token-from-named-credential>';
    }

    // Proxy an HTTP request with matching browser cookies injected server-side.
    public static String request(String specJson) {
        return post('/v1/request', specJson);
    }

    // Cookie counts only (never names/values).
    public static String count(String specJson) {
        return post('/v1/cookies/count', specJson);
    }

    private static String post(String path, String specJson) {
        HttpRequest req = new HttpRequest();
        req.setEndpoint('callout:LocalReadCookies' + path); // Named Credential to 127.0.0.1 tunnel
        req.setMethod('POST');
        req.setHeader('content-type', 'application/json');
        req.setHeader('authorization', 'Bearer ' + token());
        req.setBody(specJson);
        HttpResponse res = new Http().send(req);
        if (res.getStatusCode() != 200) {
            throw new CalloutException('read-cookies API ' + res.getStatusCode() + ': ' + res.getBody());
        }
        return res.getBody();
    }
}
