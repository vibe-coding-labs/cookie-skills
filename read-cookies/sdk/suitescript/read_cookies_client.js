/**
 * read-cookies SDK for NetSuite SuiteScript 2.x (N/https module).
 * Daemon: node src/cli.ts serve — docs: read-cookies/docs/api.md
 * NetSuite callouts originate from cloud IPs — point a tunnel (e.g. ngrok) at
 * your local daemon and use that URL as the base.
 */
define(['N/https'], function(https) {
    var BASE = 'https://your-tunnel.example.com'; // tunnel to http://127.0.0.1:7666
    var TOKEN = ''; // store in a secret, never inline in production

    function rcPost(path, spec) {
        var res = https.post({
            url: BASE + path,
            body: JSON.stringify(spec),
            headers: {
                'content-type': 'application/json',
                'authorization': 'Bearer ' + TOKEN
            }
        });
        if (res.code !== 200) throw new Error('read-cookies API ' + res.code + ': ' + res.body);
        return JSON.parse(res.body);
    }

    return {
        // Proxy an HTTP request with matching browser cookies injected server-side.
        request: function(spec) { return rcPost('/v1/request', spec); },
        // Cookie counts only (never names/values).
        count: function(spec) { return rcPost('/v1/cookies/count', spec || {}); }
    };
});
