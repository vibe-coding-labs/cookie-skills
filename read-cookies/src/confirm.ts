/**
 * One gate for every plaintext-revealing act: `cookies --reveal`,
 * `keys --reveal`, `export` without a passphrase.
 *
 * The pattern is the one `authorize approve` established: show what is about
 * to happen, require a typed "yes" in a terminal, and accept `--yes` only as
 * the explicit scripted form of that consent. A non-interactive session with
 * neither refuses — an agent cannot consent on the user's behalf.
 */
import { createInterface } from "node:readline/promises";

export type PlaintextAction = "cookies --reveal" | "localStorage values" | "plaintext export";

export class ConfirmationRequired extends Error {
  constructor(action: PlaintextAction | string) {
    super(
      `refusing to disclose plaintext (${action}) in a non-interactive session — ` +
      `the user must confirm; re-run with --yes after they did`,
    );
    this.name = "ConfirmationRequired";
  }
}

export interface ConfirmOptions {
  /** The user already consented out of band (`--yes` in scripts). */
  confirmed: boolean;
  /** What the terminal shows before reading the answer. */
  question: string;
  /** Read the answer from here; defaults to the process's stdin. Tests inject a stream. */
  input?: { isTTY?: boolean } & AsyncIterable<unknown>;
  /** Render the question here; defaults to the process's stdout. */
  output?: NodeJS.WritableStream;
}

/**
 * Resolve consent. Returns true when the caller may proceed. In a TTY it
 * prompts; anything but "yes"/"y" (or a closed stdin) returns false so the
 * caller can abort cleanly (exit 0, nothing disclosed).
 */
export async function confirmPlaintext(action: PlaintextAction | string, options: ConfirmOptions): Promise<boolean> {
  if (options.confirmed) return true;
  const input = options.input ?? process.stdin;
  const output = options.output ?? process.stdout;
  if (!input.isTTY) throw new ConfirmationRequired(action);
  const rl = createInterface({
    input: input as NodeJS.ReadableStream,
    output,
    terminal: true,
  });
  // A terminal that disappears (closed stdin, Ctrl-D) must count as "no", not
  // as a hang: race the answer against the interface closing.
  const asked = rl.question(options.question);
  const closed = new Promise<null>((resolve) => rl.once("close", () => resolve(null)));
  let answer: string | null;
  try {
    answer = await Promise.race([asked.then((a) => a.trim().toLowerCase()), closed]);
  } catch {
    rl.close();
    return false;
  }
  rl.close();
  return answer === "yes" || answer === "y";
}
