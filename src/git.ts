/**
 * Git process helpers: run a command, collect its text, and split its NUL-
 * terminated output.
 * @see https://git-scm.com/docs/git
 */
import { spawn } from "node:child_process";

const MAX_STDERR_BYTES = 8 * 1024;

/** Returned by a handler to stop reading and kill git. */
export const STOP = Symbol("STOP");

/** What a chunk or token handler may return. */
export type Visit = void | typeof STOP;

export type GitHistoryErrorCode =
  | "SPAWN_FAILED"
  | "GIT_FAILED"
  | "SHALLOW_CLONE"
  | "UNEXPECTED_OUTPUT";

/** Thrown for every failure that comes from git or from reading its output. */
export class GitHistoryError extends Error {
  readonly code: GitHistoryErrorCode;

  constructor(code: GitHistoryErrorCode, message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "GitHistoryError";
    this.code = code;
  }
}

/**
 * Runs git and feeds stdout to `onChunk`. Returning `STOP` kills git and ends
 * the run without an error. A non-zero exit becomes `GitHistoryError`.
 */
export async function runGit(
  cwd: string,
  args: readonly string[],
  onChunk: (chunk: Buffer) => Visit,
): Promise<void> {
  const child = spawn("git", [...args], { cwd, stdio: ["ignore", "pipe", "pipe"] });

  const stderrChunks: Buffer[] = [];
  let stderrBytes = 0;
  child.stderr.on("data", (chunk: Buffer) => {
    if (stderrBytes >= MAX_STDERR_BYTES) return;
    stderrChunks.push(chunk);
    stderrBytes += chunk.length;
  });

  // Resolves with the spawn error, or with undefined once the process has closed.
  const closed = new Promise<Error | undefined>((resolve) => {
    child.once("error", (error) => {
      // A process that never started cannot end its stdout, so close it explicitly.
      child.stdout.destroy();
      resolve(error);
    });
    child.once("close", () => resolve(undefined));
  });

  const spawnFailed = (error: Error): GitHistoryError =>
    new GitHistoryError(
      "SPAWN_FAILED",
      `Unable to start git (is it installed, and does the working directory exist?): ${error.message}`,
      { cause: error },
    );

  let stoppedEarly = false;
  try {
    for await (const chunk of child.stdout) {
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk));
      if (onChunk(buffer) === STOP) {
        stoppedEarly = true;
        child.kill();
        break;
      }
    }
  } catch (error) {
    child.kill();
    const failure = await closed;
    throw failure === undefined ? error : spawnFailed(failure);
  }

  const failure = await closed;
  if (failure !== undefined) throw spawnFailed(failure);

  if (!stoppedEarly && child.exitCode !== 0) {
    const detail = Buffer.concat(stderrChunks)
      .subarray(0, MAX_STDERR_BYTES)
      .toString("utf8")
      .trim();
    const status =
      child.exitCode === null
        ? `signal ${child.signalCode ?? "unknown"}`
        : `exit code ${child.exitCode}`;
    throw new GitHistoryError(
      "GIT_FAILED",
      `git ${args[0] ?? ""} failed (${status})${detail === "" ? "" : `: ${detail}`}`,
    );
  }
}

/** Runs git and returns its whole stdout as text. */
export async function gitText(cwd: string, args: readonly string[]): Promise<string> {
  const chunks: Buffer[] = [];
  await runGit(cwd, args, (chunk) => {
    chunks.push(chunk);
  });
  return Buffer.concat(chunks).toString("utf8");
}

/**
 * Splits stdout on NUL bytes before decoding, so a multi-byte character cut
 * across two chunks is never broken. Returning `STOP` from `onToken` stops git.
 * @see https://git-scm.com/docs/git-log#Documentation/git-log.txt--z
 */
export async function forEachNulToken(
  cwd: string,
  args: readonly string[],
  onToken: (token: string) => Visit,
): Promise<void> {
  let pending: Buffer = Buffer.alloc(0);
  let stopped = false;

  await runGit(cwd, args, (chunk) => {
    const input = pending.length > 0 ? Buffer.concat([pending, chunk]) : chunk;
    let start = 0;
    for (let end = input.indexOf(0, start); end !== -1; end = input.indexOf(0, start)) {
      if (onToken(input.toString("utf8", start, end)) === STOP) {
        stopped = true;
        return STOP;
      }
      start = end + 1;
    }
    pending = start < input.length ? Buffer.from(input.subarray(start)) : Buffer.alloc(0);
    return undefined;
  });

  if (!stopped && pending.length > 0) {
    onToken(pending.toString("utf8"));
  }
}
