// read-cookies SDK for Power Query M (Web.Contents — Excel/Power BI).
// Daemon: node src/cli.ts serve — docs: read-cookies/docs/api.md
// Token must be provided as a parameter (M cannot read arbitrary local files).
let
    Token = Excel.CurrentWorkbook(){[Name = "ReadCookiesToken"]}[Content]{0}[Column1],
    Base = "http://127.0.0.1:7666",

    // Proxy an HTTP request with matching browser cookies injected server-side.
    Request = (spec as record) as any =>
        Json.Document(Web.Contents(Base & "/v1/request", [
            Content = Text.ToBinary(Json.FromValue(spec)),
            Headers = [
                #"content-type" = "application/json",
                #"authorization" = "Bearer " & Token
            ]
        ])),

    // Cookie counts only (never names/values).
    Count = (spec as record) as any =>
        Json.Document(Web.Contents(Base & "/v1/cookies/count", [
            Content = Text.ToBinary(Json.FromValue(spec)),
            Headers = [
                #"content-type" = "application/json",
                #"authorization" = "Bearer " & Token
            ]
        ]))
in
    Count([browser = "chrome"])
