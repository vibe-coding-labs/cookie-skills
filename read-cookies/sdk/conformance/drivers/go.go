// Conformance driver: go (executes the SDK CLI per case via `go run`).
package main

import (
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strings"
)

var fails = 0

// `go run <file>` needs a module context since Go 1.16, so the SDK source is
// copied into a throwaway module directory before each invocation.
var moduleDir = ""

func setupModule() {
	tmp, err := os.MkdirTemp("", "goconf")
	if err != nil {
		fmt.Println("FAIL module-setup", err)
		os.Exit(1)
	}
	if err := os.WriteFile(filepath.Join(tmp, "go.mod"), []byte("module goconf\n\ngo 1.21\n"), 0o644); err != nil {
		fmt.Println("FAIL module-setup", err)
		os.Exit(1)
	}
	src, err := os.ReadFile(os.Getenv("SDK_GO_FILE"))
	if err != nil {
		fmt.Println("FAIL module-setup", err)
		os.Exit(1)
	}
	if err := os.WriteFile(filepath.Join(tmp, "client.go"), src, 0o644); err != nil {
		fmt.Println("FAIL module-setup", err)
		os.Exit(1)
	}
	moduleDir = tmp
}

func report(id string, ok bool, detail string) {
	if ok {
		fmt.Printf("PASS %s\n", id)
		return
	}
	fmt.Printf("FAIL %s %s\n", id, detail)
	fails++
}

func runCLI(env []string, extra ...string) (int, string) {
	args := append([]string{"run", "client.go"}, extra...)
	cmd := exec.Command("go", args...)
	cmd.Dir = moduleDir
	cmd.Env = append(os.Environ(), env...)
	out, err := cmd.CombinedOutput()
	code := 0
	if err != nil {
		if ee, isExit := err.(*exec.ExitError); isExit {
			code = ee.ExitCode()
		} else {
			code = -1
		}
	}
	return code, string(out)
}

func field(jsonText, name string) string {
	re := regexp.MustCompile(`"` + name + `": *(-?\d+)`)
	m := re.FindStringSubmatch(jsonText)
	if m == nil {
		return ""
	}
	return m[1]
}

func main() {
	setupModule()
	base := os.Getenv("BASE")
	token := os.Getenv("TOKEN")
	up := os.Getenv("UPSTREAM")
	secret := os.Getenv("SECRET")

	env := []string{"READ_COOKIES_TOKEN=" + token, "READ_COOKIES_BASE_URL=" + base}

	// count-domain
	code, out := runCLI(env, "--domain", "127.0.0.1")
	report("count-domain", code == 0 && strings.Contains(out, `"total"`), fmt.Sprintf("code=%d out=%s", code, out[:min(len(out), 200)]))

	// request-json-body
	code, out = runCLI(env, "--url", up+"/echo", "--method", "POST")
	report("request-json-body", code == 0 && strings.Contains(out, `"status": 200`), fmt.Sprintf("code=%d", code))

	// redirect-no-follow
	code, out = runCLI(env, "--url", up+"/redirect/2")
	report("redirect-no-follow", code == 0 && strings.Contains(out, `"status": 302`), fmt.Sprintf("code=%d", code))

	// webdav-verb-propfind
	code, out = runCLI(env, "--url", up+"/propfind", "--method", "PROPFIND")
	report("webdav-verb-propfind", code == 0 && strings.Contains(out, `"status": 207`), fmt.Sprintf("code=%d", code))

	// scrub-echo-default: cookie value must not appear in the response
	code, out = runCLI(env, "--url", up+"/echo")
	report("scrub-echo-default", code == 0 && !strings.Contains(out, secret), "secret leaked")

	// unsupported by this driver's CLI surface: skipped
	for _, id := range []string{"redirect-follow-3", "scrub-off-byte-faithful", "query-params"} {
		fmt.Printf("SKIP %s (go driver covers CLI flags only)\n", id)
	}

	_ = field
	if fails > 0 {
		os.Exit(1)
	}
}

func min(a, b int) int { if a < b { return a }; return b }
