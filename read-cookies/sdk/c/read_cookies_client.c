/* read-cookies SDK for C (curl subprocess — C stdlib has no HTTP).
 * Daemon: node src/cli.ts serve — docs: read-cookies/docs/api.md
 *
 * Build: cc read_cookies_client.c -o rcc && ./rcc
 * The client shells out to the macOS system curl. Spec JSON is provided on
 * stdin in real integrations; here a fixed example is used. */
#include <stdio.h>
#include <stdlib.h>

static void post(const char *path, const char *json_body) {
    char cmd[4096];
    char token[512];
    const char *base = getenv("READ_COOKIES_BASE_URL");
    if (base == NULL) base = "http://127.0.0.1:7666";
    FILE *tf = popen("cat ~/.read-cookies/token 2>/dev/null || echo $READ_COOKIES_TOKEN", "r");
    size_t n = fread(token, 1, sizeof(token) - 1, tf);
    pclose(tf);
    while (n > 0 && (token[n - 1] == '\n' || token[n - 1] == ' ')) token[--n] = '\0';
    snprintf(cmd, sizeof(cmd),
             "curl -s -X POST '%s%s' "
             "-H 'content-type: application/json' -H 'authorization: Bearer %s' "
             "--data-binary '%s'", base, path, token, json_body);
    FILE *p = popen(cmd, "r");
    char buf[8192];
    while (fgets(buf, sizeof(buf), p)) fputs(buf, stdout);
    pclose(p);
}

int main(void) {
    post("/v1/request", "{\"url\":\"https://api.github.com/user\"}"); /* cookies injected server-side */
    post("/v1/cookies/count", "{\"browser\":\"chrome\"}"); /* counts only, no values */
    return 0;
}
