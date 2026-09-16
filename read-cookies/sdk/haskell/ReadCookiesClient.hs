-- read-cookies SDK for Haskell (GHC: System.Process + system curl — no HTTP in
-- the standard libraries we may use dependency-free).
-- Daemon: node src/cli.ts serve — docs: read-cookies/docs/api.md
--
-- Build & run: ghc ReadCookiesClient.hs -o rcc && ./rcc
module Main (main) where

import System.Process (readProcess)
import System.Environment (lookupEnv)

data ReadCookiesClient = ReadCookiesClient { baseUrl :: String, token :: String }

newClient :: IO ReadCookiesClient
newClient = do
  tok <- lookupEnv "READ_COOKIES_TOKEN"
  t <- case tok of
    Just v -> pure v
    Nothing -> do
      home <- lookupEnv "HOME"
      let f = "/.read-cookies/token"
      raw <- readFile (maybe f (<> f) home)
      pure (reverse (dropWhile (`elem` " \t\n\r") (reverse raw)))
  pure (ReadCookiesClient "http://127.0.0.1:7666" t)

-- Proxy an HTTP request with matching browser cookies injected server-side.
request :: ReadCookiesClient -> String -> IO String
request c = post c "/v1/request"

-- Cookie counts only (never names/values).
count :: ReadCookiesClient -> String -> IO String
count c = post c "/v1/cookies/count"

post :: ReadCookiesClient -> String -> String -> IO String
post c path jsonBody =
  readProcess "curl" [ "-s", "-X", "POST", baseUrl c ++ path
                     , "-H", "content-type: application/json"
                     , "-H", "authorization: Bearer " ++ token c
                     , "--data-binary", jsonBody ] ""

main :: IO ()
main = do
  c <- newClient
  out <- count c "{\"browser\":\"chrome\"}"
  putStrLn out
