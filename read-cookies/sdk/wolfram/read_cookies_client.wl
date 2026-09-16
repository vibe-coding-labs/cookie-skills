(* read-cookies SDK for Wolfram Language (URLRead). *)
(* Daemon: node src/cli.ts serve — docs: read-cookies/docs/api.md *)

token[] := Module[{f},
  If[StringQ[#], StringTrim[#], ""] & @ If[StringQ[#], #, ""] & @
    Quiet@Check[Read[
      OpenRead[Environment["READ_COOKIES_TOKEN_FILE"] /.
        _?MissingQ :> FileNameJoin[{$HomeDirectory, ".read-cookies", "token"}]], String],
      Environment["READ_COOKIES_TOKEN"] /. _?MissingQ :> ""]]

(* Proxy an HTTP request with matching browser cookies injected server-side. *)
readCookiesRequest[spec_Association] := URLRead[
  HTTPRequest[<|
    Scheme -> "http", Domain -> "127.0.0.1", Port -> 7666, Path -> "v1/request",
    "Body" -> ExportString[spec, "JSON"],
    Headers -> {"content-type" -> "application/json",
      "authorization" -> "Bearer " <> token[]}|>]]

(* Cookie counts only (never names/values). *)
readCookiesCount[spec_Association: <||>] := URLRead[
  HTTPRequest[<|
    Scheme -> "http", Domain -> "127.0.0.1", Port -> 7666, Path -> "v1/cookies/count",
    "Body" -> ExportString[spec, "JSON"],
    Headers -> {"content-type" -> "application/json",
      "authorization" -> "Bearer " <> token[]}|>]]
