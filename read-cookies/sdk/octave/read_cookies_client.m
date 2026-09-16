% read-cookies SDK for GNU Octave (system curl — octave's urlread cannot POST JSON reliably).
% Daemon: node src/cli.ts serve — docs: read-cookies/docs/api.md
function result = read_cookies_request(spec_json)
  % Proxy an HTTP request with matching browser cookies injected server-side.
  result = curl_post("/v1/request", spec_json);
end

function result = read_cookies_count(spec_json)
  % Cookie counts only (never names/values).
  if nargin < 1, spec_json = '{"browser":"chrome"}'; end
  result = curl_post("/v1/cookies/count", spec_json);
end

function out = curl_post(path, spec_json)
  [status, out] = system(sprintf(['curl -s -X POST "http://127.0.0.1:7666%s" ' ...
    '-H "content-type: application/json" ' ...
    '-H "authorization: Bearer $(cat ~/.read-cookies/token 2>/dev/null)" ' ...
    '--data-binary ''%s'''], path, spec_json));
  if status ~= 0, error('read-cookies request failed'); end
end
