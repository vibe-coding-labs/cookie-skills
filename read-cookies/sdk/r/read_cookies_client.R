# read-cookies SDK for R (curl subprocess — base R cannot POST with headers).
# Daemon: node src/cli.ts serve — docs: read-cookies/docs/api.md
#
#   c <- ReadCookiesClient$new()
#   c$request(list(url = "https://api.github.com/user"))
ReadCookiesClient <- function(base_url = Sys.getenv("READ_COOKIES_BASE_URL", unset = "http://127.0.0.1:7666"),
                              token = Sys.getenv("READ_COOKIES_TOKEN")) {
  self <- local({
    if (!nzchar(token)) {
      token_file <- Sys.getenv("READ_COOKIES_TOKEN_FILE", unset = file.path(Sys.getenv("HOME"), ".read-cookies", "token"))
      token <- trimws(readLines(token_file, warn = FALSE))
    }
    post <- function(path, payload) {
      tmp <- tempfile(fileext = ".json")
      writeLines(jsonlite_free(payload), tmp)
      raw <- system2("curl", c("-s", "-X", "POST", paste0(base_url, path),
                               "-H", "content-type: application/json",
                               "-H", paste0("authorization: Bearer ", token),
                               "--data-binary", shQuote(paste0("@", tmp))), stdout = TRUE)
      jsonlite_free_parse(raw)
    }
    list(
      request = function(spec) post("/v1/request", spec),           # cookies injected server-side
      count = function(spec = list()) post("/v1/cookies/count", spec)  # counts only, no values
    )
  })
  self
}

# Minimal JSON encoder (avoids requiring the jsonlite package).
jsonlite_free <- function(x) {
  if (is.character(x)) paste0('"', gsub('(["\\\\])', '\\\\\\1', x), '"')
  else if (is.numeric(x) || is.integer(x) || is.logical(x)) as.character(x)
  else if (is.list(x)) {
    if (!is.null(names(x))) paste0("{", paste(sprintf('"%s":%s', names(x), vapply(x, jsonlite_free, "")), collapse = ","), "}")
    else paste0("[", paste(vapply(x, jsonlite_free, ""), collapse = ","), "]")
  } else 'null'
}
jsonlite_free_parse <- function(lines) paste(lines, collapse = "\n")
