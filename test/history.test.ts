import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { expect, test } from "vite-plus/test";
import { createGitHistory, GitHistoryError } from "../src/index.js";

const T1 = "2026-01-01T00:00:00Z";
const T2 = "2026-02-01T00:00:00Z";
const T3 = "2026-03-01T00:00:00Z";
const T4 = "2026-04-01T00:00:00Z";

interface Repo {
  readonly dir: string;
  git(args: readonly string[], date?: string): string;
  write(path: string, content: string): void;
  commitAll(message: string, date: string): string;
}

function makeRepo(dir: string): Repo {
  const git = (args: readonly string[], date?: string): string =>
    execFileSync("git", [...args], {
      cwd: dir,
      encoding: "utf8",
      stdio: "pipe",
      env: {
        ...process.env,
        GIT_AUTHOR_NAME: "Ann",
        GIT_AUTHOR_EMAIL: "ann@example.com",
        GIT_COMMITTER_NAME: "Ann",
        GIT_COMMITTER_EMAIL: "ann@example.com",
        ...(date === undefined ? {} : { GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date }),
      },
    });

  return {
    dir,
    git,
    write(path, content) {
      const target = join(dir, path);
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, content);
    },
    commitAll(message, date) {
      git(["add", "-A"]);
      git(["-c", "commit.gpgsign=false", "commit", "-q", "-m", message], date);
      return git(["rev-parse", "HEAD"]).trim();
    },
  };
}

async function withRepo(
  run: (repo: Repo) => Promise<void>,
  { init = true }: { init?: boolean } = {},
): Promise<void> {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "git-history-")));
  try {
    const repo = makeRepo(dir);
    if (init) repo.git(["init", "-q"]);
    await run(repo);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("returns the newest commit for every file", async () => {
  await withRepo(async (repo) => {
    repo.write("a.txt", "1");
    repo.write("dir/b c.txt", "1");
    repo.write("файл.txt", "1");
    const first = repo.commitAll("first", T1);
    repo.write("a.txt", "2");
    const second = repo.commitAll("second", T2);

    const history = createGitHistory({ cwd: repo.dir });

    expect(await history.get("a.txt")).toMatchObject({
      hash: second,
      timestamp: Date.parse(T2),
      author: "Ann",
    });
    expect(await history.get("dir/b c.txt")).toMatchObject({ hash: first });
    expect(await history.get("файл.txt")).toMatchObject({ hash: first });
    expect((await history.get("a.txt"))?.date).toEqual(new Date(T2));

    const all = await history.getAll();
    expect([...all.keys()].sort()).toEqual(["a.txt", "dir/b c.txt", "файл.txt"]);
    expect(await history.getLastUpdatedInfo("a.txt")).toEqual(await history.get("a.txt"));
  });
});

test("does not credit a merge with changes the first parent already had", async () => {
  await withRepo(async (repo) => {
    repo.write("a.txt", "1");
    repo.write("b.txt", "1");
    repo.commitAll("base", T1);
    repo.git(["branch", "-M", "main"]);

    repo.git(["checkout", "-q", "-b", "feature"]);
    repo.write("b.txt", "2");
    repo.commitAll("feature", T2);

    repo.git(["checkout", "-q", "main"]);
    repo.write("a.txt", "2");
    const mainCommit = repo.commitAll("main", T3);

    repo.git(
      ["-c", "commit.gpgsign=false", "merge", "--no-ff", "-q", "-m", "merge", "feature"],
      T4,
    );
    const merge = repo.git(["rev-parse", "HEAD"]).trim();

    const history = createGitHistory({ cwd: repo.dir });

    // a.txt was changed by main before the merge. With `-m` it would get the merge date.
    expect(await history.get("a.txt")).toMatchObject({ hash: mainCommit });
    // b.txt arrived through the merge.
    expect(await history.get("b.txt")).toMatchObject({ hash: merge });
  });
});

test("only looks at files in the HEAD tree", async () => {
  await withRepo(async (repo) => {
    repo.write("a.txt", "1");
    repo.commitAll("first", T1);
    repo.write("staged.txt", "1");
    repo.git(["add", "staged.txt"]);
    repo.write("untracked.txt", "1");

    const history = createGitHistory({ cwd: repo.dir });

    expect(await history.get("a.txt")).not.toBeNull();
    expect(await history.get("staged.txt")).toBeNull();
    expect(await history.get("untracked.txt")).toBeNull();
    expect(await history.get("missing.txt")).toBeNull();
    expect([...(await history.getAll()).keys()]).toEqual(["a.txt"]);
  });
});

test("an empty repository has no history", async () => {
  await withRepo(async (repo) => {
    const history = createGitHistory({ cwd: repo.dir });
    expect(await history.get("a.txt")).toBeNull();
    expect((await history.getAll()).size).toBe(0);
  });
});

test("finds files through a symlinked working directory", async (t) => {
  if (process.platform === "win32") {
    t.skip("symlinks need extra privileges on Windows");
    return;
  }
  await withRepo(async (repo) => {
    repo.write("a.txt", "1");
    const commit = repo.commitAll("first", T1);
    const link = `${repo.dir}-link`;
    symlinkSync(repo.dir, link, "dir");
    try {
      const history = createGitHistory({ cwd: link });
      expect(await history.get("a.txt")).toMatchObject({ hash: commit });
    } finally {
      rmSync(link, { force: true });
    }
  });
});

test("rejects shallow clones unless allowed", async () => {
  await withRepo(async (repo) => {
    repo.write("a.txt", "1");
    repo.commitAll("first", T1);
    repo.write("a.txt", "2");
    const second = repo.commitAll("second", T2);

    const clone = `${repo.dir}-clone`;
    try {
      repo.git(["clone", "-q", "--depth", "1", pathToFileURL(repo.dir).href, clone]);

      await expect(createGitHistory({ cwd: clone }).get("a.txt")).rejects.toMatchObject({
        code: "SHALLOW_CLONE",
      });
      const allowed = createGitHistory({ cwd: clone, allowShallow: true });
      expect(await allowed.get("a.txt")).toMatchObject({ hash: second });
    } finally {
      rmSync(clone, { recursive: true, force: true });
    }
  });
});

test("reports git failures and a missing directory with typed errors", async () => {
  await withRepo(
    async (repo) => {
      const previous = process.env["GIT_CEILING_DIRECTORIES"];
      process.env["GIT_CEILING_DIRECTORIES"] = dirname(repo.dir);
      try {
        const outside = createGitHistory({ cwd: repo.dir }).get("a.txt");
        await expect(outside).rejects.toBeInstanceOf(GitHistoryError);
        await expect(outside).rejects.toMatchObject({ code: "GIT_FAILED" });
      } finally {
        if (previous === undefined) delete process.env["GIT_CEILING_DIRECTORIES"];
        else process.env["GIT_CEILING_DIRECTORIES"] = previous;
      }

      const missing = createGitHistory({ cwd: join(repo.dir, "nope") }).get("a.txt");
      await expect(missing).rejects.toMatchObject({ code: "SPAWN_FAILED" });
    },
    { init: false },
  );
});

test("rejects invalid file paths", async () => {
  const history = createGitHistory();
  await expect(history.get("")).rejects.toBeInstanceOf(TypeError);
  await expect(history.get("a\0b")).rejects.toBeInstanceOf(TypeError);
});
