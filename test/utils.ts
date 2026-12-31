import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { EMAIL, NAME } from "./constants.js";

export interface GitOptions {
  readonly authorDate?: string;
  readonly committerDate?: string;
  readonly authorName?: string;
  readonly authorEmail?: string;
  readonly committerName?: string;
  readonly committerEmail?: string;
}

export interface Repo {
  readonly dir: string;
  git(args: readonly string[], options?: GitOptions): string;
  write(path: string, content: string): void;
  commitAll(message: string, date: string, options?: GitOptions): string;
  emptyCommit(message: string, date: string, options?: GitOptions): string;
}

function gitEnv(options: GitOptions): NodeJS.ProcessEnv {
  return {
    ...process.env,
    GIT_AUTHOR_NAME: options.authorName ?? NAME,
    GIT_AUTHOR_EMAIL: options.authorEmail ?? EMAIL,
    GIT_COMMITTER_NAME: options.committerName ?? NAME,
    GIT_COMMITTER_EMAIL: options.committerEmail ?? EMAIL,
    ...(options.authorDate === undefined ? {} : { GIT_AUTHOR_DATE: options.authorDate }),
    ...(options.committerDate === undefined ? {} : { GIT_COMMITTER_DATE: options.committerDate }),
  };
}

export function makeRepo(dir: string): Repo {
  const git = (args: readonly string[], options: GitOptions = {}): string =>
    execFileSync("git", [...args], {
      cwd: dir,
      encoding: "utf8",
      stdio: "pipe",
      env: gitEnv(options),
    });

  const commit = (message: string, date: string, options: GitOptions, extra: readonly string[]) => {
    git(["add", "-A"]);
    git(["-c", "commit.gpgsign=false", "commit", "-q", ...extra, "-m", message], {
      ...options,
      authorDate: date,
      committerDate: options.committerDate ?? date,
    });
    return git(["rev-parse", "HEAD"]).trim();
  };

  return {
    dir,
    git,
    write(path, content) {
      const target = join(dir, path);
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, content);
    },
    commitAll(message, date, options = {}) {
      return commit(message, date, options, []);
    },
    emptyCommit(message, date, options = {}) {
      return commit(message, date, options, ["--allow-empty"]);
    },
  };
}

export function removeDir(path: string): void {
  rmSync(path, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
}

export async function withRepo(
  run: (repo: Repo) => Promise<void>,
  { init = true }: { init?: boolean } = {},
): Promise<void> {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "git-history-")));
  try {
    const repo = makeRepo(dir);
    if (init) repo.git(["init", "-q"]);
    await run(repo);
  } finally {
    removeDir(dir);
  }
}
