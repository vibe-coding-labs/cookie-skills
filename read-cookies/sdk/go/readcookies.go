// read-cookies client SDK (Go, stdlib only) for the local cookie-proxy daemon.
// Cookie values never appear in responses — see docs/api.md for the HTTP contract.
//
// Copy this file into your project (package main) or import it as a module.
//
//	go run readcookies.go --url https://api.github.com/user
package main

import (
	"bytes"
	"encoding/json"
	"flag"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"time"
)

const defaultBaseURL = "http://127.0.0.1:7666"
const defaultTokenFile = "~/.read-cookies/token"

// Client talks to the local read-cookies daemon.
type Client struct {
	BaseURL    string
	Token      string
	HTTPClient *http.Client
}

// NewClient reads the bearer token from the default token file.
//
// READ_COOKIES_TOKEN wins outright, before the file is touched: an agent that
// was handed a token in its environment must not fail just because this Mac
// has no ~/.read-cookies/token (CI containers, secondary instances).
func NewClient() (*Client, error) {
	token := strings.TrimSpace(os.Getenv("READ_COOKIES_TOKEN"))
	if token == "" {
		path := defaultTokenFile
		if v := os.Getenv("READ_COOKIES_TOKEN_FILE"); v != "" {
			path = v
		}
		if strings.HasPrefix(path, "~/") {
			home, err := os.UserHomeDir()
			if err != nil {
				return nil, err
			}
			path = filepath.Join(home, path[2:])
		}
		raw, err := os.ReadFile(path)
		if err != nil {
			return nil, fmt.Errorf("read token file: %w (start the daemon with `node src/cli.ts serve`)", err)
		}
		token = strings.TrimSpace(string(raw))
	}
	baseURL := defaultBaseURL
	if v := os.Getenv("READ_COOKIES_BASE_URL"); v != "" {
		baseURL = v
	}
	return &Client{
		BaseURL:    baseURL,
		Token:      token,
		HTTPClient: &http.Client{Timeout: 2 * time.Minute},
	}, nil
}

func (c *Client) post(path string, payload any, out any) error {
	body, err := json.Marshal(payload)
	if err != nil {
		return err
	}
	req, err := http.NewRequest(http.MethodPost, c.BaseURL+path, bytes.NewReader(body))
	if err != nil {
		return err
	}
	req.Header.Set("content-type", "application/json")
	req.Header.Set("authorization", "Bearer "+c.Token)
	response, err := c.HTTPClient.Do(req)
	if err != nil {
		return err
	}
	defer response.Body.Close()
	raw, err := io.ReadAll(response.Body)
	if err != nil {
		return err
	}
	if response.StatusCode != http.StatusOK {
		return fmt.Errorf("read-cookies API %d: %s", response.StatusCode, raw)
	}
	return json.Unmarshal(raw, out)
}

// Request proxies an HTTP request with matching browser cookies injected
// server-side. spec fields: url (required), method, headers, body, browser,
// profiles, includeExpired, followRedirects, maxRedirects, timeoutMs.
// The response contains status/headers/body — never cookie names or values.
func (c *Client) Request(spec map[string]any) (map[string]any, error) {
	out := map[string]any{}
	if err := c.post("/v1/request", spec, &out); err != nil {
		return nil, err
	}
	return out, nil
}

// Count returns cookie counts only.
func (c *Client) Count(browser, domain string) (map[string]any, error) {
	payload := map[string]any{}
	if browser != "" {
		payload["browser"] = browser
	}
	if domain != "" {
		payload["domain"] = domain
	}
	out := map[string]any{}
	if err := c.post("/v1/cookies/count", payload, &out); err != nil {
		return nil, err
	}
	return out, nil
}

func main() {
	url := flag.String("url", "", "target URL for /v1/request")
	method := flag.String("method", "GET", "HTTP method")
	browser := flag.String("browser", "", "cookie source browser key (default: all)")
	domain := flag.String("domain", "", "cookie count filter")
	flag.Parse()

	client, err := NewClient()
	if err != nil {
		fmt.Fprintln(os.Stderr, "error:", err)
		os.Exit(1)
	}
	if *url != "" {
		spec := map[string]any{"url": *url, "method": *method}
		if *browser != "" {
			spec["browser"] = *browser
		}
		result, err := client.Request(spec)
		if err != nil {
			fmt.Fprintln(os.Stderr, "error:", err)
			os.Exit(1)
		}
		encoded, _ := json.MarshalIndent(result, "", "  ")
		fmt.Println(string(encoded))
		return
	}
	result, err := client.Count(*browser, *domain)
	if err != nil {
		fmt.Fprintln(os.Stderr, "error:", err)
		os.Exit(1)
	}
	encoded, _ := json.MarshalIndent(result, "", "  ")
	fmt.Println(string(encoded))
}
