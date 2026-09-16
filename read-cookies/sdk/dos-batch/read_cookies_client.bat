@echo off
REM read-cookies SDK for Windows batch (curl.exe ships with Windows 10+).
REM Daemon: node src/cli.ts serve — docs: read-cookies/docs/api.md
if "%READ_COOKIES_BASE_URL%"=="" set READ_COOKIES_BASE_URL=http://127.0.0.1:7666
if "%READ_COOKIES_TOKEN%"=="" set /p READ_COOKIES_TOKEN=<"%USERPROFILE%\.read-cookies\token"

REM Proxy an HTTP request with matching browser cookies injected server-side.
if "%~1"=="request" (
  curl -s -X POST %READ_COOKIES_BASE_URL%/v1/request -H "content-type: application/json" -H "authorization: Bearer %READ_COOKIES_TOKEN%" --data-binary "%~2"
  goto :eof
)
REM Cookie counts only (never names/values).
curl -s -X POST %READ_COOKIES_BASE_URL%/v1/cookies/count -H "content-type: application/json" -H "authorization: Bearer %READ_COOKIES_TOKEN%" --data-binary "%~1"
