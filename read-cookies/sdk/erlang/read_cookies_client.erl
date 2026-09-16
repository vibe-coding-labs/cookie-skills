%% read-cookies SDK for Erlang/OTP (stdlib inets httpc + otp27 :json, with manual fallback).
%% Daemon: node src/cli.ts serve — docs: read-cookies/docs/api.md
%%
%%   {ok, C} = read_cookies_client:new().
%%   read_cookies_client:request(C, #{<<"url">> => <<"https://api.github.com/user">>}).
-module(read_cookies_client).
-export([new/0, request/2, count/1, count/2]).

new() ->
    inets:start(),
    Base = base_url(),
    Token = read_token(),
    {ok, #{base => Base, token => Token}}.

%% Proxy an HTTP request with matching browser cookies injected server-side.
request(#{base := Base, token := Token} = _Client, Spec) ->
    post(Base, Token, "/v1/request", Spec).

%% Cookie counts only (never names/values).
count(#{base := Base, token := Token} = _Client, Spec) ->
    post(Base, Token, "/v1/cookies/count", Spec).
count(Client, browser, Browser) -> count(Client, #{<<"browser">> => unicode:characters_to_binary(Browser)}).

post(Base, Token, Path, Spec) ->
    Url = Base ++ Path,
    Body = json_encode(Spec),
    Headers = [{"content-type", "application/json"}, {"authorization", "Bearer " ++ Token}],
    {ok, {{_, 200, _}, _, Resp}} = httpc:request(post, {Url, Headers, "application/json", Body}, [], []),
    {ok, Resp}.

base_url() -> case os:getenv("READ_COOKIES_BASE_URL") of false -> "http://127.0.0.1:7666"; V -> V end.

read_token() ->
    case os:getenv("READ_COOKIES_TOKEN") of
        false ->
            Path = case os:getenv("READ_COOKIES_TOKEN_FILE") of
                false -> filename:join(os:getenv("HOME"), ".read-cookies/token");
                P -> P
            end,
            {ok, B} = file:read_file(Path),
            string:trim(unicode:characters_to_list(B));
        T -> T
    end.

json_encode(Map) when is_map(Map) ->
    "{" ++ string:join([json_encode(K) ++ ":" ++ json_encode(V) || {K, V} <- maps:to_list(Map)], ",") ++ "}";
json_encode(Bin) when is_binary(Bin) -> "\"" ++ binary_to_list(Bin) ++ "\"";
json_encode(N) when is_integer(N); is_float(N) -> io_lib:format("~p", [N]).
