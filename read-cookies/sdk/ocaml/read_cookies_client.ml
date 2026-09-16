(* read-cookies SDK for OCaml (Unix.open_process — no HTTP in the stdlib).
 * Daemon: node src/cli.ts serve — docs: read-cookies/docs/api.md
 * Build & run: ocamlfind ocamlopt -package unix -linkpkg read_cookies_client.ml -o rcc 2>/dev/null || ocaml read_cookies_client.ml *)
let base_url = try Sys.getenv "READ_COOKIES_BASE_URL" with Not_found -> "http://127.0.0.1:7666"

let token () =
  match Sys.getenv_opt "READ_COOKIES_TOKEN" with
  | Some t -> t
  | None ->
      let file = match Sys.getenv_opt "READ_COOKIES_TOKEN_FILE" with
        | Some f -> f
        | None -> Sys.getenv "HOME" ^ "/.read-cookies/token" in
      let ic = open_in file in
      let n = in_channel_length ic in
      let s = really_input_string ic n in
      close_in ic;
      String.trim s

(* Proxy an HTTP request with matching browser cookies injected server-side. *)
let post path json_body =
  let cmd = Printf.sprintf
      "curl -s -X POST '%s%s' -H 'content-type: application/json' -H 'authorization: Bearer %s' --data-binary '%s'"
      base_url path (token ()) json_body in
  let ic = Unix.open_process_in cmd in
  let out = input_line ic in
  close_in ic;
  out

let request spec_json = post "/v1/request" spec_json
(* Cookie counts only (never names/values). *)
let count spec_json = post "/v1/cookies/count" spec_json

let () = print_endline (count "{\"browser\":\"chrome\"}")
  let cmd = Printf.sprintf
      "curl -s -X POST '%s%s' -H 'content-type: application/json' -H 'authorization: Bearer %s' --data-binary '%s'"
      base_url path (token ()) json_body in
  let ic = Unix.open_process_in cmd in
  let out = input_line ic in
  close_in ic;
  out

let () = print_endline (count "{\"browser\":\"chrome\"}")
