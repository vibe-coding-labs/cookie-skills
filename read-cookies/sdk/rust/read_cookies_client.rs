// read-cookies SDK for Rust (std::process::Command + system curl — the Rust
// standard library has no HTTP; we keep this crate dependency-free).
// Daemon: node src/cli.ts serve — docs: read-cookies/docs/api.md
//
// Build & run: rustc read_cookies_client.rs -o rcc && ./rcc
use std::process::Command;

struct ReadCookiesClient {
    base: String,
    token: String,
}

impl ReadCookiesClient {
    fn new() -> Self {
        let token = std::env::var("READ_COOKIES_TOKEN").unwrap_or_else(|_| {
            let file = std::env::var("READ_COOKIES_TOKEN_FILE")
                .unwrap_or_else(|_| format!("{}/.read-cookies/token", std::env::var("HOME").unwrap()));
            std::fs::read_to_string(file).unwrap().trim().to_string()
        });
        Self {
            base: std::env::var("READ_COOKIES_BASE_URL").unwrap_or("http://127.0.0.1:7666".into()),
            token,
        }
    }

    /// Proxy an HTTP request with matching browser cookies injected server-side.
    fn request(&self, spec_json: &str) -> String {
        self.post("/v1/request", spec_json)
    }

    /// Cookie counts only (never names/values).
    fn count(&self, spec_json: &str) -> String {
        self.post("/v1/cookies/count", spec_json)
    }

    fn post(&self, path: &str, spec_json: &str) -> String {
        let out = Command::new("curl")
            .args(["-s", "-X", "POST", &format!("{}{}", self.base, path)])
            .arg("-H").arg("content-type: application/json")
            .arg("-H").arg(format!("authorization: Bearer {}", self.token))
            .arg("--data-binary").arg(spec_json)
            .output()
            .expect("curl failed");
        String::from_utf8_lossy(&out.stdout).into_owned()
    }
}

fn main() {
    let client = ReadCookiesClient::new();
    let _ = client.request("{}");
    println!("{}", client.count(r#"{"browser":"chrome"}"#));
}
