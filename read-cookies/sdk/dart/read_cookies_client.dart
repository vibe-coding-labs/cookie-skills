// read-cookies SDK for Dart (dart:io HttpClient only).
// Daemon: node src/cli.ts serve — docs: read-cookies/docs/api.md
//
//   final c = ReadCookiesClient();
//   print(await c.request({'url': 'https://api.github.com/user'}));
import 'dart:convert';
import 'dart:io';

class ReadCookiesClient {
  final String base;
  final String token;
  final HttpClient _http = HttpClient();

  ReadCookiesClient({String? baseUrl, String? token})
      : base = baseUrl ?? Platform.environment['READ_COOKIES_BASE_URL'] ?? 'http://127.0.0.1:7666',
        token = token ??
            Platform.environment['READ_COOKIES_TOKEN'] ??
            File('${Platform.environment['READ_COOKIES_TOKEN_FILE'] ?? '${Platform.environment['HOME']}/.read-cookies/token'}')
                .readAsStringSync()
                .trim();

  /// Proxy an HTTP request with matching browser cookies injected server-side.
  Future<Map<String, dynamic>> request(Map<String, dynamic> spec) => _post('/v1/request', spec);

  /// Cookie counts only (never names/values).
  Future<Map<String, dynamic>> count([Map<String, dynamic> spec = const {}]) => _post('/v1/cookies/count', spec);

  Future<Map<String, dynamic>> _post(String path, Map<String, dynamic> payload) async {
    final req = await _http.openUrl('POST', Uri.parse('$base$path'));
    req.headers.set('content-type', 'application/json');
    req.headers.set('authorization', 'Bearer $token');
    req.add(utf8.encode(jsonEncode(payload)));
    final res = await req.close();
    final body = await res.transform(utf8.decoder).join();
    if (res.statusCode != 200) throw 'read-cookies API ${res.statusCode}: $body';
    return jsonDecode(body) as Map<String, dynamic>;
  }
}
