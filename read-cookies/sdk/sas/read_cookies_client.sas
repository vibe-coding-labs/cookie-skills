/* read-cookies SDK for SAS (PROC HTTP).
   Daemon: node src/cli.ts serve — docs: read-cookies/docs/api.md */
filename tok "~/.read-cookies/token";
data _null_;
    infile tok truncover;
    input token $32767.;
    call symputx('rc_token', kstrip(token));
run;

/* Proxy an HTTP request with matching browser cookies injected server-side. */
%macro read_cookies_request(spec);
    filename resp temp;
    proc http
        url = "http://127.0.0.1:7666/v1/request"
        method = "POST" in = spec out = resp;
        headers "content-type" = "application/json"
                "authorization" = "Bearer &rc_token";
    run;
%mend;

/* Cookie counts only (never names/values). */
%macro read_cookies_count(spec=%str({}));
    filename resp temp;
    proc http
        url = "http://127.0.0.1:7666/v1/cookies/count"
        method = "POST" in = spec out = resp;
        headers "content-type" = "application/json"
                "authorization" = "Bearer &rc_token";
    run;
%mend;

filename spec temp;
data _null_; file spec; put '{"browser":"chrome"}'; run;
%read_cookies_count(spec)
