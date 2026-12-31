/**
 * Parses `git log --name-status -z` and records the newest commit for every
 * tracked path. See https://git-scm.com/docs/git-log for the flags below.
 */
import { forEachNulToken, GitHistoryError, STOP, type Visit } from "./git.js";

/** The newest commit that touched a file. */
export interface StoredUpdate {
  readonly timestamp: number;
  readonly author: string;
  readonly hash: string;
}

type Phase = "hash" | "timestamp" | "author" | "status" | "path";

const HASH_PATTERN = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/i;
const STATUS_PATTERN = /^[ACDMRTUXB]\d*$/;
const MAX_TIMESTAMP_MS = 8_640_000_000_000_000;

/**
 * `--diff-merges=first-parent` lists, for a merge, only what it changed against
 * the first parent. `-m` would also diff against the other parents and credit
 * the merge with files that the first parent had changed long before.
 */
const LOG_ARGS = [
  "log",
  "--no-show-signature",
  "--root",
  "--date-order",
  "--diff-merges=first-parent",
  "--no-renames",
  "--name-status",
  "-z",
  "--encoding=UTF-8",
  "--format=%H%x00%at%x00%an",
] as const;

function stripLineBreaks(value: string): string {
  return value.replace(/^[\r\n]+|[\r\n]+$/g, "");
}

function unexpected(what: string): GitHistoryError {
  return new GitHistoryError("UNEXPECTED_OUTPUT", `Unexpected ${what} in git log output`);
}

/**
 * Walks the history from newest to oldest and records, for every tracked path,
 * the first commit that touches it. Stops as soon as every path is found.
 */
export async function readHistory(
  root: string,
  tracked: ReadonlySet<string>,
): Promise<Map<string, StoredUpdate>> {
  const updates = new Map<string, StoredUpdate>();
  let phase: Phase = "hash";
  let hash = "";
  let timestamp = 0;
  let current: StoredUpdate | undefined;

  await forEachNulToken(root, LOG_ARGS, (token): Visit => {
    switch (phase) {
      case "hash": {
        const value = stripLineBreaks(token);
        if (value === "") return;
        if (!HASH_PATTERN.test(value)) throw unexpected("commit hash");
        hash = value;
        phase = "timestamp";
        return;
      }
      case "timestamp": {
        const value = stripLineBreaks(token);
        if (!/^-?\d+$/.test(value)) throw unexpected("commit timestamp");
        const seconds = Number(value);
        const millis = seconds * 1000;
        if (!Number.isSafeInteger(seconds) || Math.abs(millis) > MAX_TIMESTAMP_MS) {
          throw new GitHistoryError(
            "UNEXPECTED_OUTPUT",
            "Commit timestamp is outside the supported range",
          );
        }
        timestamp = millis;
        phase = "author";
        return;
      }
      case "author":
        current = { hash, timestamp, author: token.replace(/[\r\n]+$/, "") };
        phase = "status";
        return;
      case "status": {
        const status = stripLineBreaks(token);
        if (status === "") return;
        // A commit without file changes, or the repeated header of a merge,
        // is followed directly by the next hash.
        if (HASH_PATTERN.test(status)) {
          hash = status;
          current = undefined;
          phase = "timestamp";
          return;
        }
        if (!STATUS_PATTERN.test(status)) throw unexpected("file status");
        phase = "path";
        return;
      }
      case "path":
        if (current !== undefined && tracked.has(token) && !updates.has(token)) {
          updates.set(token, current);
          if (updates.size === tracked.size) return STOP;
        }
        phase = "status";
        return;
    }
  });

  return updates;
}
