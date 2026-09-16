-- read-cookies SDK for Ada (GNAT: Interfaces.C system() + system curl).
-- Daemon: node src/cli.ts serve — docs: read-cookies/docs/api.md
-- Build & run: gnatmake read_cookies_client.adb -o rcc && ./rcc
with Interfaces.C; use Interfaces.C;
with Ada.Text_IO;

procedure Read_Cookies_Client is
    function System (Command : Interfaces.C.char_array) return Interfaces.C.int
        with Import => True, Convention => C, External_Name => "system";
    procedure Curl_Post (Path : String; Json_Body : String) is
        Code : Interfaces.C.int;
    begin
        Code := System (To_C (
            "curl -s -X POST ""http://127.0.0.1:7666" & Path & """ " &
            "-H ""content-type: application/json"" " &
            "-H ""authorization: Bearer $(cat ~/.read-cookies/token 2>/dev/null)"" " &
            "--data-binary '" & Json_Body & "'"));
        Ada.Text_IO.Put_Line ("exit:" & Interfaces.C.int'Image (Code));
    end Curl_Post;
begin
    -- Proxy an HTTP request with matching browser cookies injected server-side.
    Curl_Post ("/v1/request", "{""url"":""https://api.github.com/user""}");
    -- Cookie counts only (never names/values).
    Curl_Post ("/v1/cookies/count", "{""browser"":""chrome""}");
end Read_Cookies_Client;
