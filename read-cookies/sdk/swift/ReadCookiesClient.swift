// read-cookies SDK for Swift (Foundation URLSession only).
// Daemon: node src/cli.ts serve — docs: read-cookies/docs/api.md
//
//   let c = ReadCookiesClient()
//   let result = try await c.request(["url": "https://api.github.com/user"])
import Foundation
// On Linux, URLRequest / URLSession live in FoundationNetworking; on macOS
// they come with Foundation itself, where that module does not exist.
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif

struct ReadCookiesClient {
    var baseURL: String { ProcessInfo.processInfo.environment["READ_COOKIES_BASE_URL"] ?? "http://127.0.0.1:7666" }
    var token: String {
        get throws {
            if let t = ProcessInfo.processInfo.environment["READ_COOKIES_TOKEN"] { return t }
            let file = ProcessInfo.processInfo.environment["READ_COOKIES_TOKEN_FILE"]
                ?? NSHomeDirectory() + "/.read-cookies/token"
            return try String(contentsOfFile: file, encoding: .utf8).trimmingCharacters(in: .whitespacesAndNewlines)
        }
    }

    /// Proxy an HTTP request with matching browser cookies injected server-side.
    func request(_ spec: [String: Any]) async throws -> [String: Any] {
        return try await post("/v1/request", spec)
    }

    /// Cookie counts only (never names/values).
    func count(_ spec: [String: Any] = [:]) async throws -> [String: Any] {
        return try await post("/v1/cookies/count", spec)
    }

    private func post(_ path: String, _ payload: [String: Any]) async throws -> [String: Any] {
        var req = URLRequest(url: URL(string: baseURL + path)!)
        req.httpMethod = "POST"
        req.setValue("application/json", forHTTPHeaderField: "content-type")
        req.setValue("Bearer \(try token)", forHTTPHeaderField: "authorization")
        req.httpBody = try JSONSerialization.data(withJSONObject: payload)
        let (data, res) = try await URLSession.shared.data(for: req)
        guard (res as! HTTPURLResponse).statusCode == 200 else {
            throw NSError(domain: "read-cookies", code: 1,
                          userInfo: [NSLocalizedDescriptionKey: "API \((res as! HTTPURLResponse).statusCode): \(String(data: data, encoding: .utf8) ?? "")"])
        }
        return try JSONSerialization.jsonObject(with: data) as! [String: Any]
    }
}
