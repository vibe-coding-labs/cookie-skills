% read-cookies SDK for MATLAB (webwrite/weboptions, R2016b+).
% Daemon: node src/cli.ts serve — docs: read-cookies/docs/api.md
function result = read_cookies_request(spec)
    % Proxy an HTTP request with matching browser cookies injected server-side.
    result = rc_post('/v1/request', spec);
end

function result = read_cookies_count(spec)
    % Cookie counts only (never names/values).
    if nargin < 1, spec = struct('browser', 'chrome'); end
    result = rc_post('/v1/cookies/count', spec);
end

function out = rc_post(path, spec)
    tok = fileread(fullfile(getenv('HOME'), '.read-cookies', 'token'));
    opt = weboptions('HeaderFields', {'content-type' 'application/json'; ...
        'authorization' ['Bearer ' strtrim(tok)], 'Timeout' 120});
    out = webwrite(['http://127.0.0.1:7666' path], jsonencode(spec), opt);
end
