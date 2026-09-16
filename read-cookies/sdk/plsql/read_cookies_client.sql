-- read-cookies SDK for Oracle PL/SQL (UTL_HTTP).
-- Daemon: node src/cli.ts serve — docs: read-cookies/docs/api.md
CREATE OR REPLACE FUNCTION read_cookies_request(p_spec CLOB) RETURN CLOB IS
  -- Proxy an HTTP request with matching browser cookies injected server-side.
  l_req  UTL_HTTP.REQ;
  l_resp UTL_HTTP.RESP;
  l_body CLOB;
BEGIN
  l_req := UTL_HTTP.BEGIN_REQUEST('http://127.0.0.1:7666/v1/request', 'POST');
  UTL_HTTP.SET_HEADER(l_req, 'content-type', 'application/json');
  UTL_HTTP.SET_HEADER(l_req, 'authorization', 'Bearer ' || read_cookies_token());
  UTL_HTTP.WRITE_TEXT(l_req, p_spec);
  l_resp := UTL_HTTP.GET_RESPONSE(l_req);
  BEGIN
    LOOP
      UTL_HTTP.READ_TEXT(l_resp, l_body, 32767);
    END LOOP;
  EXCEPTION WHEN UTL_HTTP.END_OF_BODY THEN NULL;
  END;
  UTL_HTTP.END_RESPONSE(l_resp);
  RETURN l_body;
END;
/

CREATE OR REPLACE FUNCTION read_cookies_count(p_spec CLOB DEFAULT '{"browser":"chrome"}') RETURN CLOB IS
  -- Cookie counts only (never names/values).
BEGIN
  RETURN read_cookies_request_impl('/v1/cookies/count', p_spec);
END;
/
