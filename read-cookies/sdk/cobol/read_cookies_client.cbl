      * READ-COOKIES SDK FOR COBOL (CALL "SYSTEM" + system curl).
      * Daemon: node src/cli.ts serve — docs: read-cookies/docs/api.md
      * Build & run: cobc -x read_cookies_client.cbl && ./read_cookies_client
       IDENTIFICATION DIVISION.
       PROGRAM-ID. READ-COOKIES-CLIENT.
       PROCEDURE DIVISION.
       MAIN-PARA.
      *    PROXY AN HTTP REQUEST - COOKIES INJECTED SERVER-SIDE
           CALL "SYSTEM" USING
           "curl -s -X POST http://127.0.0.1:7666/v1/request -H 'content-
      -    'type: application/json' -H 'authorization: Bearer $(cat ~/.re
      -    'ad-cookies/token 2>/dev/null)' --data-binary '{""url"":""https
      -    '://api.github.com/user""}'".
      *    COOKIE COUNTS ONLY (NEVER NAMES/VALUES)
           CALL "SYSTEM" USING
           "curl -s -X POST http://127.0.0.1:7666/v1/cookies/count -H 'co
      -    'ntent-type: application/json' -H 'authorization: Bearer $(cat
      -    '~/.read-cookies/token 2>/dev/null)' --data-binary '{""browser""
      -    ':""chrome""}'".
           STOP RUN.
