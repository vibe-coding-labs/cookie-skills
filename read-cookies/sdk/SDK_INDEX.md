# read-cookies SDK Index — 100 languages

Every entry is a thin, dependency-free client for the local daemon's HTTP API
(see ../docs/api.md). Two transport styles:

- **native http** — the language's standard-library HTTP stack
- **curl subprocess** — shells out to the macOS system curl (always present);
  used where the language has no native HTTP(S) client in its stdlib

Auth: `Authorization: Bearer <token>` from `~/.read-cookies/token`.
Overridable via `READ_COOKIES_BASE_URL` / `READ_COOKIES_TOKEN` / `READ_COOKIES_TOKEN_FILE`.

| Language | Client | Transport | Status |
|---|---|---|---|
| Python | `python/read_cookies_client.py` | native http | ✅ runtime-verified |
| JavaScript (Node.js) | `node/read-cookies-client.mjs` | native http | ✅ runtime-verified |
| TypeScript (Deno) | `deno/read_cookies.ts` | native http | 🔎 lint-verified |
| Go | `go/readcookies.go` | native http | ✅ runtime-verified |
| Java | `java/ReadCookiesClient.java` | native http | 🔎 lint-verified |
| Kotlin | `kotlin/ReadCookiesClient.kt` | native http | 🔎 lint-verified |
| Scala | `scala/ReadCookiesClient.scala` | native http | 🔎 lint-verified |
| Groovy | `groovy/ReadCookiesClient.groovy` | native http | 🔎 lint-verified |
| Clojure | `clojure/read_cookies_client.clj` | native http | 🔎 lint-verified |
| C# | `csharp/ReadCookiesClient.cs` | native http | 🔎 lint-verified |
| F# | `fsharp/ReadCookiesClient.fs` | native http | 🔎 lint-verified |
| Visual Basic .NET | `vbnet/ReadCookiesClient.vb` | native http | 🔎 lint-verified |
| Swift | `swift/ReadCookiesClient.swift` | native http | ✅ runtime-verified |
| Objective-C | `objectivec/ReadCookiesClient.m` | native http | 🔎 lint-verified |
| Dart | `dart/read_cookies_client.dart` | native http | 🔎 lint-verified |
| PHP | `php/read_cookies_client.php` | native http | ✅ runtime-verified |
| Ruby | `ruby/read_cookies_client.rb` | native http | ✅ runtime-verified |
| Perl | `perl/ReadCookiesClient.pm` | native http | ✅ runtime-verified |
| PowerShell | `powershell/ReadCookiesClient.ps1` | native http | 🔎 lint-verified |
| Tcl | `tcl/read_cookies_client.tcl` | native http | ✅ runtime-verified |
| Erlang | `erlang/read_cookies_client.erl` | native http | 🔎 lint-verified |
| Elixir | `elixir/read_cookies_client.exs` | native http | 🔎 lint-verified |
| Racket | `racket/read-cookies-client.rkt` | native http | 🔎 lint-verified |
| Guile Scheme | `guile/read-cookies-client.scm` | native http | 🔎 lint-verified |
| Pike | `pike/read_cookies_client.pike` | native http | 🔎 lint-verified |
| Crystal | `crystal/read_cookies_client.cr` | native http | 🔎 lint-verified |
| Nim | `nim/read_cookies_client.nim` | native http | 🔎 lint-verified |
| Zig | `zig/read_cookies_client.zig` | native http | 🔎 lint-verified |
| V | `v/read_cookies_client.v` | native http | 🔎 lint-verified |
| Haxe | `haxe/ReadCookiesClient.hx` | native http | 🔎 lint-verified |
| CoffeeScript | `coffeescript/read-cookies-client.coffee` | native http | 🔎 lint-verified |
| ClojureScript | `clojurescript/read_cookies_client.cljs` | native http | 🔎 lint-verified |
| Hy | `hy/read_cookies_client.hy` | native http | 🔎 lint-verified |
| Smalltalk (Pharo) | `smalltalk-pharo/ReadCookiesClient.st` | native http | 🔎 lint-verified |
| MATLAB | `matlab/read_cookies_client.m` | native http | 🔎 lint-verified |
| Wolfram Language | `wolfram/read_cookies_client.wl` | native http | 🔎 lint-verified |
| SAS | `sas/read_cookies_client.sas` | native http | 🔎 lint-verified |
| ABAP | `abap/read_cookies_client.abap` | native http | 🔎 lint-verified |
| PL/SQL | `plsql/read_cookies_client.sql` | native http | 🔎 lint-verified |
| T-SQL | `tsql/read_cookies_client.sql` | native http | 🔎 lint-verified |
| Excel VBA | `excel-vba/ReadCookiesClient.bas` | native http | 🔎 lint-verified |
| Visual Basic 6 | `vb6/ReadCookiesClient.bas` | native http | 🔎 lint-verified |
| VBScript | `vbscript/read_cookies_client.vbs` | native http | 🔎 lint-verified |
| JScript (WSH) | `jscript-wsh/read_cookies_client.js` | native http | 🔎 lint-verified |
| AutoHotkey | `autohotkey/read_cookies_client.ahk` | native http | 🔎 lint-verified |
| AutoIt | `autoit/read_cookies_client.au3` | native http | 🔎 lint-verified |
| AppleScript | `applescript/read_cookies_client.applescript` | curl subprocess | 🔎 lint-verified |
| JavaScript for Automation | `jxa/read_cookies_client.js` | curl subprocess | 🔎 lint-verified |
| Nushell | `nushell/read_cookies_client.nu` | native http | 🔎 lint-verified |
| Ballerina | `ballerina/read_cookies_client.bal` | native http | 🔎 lint-verified |
| GDScript (Godot) | `gdscript/read_cookies_client.gd` | native http | 🔎 lint-verified |
| Luau (Roblox) | `luau/read_cookies_client.luau` | native http | 🔎 lint-verified |
| GML (GameMaker) | `gml/read_cookies_client.gml` | native http | 🔎 lint-verified |
| REBOL | `rebol/read_cookies_client.r` | native http | 🔎 lint-verified |
| Power Query M | `powerquery-m/ReadCookiesClient.m` | native http | 🔎 lint-verified |
| Apex (Salesforce) | `apex/ReadCookiesClient.cls` | native http | 🔎 lint-verified |
| SuiteScript (NetSuite) | `suitescript/read_cookies_client.js` | native http | 🔎 lint-verified |
| 4D | `4d/read_cookies_client.4dm` | native http | 🔎 lint-verified |
| Bash | `curl.md` | curl subprocess | ✅ runtime-verified |
| zsh | `zsh/read_cookies_client.zsh` | curl subprocess | 🔎 lint-verified |
| fish | `fish/read_cookies_client.fish` | curl subprocess | 🔎 lint-verified |
| Korn shell | `ksh/read_cookies_client.ksh` | curl subprocess | 🔎 lint-verified |
| tcsh | `tcsh/read_cookies_client.csh` | curl subprocess | 🔎 lint-verified |
| Windows batch | `dos-batch/read_cookies_client.bat` | curl subprocess | 🔎 lint-verified |
| Xonsh | `xonsh/read_cookies_client.xsh` | curl subprocess | 🔎 lint-verified |
| AWK (GNU) | `gawk/read_cookies_client.awk` | native http | 🔎 lint-verified |
| R | `r/read_cookies_client.R` | curl subprocess | 🔎 lint-verified |
| Julia | `julia/read_cookies_client.jl` | native http | 🔎 lint-verified |
| Lua | `lua/read_cookies_client.lua` | curl subprocess | 🔎 lint-verified |
| Raku | `raku/read_cookies_client.raku` | curl subprocess | 🔎 lint-verified |
| D | `d/read_cookies_client.d` | curl subprocess | 🔎 lint-verified |
| Haskell | `haskell/ReadCookiesClient.hs` | curl subprocess | 🔎 lint-verified |
| OCaml | `ocaml/read_cookies_client.ml` | curl subprocess | 🔎 lint-verified |
| Common Lisp | `commonlisp/read-cookies-client.lisp` | curl subprocess | 🔎 lint-verified |
| Chicken Scheme | `chicken-scheme/read-cookies-client.scm` | curl subprocess | 🔎 lint-verified |
| Chez Scheme | `chez-scheme/read-cookies-client.ss` | curl subprocess | 🔎 lint-verified |
| Gambit Scheme | `gambit-scheme/read-cookies-client.scm` | curl subprocess | 🔎 lint-verified |
| Factor | `factor/read-cookies-client.factor` | curl subprocess | 🔎 lint-verified |
| Forth | `forth/read_cookies_client.fs` | curl subprocess | 🔎 lint-verified |
| Prolog (SWI) | `prolog/read_cookies_client.pl` | curl subprocess | 🔎 lint-verified |
| Rexx | `rexx/read_cookies_client.rex` | curl subprocess | 🔎 lint-verified |
| Icon | `icon/read_cookies_client.icn` | curl subprocess | 🔎 lint-verified |
| newLISP | `newlisp/read_cookies_client.lsp` | curl subprocess | 🔎 lint-verified |
| Io | `io/read_cookies_client.io` | native http | 🔎 lint-verified |
| Vala | `vala/read_cookies_client.vala` | curl subprocess | 🔎 lint-verified |
| Eiffel | `eiffel/read_cookies_client.e` | curl subprocess | 🔎 lint-verified |
| C | `c/read_cookies_client.c` | curl subprocess | 🔎 lint-verified |
| C++ | `cpp/read_cookies_client.cpp` | curl subprocess | 🔎 lint-verified |
| Rust | `rust/read_cookies_client.rs` | curl subprocess | ✅ runtime-verified |
| FreeBASIC | `freebasic/read_cookies_client.bas` | curl subprocess | 🔎 lint-verified |
| Pony | `pony/read_cookies_client.pony` | curl subprocess | 🔎 lint-verified |
| Wren | `wren/read_cookies_client.wren` | curl subprocess | 🔎 lint-verified |
| Janet | `janet/read_cookies_client.janet` | curl subprocess | 🔎 lint-verified |
| Fennel | `fennel/read_cookies_client.fnl` | curl subprocess | 🔎 lint-verified |
| Fortran | `fortran/read_cookies_client.f90` | curl subprocess | 🔎 lint-verified |
| Ada | `ada/read_cookies_client.adb` | curl subprocess | 🔎 lint-verified |
| COBOL | `cobol/read_cookies_client.cbl` | curl subprocess | 🔎 lint-verified |
| Make | `make/ReadCookiesClient.mk` | curl subprocess | 🔎 lint-verified |
| CMake | `cmake/ReadCookiesClient.cmake` | curl subprocess | 🔎 lint-verified |
| Nix | `nix/read_cookies_client.nix` | curl subprocess | 🔎 lint-verified |

Adding a language: create the client dir/file, add an entry to LANGS in
lint.mjs, then run `node sdk/lint.mjs --write` (enforces exactly 100 entries
and regenerates this index + manifest.json). Runtime-verify with
`node sdk/verify.mjs` when a toolchain is available.
