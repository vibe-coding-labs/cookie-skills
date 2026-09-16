-- read-cookies SDK for T-SQL (SQL Server 2022+ sp_invoke_external_rest_endpoint,
-- or sp_OACreate 'MSXML2.ServerXMLHTTP' on older versions).
-- Daemon: node src/cli.ts serve — docs: read-cookies/docs/api.md
DECLARE @spec nvarchar(max) = N'{"browser":"chrome"}';
DECLARE @response nvarchar(max);

-- Proxy an HTTP request with matching browser cookies injected server-side:
EXEC sp_invoke_external_rest_endpoint
    @url = N'http://127.0.0.1:7666/v1/request',
    @method = 'POST',
    @payload = @spec,
    @headers = N'{"content-type":"application/json","authorization":"Bearer <token-from-file>"}',
    @response = @response OUTPUT;
SELECT @response AS request_result;

-- Cookie counts only (never names/values):
EXEC sp_invoke_external_rest_endpoint
    @url = N'http://127.0.0.1:7666/v1/cookies/count',
    @method = 'POST',
    @payload = N'{"browser":"chrome"}',
    @headers = N'{"content-type":"application/json","authorization":"Bearer <token-from-file>"}',
    @response = @response OUTPUT;
SELECT @response AS count_result;
