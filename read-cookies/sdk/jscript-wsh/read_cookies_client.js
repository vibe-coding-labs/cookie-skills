// read-cookies SDK for JScript on Windows Script Host (MSXML2.ServerXMLHTTP).
// Daemon: node src/cli.ts serve — docs: read-cookies/docs/api.md
function rcToken() {
    var shell = new ActiveXObject("WScript.Shell");
    var home = shell.ExpandEnvironmentStrings("%HOMEDRIVE%%HOMEPATH%");
    var fso = new ActiveXObject("Scripting.FileSystemObject");
    return fso.OpenTextFile(home + "\\.read-cookies\\token", 1).ReadAll().replace(/^\s+|\s+$/g, "");
}
function rcPost(path, body) {
    var http = new ActiveXObject("MSXML2.ServerXMLHTTP");
    http.open("POST", "http://127.0.0.1:7666" + path, false);
    http.setRequestHeader("content-type", "application/json");
    http.setRequestHeader("authorization", "Bearer " + rcToken());
    http.send(body);
    if (http.status !== 200) throw "read-cookies API " + http.status + ": " + http.responseText;
    return http.responseText;
}
// Proxy an HTTP request with matching browser cookies injected server-side.
WScript.Echo(rcPost("/v1/request", '{"url":"https://api.github.com/user"}'));
// Cookie counts only (never names/values).
WScript.Echo(rcPost("/v1/cookies/count", '{"browser":"chrome"}'));
