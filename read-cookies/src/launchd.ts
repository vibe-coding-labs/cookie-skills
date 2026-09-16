/**
 * launchd integration: install/uninstall a LaunchAgent that keeps the daemon
 * alive across logins (KeepAlive + RunAtLoad). Rendering is pure and unit
 * tested; installation shells out to `launchctl bootstrap/bootout` for the
 * current GUI session.
 */
import { execFileSync } from "node:child_process";
import { existsSync, writeFileSync, unlinkSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export const LAUNCH_AGENT_ID = "com.read-cookies.daemon";
export function launchAgentPath(): string {
  return join(homedir(), "Library", "LaunchAgents", `${LAUNCH_AGENT_ID}.plist`);
}

export function renderPlist(opts: { nodePath: string; skillDir: string; port: number }): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${LAUNCH_AGENT_ID}</string>
  <key>ProgramArguments</key>
  <array>
    <string>${opts.nodePath}</string>
    <string>${join(opts.skillDir, "src", "cli.ts")}</string>
    <string>serve</string>
    <string>--port</string>
    <string>${opts.port}</string>
  </array>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <true/>
  <key>ProcessType</key>
  <string>Background</string>
  <key>StandardErrorPath</key>
  <string>${join(process.env.READ_COOKIES_HOME ?? join(homedir(), ".read-cookies"), "daemon.stderr.log")}</string>
</dict>
</plist>
`;
}

export function installService(opts: { nodePath: string; skillDir: string; port: number }): string {
  const plist = renderPlist(opts);
  const path = launchAgentPath();
  writeFileSync(path, plist, { mode: 0o644 });
  const uid = process.getuid?.() ?? 501;
  try {
    execFileSync("launchctl", ["bootout", `gui/${uid}/${LAUNCH_AGENT_ID}`], { stdio: "ignore" });
  } catch { /* not loaded yet — fine */ }
  execFileSync("launchctl", ["bootstrap", `gui/${uid}`, path]);
  return path;
}

export function uninstallService(): void {
  const path = launchAgentPath();
  const uid = process.getuid?.() ?? 501;
  try {
    execFileSync("launchctl", ["bootout", `gui/${uid}/${LAUNCH_AGENT_ID}`], { stdio: "ignore" });
  } catch { /* not loaded */ }
  if (existsSync(path)) unlinkSync(path);
}
