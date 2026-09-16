# read-cookies SDK for Nix (pkgs: builtins.fetchurl cannot POST — curl runner).
# Daemon: node src/cli.ts serve — docs: read-cookies/docs/api.md
#
#   nix shell nixpkgs#curl -c curl -s -X POST http://127.0.0.1:7666/v1/cookies/count \
#     -H "content-type: application/json" \
#     -H "authorization: Bearer $(cat ~/.read-cookies/token)" \
#     --data-binary '{"browser":"chrome"}'
# Endpoint /v1/cookies/count counts only; /v1/request proxies an HTTP request
# with browser cookies injected server-side (see docs/api.md for the spec).
{
  perSystem = { pkgs, ... }: {
    packages.read-cookies-count =
      let spec = builtins.toJSON { browser = "chrome"; }; in
      pkgs.writeShellScript "read-cookies-count" ''
        exec ${pkgs.curl}/bin/curl -s -X POST "http://127.0.0.1:7666/v1/cookies/count" \
          -H "content-type: application/json" \
          -H "authorization: Bearer $(cat $HOME/.read-cookies/token)" \
          --data-binary '${spec}'
      '';
  };
}
