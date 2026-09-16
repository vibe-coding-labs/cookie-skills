/**
 * Retrieve a Chromium browser's "Safe Storage" secret from the macOS login
 * Keychain via the `security` CLI — the same route HackBrowserData's
 * SecurityCmdRetriever uses (`security find-generic-password -wa <account>`).
 *
 * First access pops a GUI consent dialog ("xxx wants to access your keychain");
 * the user must click Allow / Always Allow. A user denial exits non-zero with
 * empty stderr, which we surface explicitly.
 */
import { execFile } from "node:child_process";

const SECURITY_TIMEOUT_MS = 30_000;

function runSecurity(args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(
      "security",
      args,
      { timeout: SECURITY_TIMEOUT_MS, encoding: "utf8", maxBuffer: 1 << 16 },
      (err, stdout, stderr) => {
        if (err) {
          const timedOut = (err as { killed?: boolean }).killed === true;
          const detail = stderr.trim();
          if (timedOut) {
            reject(new Error(`security command timed out after ${SECURITY_TIMEOUT_MS / 1000}s (waiting for Keychain approval?)`));
          } else if (detail === "") {
            reject(new Error("security command failed with no output (likely: Keychain access denied by user, or item not found)"));
          } else {
            reject(new Error(`security command failed: ${detail}`));
          }
          return;
        }
        const detail = stderr.trim();
        if (detail !== "") {
          reject(new Error(`security command reported: ${detail}`));
          return;
        }
        resolve(stdout);
      },
    );
  });
}

/**
 * Look up the Safe Storage secret for a browser. Tries the account selector
 * first ("Chrome"), then the service selector ("<label> Safe Storage").
 * Returns the raw secret bytes (trimmed), ready for PBKDF2 key derivation.
 */
export async function getSafeStorageSecret(account: string, serviceName: string): Promise<Buffer> {
  let stdout: string;
  try {
    stdout = await runSecurity(["find-generic-password", "-wa", account]);
  } catch (byAccount) {
    const service = `${serviceName} Safe Storage`;
    try {
      stdout = await runSecurity(["find-generic-password", "-ws", service]);
    } catch (byService) {
      const first = byAccount instanceof Error ? byAccount.message : String(byAccount);
      const second = byService instanceof Error ? byService.message : String(byService);
      throw new Error(`Keychain lookup failed for "${account}" / service "${service}": ${first}; fallback: ${second}`);
    }
  }
  const secret = stdout.trim();
  if (secret.length === 0) {
    throw new Error(`Keychain returned an empty secret for "${account}"`);
  }
  return Buffer.from(secret, "utf8");
}
