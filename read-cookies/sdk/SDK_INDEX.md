# read-cookies SDK Index — 100 languages

Every entry is a thin, dependency-free client for the local daemon's HTTP API
(see ../docs/api.md). Two transport styles:

- **native http** — the language's standard-library HTTP stack
- **curl subprocess** — shells out to the macOS system curl (always present);
  used where the language has no native HTTP(S) client in its stdlib

Auth: `Authorization: Bearer <token>` from `~/.read-cookies/token`.
Overridable via `READ_COOKIES_BASE_URL` / `READ_COOKIES_TOKEN` / `READ_COOKIES_TOKEN_FILE`.

| Language | 文档 | Client | Transport | Status |
|---|---|---|---|
| Python | [doc](python/README.md) | `python/read_cookies_client.py` | native http | ✅ runtime-verified |
| JavaScript (Node.js) | [doc](node/README.md) | `node/read-cookies-client.mjs` | native http | ✅ runtime-verified |
| TypeScript (Deno) | [doc](deno/README.md) | `deno/read_cookies.ts` | native http | 🔎 lint-verified |
| Go | [doc](go/README.md) | `go/readcookies.go` | native http | ✅ runtime-verified |
| Java | [doc](java/README.md) | `java/ReadCookiesClient.java` | native http | 🔎 lint-verified |
| Kotlin | [doc](kotlin/README.md) | `kotlin/ReadCookiesClient.kt` | native http | 🔎 lint-verified |
| Scala | [doc](scala/README.md) | `scala/ReadCookiesClient.scala` | native http | 🔎 lint-verified |
| Groovy | [doc](groovy/README.md) | `groovy/ReadCookiesClient.groovy` | native http | 🔎 lint-verified |
| Clojure | [doc](clojure/README.md) | `clojure/read_cookies_client.clj` | native http | 🔎 lint-verified |
| C# | [doc](csharp/README.md) | `csharp/ReadCookiesClient.cs` | native http | 🔎 lint-verified |
| F# | [doc](fsharp/README.md) | `fsharp/ReadCookiesClient.fs` | native http | 🔎 lint-verified |
| Visual Basic .NET | [doc](vbnet/README.md) | `vbnet/ReadCookiesClient.vb` | native http | 🔎 lint-verified |
| Swift | [doc](swift/README.md) | `swift/ReadCookiesClient.swift` | native http | ✅ runtime-verified |
| Objective-C | [doc](objectivec/README.md) | `objectivec/ReadCookiesClient.m` | native http | 🔎 lint-verified |
| Dart | [doc](dart/README.md) | `dart/read_cookies_client.dart` | native http | 🔎 lint-verified |
| PHP | [doc](php/README.md) | `php/read_cookies_client.php` | native http | ✅ runtime-verified |
| Ruby | [doc](ruby/README.md) | `ruby/read_cookies_client.rb` | native http | ✅ runtime-verified |
| Perl | [doc](perl/README.md) | `perl/ReadCookiesClient.pm` | native http | ✅ runtime-verified |
| PowerShell | [doc](powershell/README.md) | `powershell/ReadCookiesClient.ps1` | native http | 🔎 lint-verified |
| Tcl | [doc](tcl/README.md) | `tcl/read_cookies_client.tcl` | native http | ✅ runtime-verified |
| Erlang | [doc](erlang/README.md) | `erlang/read_cookies_client.erl` | native http | 🔎 lint-verified |
| Elixir | [doc](elixir/README.md) | `elixir/read_cookies_client.exs` | native http | 🔎 lint-verified |
| Racket | [doc](racket/README.md) | `racket/read-cookies-client.rkt` | native http | 🔎 lint-verified |
| Guile Scheme | [doc](guile/README.md) | `guile/read-cookies-client.scm` | native http | 🔎 lint-verified |
| Pike | [doc](pike/README.md) | `pike/read_cookies_client.pike` | native http | 🔎 lint-verified |
| Crystal | [doc](crystal/README.md) | `crystal/read_cookies_client.cr` | native http | 🔎 lint-verified |
| Nim | [doc](nim/README.md) | `nim/read_cookies_client.nim` | native http | 🔎 lint-verified |
| Zig | [doc](zig/README.md) | `zig/read_cookies_client.zig` | native http | 🔎 lint-verified |
| V | [doc](v/README.md) | `v/read_cookies_client.v` | native http | 🔎 lint-verified |
| Haxe | [doc](haxe/README.md) | `haxe/ReadCookiesClient.hx` | native http | 🔎 lint-verified |
| CoffeeScript | [doc](coffeescript/README.md) | `coffeescript/read-cookies-client.coffee` | native http | 🔎 lint-verified |
| ClojureScript | [doc](clojurescript/README.md) | `clojurescript/read_cookies_client.cljs` | native http | 🔎 lint-verified |
| Hy | [doc](hy/README.md) | `hy/read_cookies_client.hy` | native http | 🔎 lint-verified |
| Smalltalk (Pharo) | [doc](smalltalk-pharo/README.md) | `smalltalk-pharo/ReadCookiesClient.st` | native http | 🔎 lint-verified |
| MATLAB | [doc](matlab/README.md) | `matlab/read_cookies_client.m` | native http | 🔎 lint-verified |
| Wolfram Language | [doc](wolfram/README.md) | `wolfram/read_cookies_client.wl` | native http | 🔎 lint-verified |
| SAS | [doc](sas/README.md) | `sas/read_cookies_client.sas` | native http | 🔎 lint-verified |
| ABAP | [doc](abap/README.md) | `abap/read_cookies_client.abap` | native http | 🔎 lint-verified |
| PL/SQL | [doc](plsql/README.md) | `plsql/read_cookies_client.sql` | native http | 🔎 lint-verified |
| T-SQL | [doc](tsql/README.md) | `tsql/read_cookies_client.sql` | native http | 🔎 lint-verified |
| Excel VBA | [doc](excel-vba/README.md) | `excel-vba/ReadCookiesClient.bas` | native http | 🔎 lint-verified |
| Visual Basic 6 | [doc](vb6/README.md) | `vb6/ReadCookiesClient.bas` | native http | 🔎 lint-verified |
| VBScript | [doc](vbscript/README.md) | `vbscript/read_cookies_client.vbs` | native http | 🔎 lint-verified |
| JScript (WSH) | [doc](jscript-wsh/README.md) | `jscript-wsh/read_cookies_client.js` | native http | 🔎 lint-verified |
| AutoHotkey | [doc](autohotkey/README.md) | `autohotkey/read_cookies_client.ahk` | native http | 🔎 lint-verified |
| AutoIt | [doc](autoit/README.md) | `autoit/read_cookies_client.au3` | native http | 🔎 lint-verified |
| AppleScript | [doc](applescript/README.md) | `applescript/read_cookies_client.applescript` | curl subprocess | 🔎 lint-verified |
| JavaScript for Automation | [doc](jxa/README.md) | `jxa/read_cookies_client.js` | curl subprocess | 🔎 lint-verified |
| Nushell | [doc](nushell/README.md) | `nushell/read_cookies_client.nu` | native http | 🔎 lint-verified |
| Ballerina | [doc](ballerina/README.md) | `ballerina/read_cookies_client.bal` | native http | 🔎 lint-verified |
| GDScript (Godot) | [doc](gdscript/README.md) | `gdscript/read_cookies_client.gd` | native http | 🔎 lint-verified |
| Luau (Roblox) | [doc](luau/README.md) | `luau/read_cookies_client.luau` | native http | 🔎 lint-verified |
| GML (GameMaker) | [doc](gml/README.md) | `gml/read_cookies_client.gml` | native http | 🔎 lint-verified |
| REBOL | [doc](rebol/README.md) | `rebol/read_cookies_client.r` | native http | 🔎 lint-verified |
| Power Query M | [doc](powerquery-m/README.md) | `powerquery-m/ReadCookiesClient.m` | native http | 🔎 lint-verified |
| Apex (Salesforce) | [doc](apex/README.md) | `apex/ReadCookiesClient.cls` | native http | 🔎 lint-verified |
| SuiteScript (NetSuite) | [doc](suitescript/README.md) | `suitescript/read_cookies_client.js` | native http | 🔎 lint-verified |
| 4D | [doc](4d/README.md) | `4d/read_cookies_client.4dm` | native http | 🔎 lint-verified |
| Bash | [doc](README.md) | `curl.md` | curl subprocess | ✅ runtime-verified |
| zsh | [doc](zsh/README.md) | `zsh/read_cookies_client.zsh` | curl subprocess | 🔎 lint-verified |
| fish | [doc](fish/README.md) | `fish/read_cookies_client.fish` | curl subprocess | 🔎 lint-verified |
| Korn shell | [doc](ksh/README.md) | `ksh/read_cookies_client.ksh` | curl subprocess | 🔎 lint-verified |
| tcsh | [doc](tcsh/README.md) | `tcsh/read_cookies_client.csh` | curl subprocess | 🔎 lint-verified |
| Windows batch | [doc](dos-batch/README.md) | `dos-batch/read_cookies_client.bat` | curl subprocess | 🔎 lint-verified |
| Xonsh | [doc](xonsh/README.md) | `xonsh/read_cookies_client.xsh` | curl subprocess | 🔎 lint-verified |
| AWK (GNU) | [doc](gawk/README.md) | `gawk/read_cookies_client.awk` | native http | 🔎 lint-verified |
| R | [doc](r/README.md) | `r/read_cookies_client.R` | curl subprocess | 🔎 lint-verified |
| Julia | [doc](julia/README.md) | `julia/read_cookies_client.jl` | native http | 🔎 lint-verified |
| Lua | [doc](lua/README.md) | `lua/read_cookies_client.lua` | curl subprocess | 🔎 lint-verified |
| Raku | [doc](raku/README.md) | `raku/read_cookies_client.raku` | curl subprocess | 🔎 lint-verified |
| D | [doc](d/README.md) | `d/read_cookies_client.d` | curl subprocess | 🔎 lint-verified |
| Haskell | [doc](haskell/README.md) | `haskell/ReadCookiesClient.hs` | curl subprocess | 🔎 lint-verified |
| OCaml | [doc](ocaml/README.md) | `ocaml/read_cookies_client.ml` | curl subprocess | 🔎 lint-verified |
| Common Lisp | [doc](commonlisp/README.md) | `commonlisp/read-cookies-client.lisp` | curl subprocess | 🔎 lint-verified |
| Chicken Scheme | [doc](chicken-scheme/README.md) | `chicken-scheme/read-cookies-client.scm` | curl subprocess | 🔎 lint-verified |
| Chez Scheme | [doc](chez-scheme/README.md) | `chez-scheme/read-cookies-client.ss` | curl subprocess | 🔎 lint-verified |
| Gambit Scheme | [doc](gambit-scheme/README.md) | `gambit-scheme/read-cookies-client.scm` | curl subprocess | 🔎 lint-verified |
| Factor | [doc](factor/README.md) | `factor/read-cookies-client.factor` | curl subprocess | 🔎 lint-verified |
| Forth | [doc](forth/README.md) | `forth/read_cookies_client.fs` | curl subprocess | 🔎 lint-verified |
| Prolog (SWI) | [doc](prolog/README.md) | `prolog/read_cookies_client.pl` | curl subprocess | 🔎 lint-verified |
| Rexx | [doc](rexx/README.md) | `rexx/read_cookies_client.rex` | curl subprocess | 🔎 lint-verified |
| Icon | [doc](icon/README.md) | `icon/read_cookies_client.icn` | curl subprocess | 🔎 lint-verified |
| newLISP | [doc](newlisp/README.md) | `newlisp/read_cookies_client.lsp` | curl subprocess | 🔎 lint-verified |
| Io | [doc](io/README.md) | `io/read_cookies_client.io` | native http | 🔎 lint-verified |
| Vala | [doc](vala/README.md) | `vala/read_cookies_client.vala` | curl subprocess | 🔎 lint-verified |
| Eiffel | [doc](eiffel/README.md) | `eiffel/read_cookies_client.e` | curl subprocess | 🔎 lint-verified |
| C | [doc](c/README.md) | `c/read_cookies_client.c` | curl subprocess | ✅ runtime-verified |
| C++ | [doc](cpp/README.md) | `cpp/read_cookies_client.cpp` | curl subprocess | ✅ runtime-verified |
| Rust | [doc](rust/README.md) | `rust/read_cookies_client.rs` | curl subprocess | ✅ runtime-verified |
| FreeBASIC | [doc](freebasic/README.md) | `freebasic/read_cookies_client.bas` | curl subprocess | 🔎 lint-verified |
| Pony | [doc](pony/README.md) | `pony/read_cookies_client.pony` | curl subprocess | 🔎 lint-verified |
| Wren | [doc](wren/README.md) | `wren/read_cookies_client.wren` | curl subprocess | 🔎 lint-verified |
| Janet | [doc](janet/README.md) | `janet/read_cookies_client.janet` | curl subprocess | 🔎 lint-verified |
| Fennel | [doc](fennel/README.md) | `fennel/read_cookies_client.fnl` | curl subprocess | 🔎 lint-verified |
| Fortran | [doc](fortran/README.md) | `fortran/read_cookies_client.f90` | curl subprocess | 🔎 lint-verified |
| Ada | [doc](ada/README.md) | `ada/read_cookies_client.adb` | curl subprocess | 🔎 lint-verified |
| COBOL | [doc](cobol/README.md) | `cobol/read_cookies_client.cbl` | curl subprocess | 🔎 lint-verified |
| Make | [doc](make/README.md) | `make/ReadCookiesClient.mk` | curl subprocess | 🔎 lint-verified |
| CMake | [doc](cmake/README.md) | `cmake/ReadCookiesClient.cmake` | curl subprocess | 🔎 lint-verified |
| Nix | [doc](nix/README.md) | `nix/read_cookies_client.nix` | curl subprocess | 🔎 lint-verified |

Adding a language: create the client dir/file, add an entry to LANGS in
lint.mjs, then run `node sdk/lint.mjs --write` (enforces exactly 100 entries
and regenerates this index + manifest.json). Runtime-verify with
`node sdk/verify.mjs` when a toolchain is available.
