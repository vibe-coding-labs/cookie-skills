/* read-cookies SDK for SWI-Prolog (process_create + system curl).
   Daemon: node src/cli.ts serve — docs: read-cookies/docs/api.md */
:- module(read_cookies_client, [request/2, count/1, count/2]).

rc_token(Token) :-
    (   getenv('READ_COOKIES_TOKEN', Token) -> true
    ;   getenv('READ_COOKIES_TOKEN_FILE', File) -> read_file_to_string(File, S, []), string_trim(S, Token)
    ;   getenv('HOME', Home),
        atomics_to_string([Home, "/.read-cookies/token"], File),
        read_file_to_string(File, S, []), string_trim(S, Token)
    ).

rc_post(Path, SpecJson, Response) :-
    rc_token(Token),
    atomics_to_string(["http://127.0.0.1:7666", Path], Url),
    process_create(path(curl),
                   ['-s', '-X', 'POST', Url,
                    '-H', 'content-type: application/json',
                    '-H', string_concat('authorization: Bearer ', Token),
                    '--data-binary', SpecJson],
                   [stdout(pipe(Out)), stderr(deadline)]),
    read_string(Out, _, Response),
    close(Out).

% Proxy an HTTP request with matching browser cookies injected server-side.
request(SpecJson, Response) :- rc_post('/v1/request', SpecJson, Response).
% Cookie counts only (never names/values).
count(Response) :- count('{"browser":"chrome"}', Response).
count(SpecJson, Response) :- rc_post('/v1/cookies/count', SpecJson, Response).
