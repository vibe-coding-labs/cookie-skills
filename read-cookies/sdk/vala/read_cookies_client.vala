// read-cookies SDK for Vala (GLib Spawn + system curl — libsoup is an extra dep).
// Daemon: node src/cli.ts serve — docs: read-cookies/docs/api.md
public class ReadCookiesClient : Object {
    private string base_url = "http://127.0.0.1:7666";
    private string token;

    public ReadCookiesClient() {
        try {
            var f = File.new_for_path(Environment.get_variable("READ_COOKIES_TOKEN_FILE") ??
                                      Path.build_filename(Environment.get_home_dir(), ".read-cookies", "token"));
            uint8[] data;
            f.load_contents(null, out data, null);
            token = ((string) data).strip();
        } catch {
            token = Environment.get_variable("READ_COOKIES_TOKEN") ?? "";
        }
    }

    // Proxy an HTTP request with matching browser cookies injected server-side.
    public string request(string spec_json) { return post("/v1/request", spec_json); }

    // Cookie counts only (never names/values).
    public string count(string spec_json = "{}") { return post("/v1/cookies/count", spec_json); }

    private string post(string path, string spec_json) {
        string stdout_data;
        try {
            Process.spawn_command_line_sync(
                "curl -s -X POST '%s%s' -H 'content-type: application/json' -H 'authorization: Bearer %s' --data-binary '%s'"
                    .printf(base_url, path, token, spec_json),
                out stdout_data);
        } catch (Error e) {
            error("read-cookies: %s", e.message);
        }
        return stdout_data;
    }
}

int main() {
    var c = new ReadCookiesClient();
    print("%s\n", c.count());
    return 0;
}
