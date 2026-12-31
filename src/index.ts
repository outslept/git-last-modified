/**
 * Public API. Resolves the repository once per instance, lists the files at
 * HEAD once, and reads history lazily on the first lookup.
 */
import { realpath } from "node:fs/promises";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import { forEachNulToken, GitHistoryError, gitText } from "./git.js";
import { readHistory, type StoredUpdate } from "./history.js";

export { GitHistoryError, type GitHistoryErrorCode } from "./git.js";

export interface GitHistoryOptions {
  /** Directory inside the repository. Defaults to `process.cwd()`. */
  readonly cwd?: string;
  /** Allow a shallow clone. Dates then point at the shallow boundary commit. */
  readonly allowShallow?: boolean;
}

/** The newest commit that touched a file. */
export interface LastUpdatedInfo {
  /** Author date of the commit. */
  readonly date: Date;
  /** The same moment in milliseconds since epoch. */
  readonly timestamp: number;
  /** Author name as recorded in the commit, without `.mailmap`. */
  readonly author: string;
  /** Full commit hash (40 SHA-1 or 64 SHA-256 hex digits). */
  readonly hash: string;
}

export interface GitHistory {
  /** The newest commit that touched the file, or `null` if it has no history at HEAD. */
  get(filePath: string): Promise<LastUpdatedInfo | null>;
  /** Every file at HEAD that has history, keyed by its path relative to the repository root. */
  getAll(): Promise<Map<string, LastUpdatedInfo>>;
  /** Alias of `get`. */
  getLastUpdatedInfo(filePath: string): Promise<LastUpdatedInfo | null>;
}

interface Repository {
  readonly root: string;
  /** Paths of the files in the HEAD tree, with `/` separators. */
  readonly files: ReadonlySet<string>;
}

/** Runs `load` once and caches the result. A failure is not cached. */
function lazy<T>(load: () => Promise<T>): () => Promise<T> {
  let promise: Promise<T> | undefined;
  return () =>
    (promise ??= load().catch((error: unknown) => {
      promise = undefined;
      throw error;
    }));
}

async function realpathOr(path: string): Promise<string> {
  try {
    return await realpath(path);
  } catch {
    return path;
  }
}

function stripTrailingNewline(value: string): string {
  if (value.endsWith("\r\n")) return value.slice(0, -2);
  if (value.endsWith("\n")) return value.slice(0, -1);
  return value;
}

async function headExists(root: string): Promise<boolean> {
  try {
    await gitText(root, ["rev-parse", "--verify", "-q", "HEAD"]);
    return true;
  } catch (error) {
    // An unborn HEAD exits with 1. Anything else is a real failure.
    if (error instanceof GitHistoryError && error.code === "GIT_FAILED") return false;
    throw error;
  }
}

async function listFilesAtHead(root: string): Promise<Set<string>> {
  const files = new Set<string>();
  await forEachNulToken(root, ["ls-tree", "-r", "-z", "--name-only", "HEAD"], (file) => {
    files.add(file);
  });
  return files;
}

function toInfo(update: StoredUpdate): LastUpdatedInfo {
  return {
    date: new Date(update.timestamp),
    timestamp: update.timestamp,
    author: update.author,
    hash: update.hash,
  };
}

/**
 * Creates a reader for "last updated" data. The repository and the history are
 * read once, on first use, and cached for the lifetime of the object.
 */
export function createGitHistory(options: GitHistoryOptions = {}): GitHistory {
  const cwd = resolve(options.cwd ?? process.cwd());

  const loadRepository = lazy(async (): Promise<Repository> => {
    const output = await gitText(await realpathOr(cwd), [
      "rev-parse",
      "--show-toplevel",
      "--is-shallow-repository",
    ]);
    const text = stripTrailingNewline(output);
    const split = text.lastIndexOf("\n");
    if (split === -1) {
      throw new GitHistoryError("UNEXPECTED_OUTPUT", "Unexpected output from git rev-parse");
    }
    const root = resolve(text.slice(0, split).replace(/\r$/, ""));

    if (text.slice(split + 1).trim() === "true" && options.allowShallow !== true) {
      throw new GitHistoryError(
        "SHALLOW_CLONE",
        "Shallow git checkout: last-updated dates would be wrong for every file. " +
          "Fetch the full history first (git fetch --unshallow, or fetch-depth: 0 in CI).",
      );
    }

    const files = (await headExists(root)) ? await listFilesAtHead(root) : new Set<string>();
    return { root, files };
  });

  const loadHistory = lazy(async (): Promise<Map<string, StoredUpdate>> => {
    const { root, files } = await loadRepository();
    return files.size === 0 ? new Map<string, StoredUpdate>() : readHistory(root, files);
  });

  async function get(filePath: string): Promise<LastUpdatedInfo | null> {
    // The type says string, but JavaScript callers can pass anything.
    if (typeof filePath !== "string" || filePath === "" || filePath.includes("\0")) {
      throw new TypeError("filePath must be a non-empty path string");
    }
    const { root, files } = await loadRepository();

    // Git reports real paths. Resolve symlinks in the directory, but not in the
    // file itself: git tracks a symlink, not what it points to.
    const absolute = resolve(cwd, filePath);
    const directory = await realpathOr(dirname(absolute));
    const relativePath = relative(root, join(directory, basename(absolute)));
    const gitPath = sep === "/" ? relativePath : relativePath.split(sep).join("/");

    if (!files.has(gitPath)) return null;
    const update = (await loadHistory()).get(gitPath);
    return update === undefined ? null : toInfo(update);
  }

  async function getAll(): Promise<Map<string, LastUpdatedInfo>> {
    const result = new Map<string, LastUpdatedInfo>();
    for (const [path, update] of await loadHistory()) {
      result.set(path, toInfo(update));
    }
    return result;
  }

  return { get, getAll, getLastUpdatedInfo: get };
}

/**
 * One-shot helper. It reads the history until every file at HEAD is found, so
 * a file that never changed makes this walk the whole history. To look up many
 * files, create one `createGitHistory` and reuse it.
 */
export async function getLastModified(
  filePath: string,
  options?: GitHistoryOptions,
): Promise<LastUpdatedInfo | null> {
  return createGitHistory(options).get(filePath);
}

/** One-shot version of `getAll`. */
export async function getLastModifiedMap(
  options?: GitHistoryOptions,
): Promise<Map<string, LastUpdatedInfo>> {
  return createGitHistory(options).getAll();
}
