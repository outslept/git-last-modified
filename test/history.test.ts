import { mkdirSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { expect, test } from "vite-plus/test";
import {
  createGitHistory,
  getLastModified,
  getLastModifiedMap,
  GitHistoryError,
} from "../src/index.js";
import { EMAIL, NAME, T1, T2, T3, T4 } from "./constants.js";
import { makeRepo, removeDir, withRepo } from "./utils.js";

test("returns the newest commit for every file", async () => {
  await withRepo(async (repo) => {
    repo.write("a.txt", "1");
    repo.write("dir/b c.txt", "1");
    repo.write("файл.txt", "1");
    const first = repo.commitAll("first", T1);
    repo.write("a.txt", "2");
    const second = repo.commitAll("second", T2);

    const history = createGitHistory({ cwd: repo.dir });

    const [a, b, cyrillic] = await Promise.all([
      history.get("a.txt"),
      history.get("dir/b c.txt"),
      history.get("файл.txt"),
    ]);
    expect(a).toMatchObject({
      hash: second,
      timestamp: Date.parse(T2),
      author: NAME,
    });
    expect(a?.date).toEqual(new Date(T2));
    expect(b).toMatchObject({ hash: first });
    expect(cyrillic).toMatchObject({ hash: first });

    const all = await history.getAll();
    expect([...all.keys()].sort()).toEqual(["a.txt", "dir/b c.txt", "файл.txt"]);
    expect(await history.getLastUpdatedInfo("a.txt")).toEqual(a);
  });
});

test("one-shot helpers return the same data", async () => {
  await withRepo(async (repo) => {
    repo.write("a.txt", "1");
    repo.write("b.txt", "1");
    const first = repo.commitAll("first", T1);
    repo.write("a.txt", "2");
    const second = repo.commitAll("second", T2);

    const single = await getLastModified("a.txt", { cwd: repo.dir });
    expect(single).toMatchObject({ hash: second, timestamp: Date.parse(T2), author: NAME });
    expect(single?.date).toEqual(new Date(T2));
    expect(await getLastModified("missing.txt", { cwd: repo.dir })).toBeNull();

    const all = await getLastModifiedMap({ cwd: repo.dir });
    expect([...all.keys()].sort()).toEqual(["a.txt", "b.txt"]);
    expect(all.get("b.txt")).toMatchObject({ hash: first, timestamp: Date.parse(T1) });
  });
});

test("uses the author date, not the commit date", async () => {
  await withRepo(async (repo) => {
    repo.write("a.txt", "1");
    repo.commitAll("dated", T1, { committerDate: T2 });

    const info = await createGitHistory({ cwd: repo.dir }).get("a.txt");
    expect(info?.timestamp).toBe(Date.parse(T1));
    expect(info?.date).toEqual(new Date(T1));
  });
});

test("handles commits with no file changes", async () => {
  await withRepo(async (repo) => {
    repo.write("a.txt", "1");
    repo.commitAll("first", T1);
    repo.emptyCommit("empty", T2);
    repo.write("a.txt", "2");
    const second = repo.commitAll("second", T3);

    const info = await createGitHistory({ cwd: repo.dir }).get("a.txt");
    expect(info).toMatchObject({ hash: second, timestamp: Date.parse(T3) });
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

    repo.git(["-c", "commit.gpgsign=false", "merge", "--no-ff", "-q", "-m", "merge", "feature"], {
      authorDate: T4,
      committerDate: T4,
    });
    const merge = repo.git(["rev-parse", "HEAD"]).trim();

    const history = createGitHistory({ cwd: repo.dir });

    // a.txt was changed by main before the merge. With `-m` it would get the merge date.
    expect(await history.get("a.txt")).toMatchObject({ hash: mainCommit });
    // b.txt arrived through the merge.
    expect(await history.get("b.txt")).toMatchObject({ hash: merge });
  });
});

test("treats a rename as an addition", async () => {
  await withRepo(async (repo) => {
    repo.write("old.txt", "1");
    repo.commitAll("add", T1);
    repo.git(["mv", "old.txt", "new.txt"]);
    const renamed = repo.commitAll("rename", T2);

    const history = createGitHistory({ cwd: repo.dir });

    expect(await history.get("old.txt")).toBeNull();
    expect(await history.get("new.txt")).toMatchObject({
      hash: renamed,
      timestamp: Date.parse(T2),
    });
    expect([...(await history.getAll()).keys()]).toEqual(["new.txt"]);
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

test("resolves paths from a subdirectory and reports root-relative keys", async () => {
  await withRepo(async (repo) => {
    repo.write("src/a.txt", "1");
    repo.commitAll("first", T1);
    repo.write("src/a.txt", "2");
    const second = repo.commitAll("second", T2);
    repo.write("root.txt", "1");
    const root = repo.commitAll("root", T3);

    const history = createGitHistory({ cwd: join(repo.dir, "src") });

    expect(await history.get("a.txt")).toMatchObject({ hash: second });
    expect(await history.get("root.txt")).toBeNull();
    expect(await history.get("../root.txt")).toMatchObject({ hash: root });
    const all = await history.getAll();
    expect([...all.keys()].sort()).toEqual(["root.txt", "src/a.txt"]);
    expect(all.get("src/a.txt")).toMatchObject({ hash: second });
    expect(all.get("root.txt")).toMatchObject({ hash: root });
  });
});

test("reports the recorded author name even with a mailmap", async () => {
  await withRepo(async (repo) => {
    repo.write("a.txt", "1");
    const commit = repo.commitAll("first", T1);
    repo.write(".mailmap", `Mapped <${EMAIL}>\n`);
    repo.git(["config", "log.mailmap", "true"]);

    const info = await createGitHistory({ cwd: repo.dir }).get("a.txt");
    expect(info).toMatchObject({ hash: commit, author: NAME });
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
      removeDir(link);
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
      removeDir(clone);
    }
  });
});

test("reports git failures and a missing directory with typed errors", async () => {
  await withRepo(
    async (repo) => {
      const previous = process.env["GIT_CEILING_DIRECTORIES"];
      process.env["GIT_CEILING_DIRECTORIES"] = join(repo.dir, "..");
      try {
        let caught: unknown;
        try {
          await createGitHistory({ cwd: repo.dir }).get("a.txt");
        } catch (error) {
          caught = error;
        }
        expect(caught).toBeInstanceOf(GitHistoryError);
        const gitError = caught as GitHistoryError;
        expect(gitError.name).toBe("GitHistoryError");
        expect(gitError.code).toBe("GIT_FAILED");
        expect(gitError.message).toContain("exit code 128");
      } finally {
        if (previous === undefined) delete process.env["GIT_CEILING_DIRECTORIES"];
        else process.env["GIT_CEILING_DIRECTORIES"] = previous;
      }

      let missing: unknown;
      try {
        await createGitHistory({ cwd: join(repo.dir, "nope") }).get("a.txt");
      } catch (error) {
        missing = error;
      }
      expect(missing).toBeInstanceOf(GitHistoryError);
      const spawnError = missing as GitHistoryError;
      expect(spawnError.code).toBe("SPAWN_FAILED");
      expect(spawnError.cause).toBeInstanceOf(Error);
    },
    { init: false },
  );
});

test("rejects invalid file paths", async () => {
  const history = createGitHistory();
  await expect(history.get("")).rejects.toBeInstanceOf(TypeError);
  await expect(history.get("a\0b")).rejects.toBeInstanceOf(TypeError);
  const getAny = (value: unknown): Promise<unknown> => history.get(value as string);
  await expect(getAny(42)).rejects.toBeInstanceOf(TypeError);
});

test("does not cache a failed repository lookup", async () => {
  await withRepo(async (repo) => {
    const laterDir = join(repo.dir, "later");
    const history = createGitHistory({ cwd: laterDir });
    await expect(history.get("a.txt")).rejects.toMatchObject({ code: "SPAWN_FAILED" });

    mkdirSync(laterDir);
    const later = makeRepo(laterDir);
    later.git(["init", "-q"]);
    later.write("a.txt", "1");
    const commit = later.commitAll("first", T1);

    expect(await history.get("a.txt")).toMatchObject({ hash: commit });
  });
});
