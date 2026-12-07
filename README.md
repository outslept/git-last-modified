# git-last-modified

Get the last committed author, date, and commit hash for every file in a Git repository.

Resolves the whole repository in a single streaming `git log` pass and stops reading as soon as every file in the HEAD tree has been resolved. Zero dependencies.

## Install

```sh
pnpm add git-last-modified
```

Requires Node.js >= 20 and `git` >= 2.31 available on `PATH`. ESM only.

## Usage

### Single file or full repository map

```ts
import { getLastModified, getLastModifiedMap } from "git-last-modified";

const info = await getLastModified("src/index.ts");
// {
//   date: 2026-02-14T12:00:00.000Z,
//   timestamp: 1771070400000,
//   author: "eugene",
//   hash: "a1b2c3d4..."
// }

const all = await getLastModifiedMap();
const readme = all.get("README.md");
```

Every call to these helpers walks the history from scratch. If you look up more than one file, use a shared instance instead.

### Shared instance (recommended for build tools and SSG plugins)

`createGitHistory` reads the repository once and serves every later lookup from memory:

```ts
import { createGitHistory } from "git-last-modified";

const history = createGitHistory({ cwd: process.cwd() });

const [intro, api] = await Promise.all([history.get("docs/intro.md"), history.get("docs/api.md")]);
```

An instance is a snapshot of `HEAD` taken on first use. It is never refreshed, so create a new instance if new commits may have appeared (for example, in a long-running dev server).

## API

### `getLastModified(filePath, options?): Promise<LastUpdatedInfo | null>`

Returns the most recent commit that touched `filePath`, or `null` if the file is not in the `HEAD` tree. That includes untracked, staged-only, and deleted files, and directories.

### `getLastModifiedMap(options?): Promise<Map<string, LastUpdatedInfo>>`

Returns a `Map` for every file in the `HEAD` tree. Keys are POSIX paths relative to the repository root (`"src/index.ts"`).

### `createGitHistory(options?): GitHistory`

Creates a cached instance:

- `get(filePath)` resolves to `LastUpdatedInfo | null`, like `getLastModified`.
- `getAll()` resolves to the full map, like `getLastModifiedMap`.
- `getLastUpdatedInfo(filePath)` is an alias of `get`.

`filePath` must be a non-empty string without NUL characters, otherwise a `TypeError` is thrown.

### `LastUpdatedInfo`

| Field       | Type     | Description                                    |
| :---------- | :------- | :--------------------------------------------- |
| `date`      | `Date`   | Author date of the commit.                     |
| `timestamp` | `number` | The same moment in milliseconds since epoch.   |
| `author`    | `string` | Author name (not the email).                   |
| `hash`      | `string` | Full commit hash (40 or 64 hex digits).        |

### `GitHistoryOptions`

| Option         | Type      | Default         | Description                                                                         |
| :------------- | :-------- | :-------------- | :---------------------------------------------------------------------------------- |
| `cwd`          | `string`  | `process.cwd()` | Working directory inside the target Git repository.                                 |
| `allowShallow` | `boolean` | `false`         | Allow shallow clones. Results may be wrong for files older than the shallow boundary. |

## Semantics

- **Author date.** `date` is the author date, not the commit date. It does not change on rebase or cherry-pick.
- **HEAD only.** Only files present in the `HEAD` tree are reported. The working tree and the index are ignored.
- **Merges.** Merge commits are compared against their first parent. A file that arrives through a merge is attributed to the merge commit, so the result can differ from `git log -1 -- <file>`.
- **No rename tracking.** Renames are treated as a deletion plus an addition, so a renamed file gets the date of the rename.
- **No `.mailmap`.** The author name is reported as recorded in the commit.
- **Case sensitivity.** Paths are matched exactly as stored in Git, even on case-insensitive file systems.

## Shallow clones

In a shallow clone the oldest available commit is treated as the root, so every file older than it appears to have been added there. By default the library throws `SHALLOW_CLONE` instead of returning misleading dates.

In CI, fetch the full history:

```yaml
- uses: actions/checkout@v5
  with:
    fetch-depth: 0
```

Pass `allowShallow: true` only if approximate dates are acceptable.

## Errors

Failures are reported as `GitHistoryError` with a `code` and, where available, the original error as `cause`.

| Code                | When                                                                       |
| :------------------ | :------------------------------------------------------------------------- |
| `SPAWN_FAILED`      | `git` could not be started: it is not installed, or `cwd` does not exist.  |
| `GIT_FAILED`        | `git` exited with a non-zero status, for example outside a repository.     |
| `SHALLOW_CLONE`     | The repository is shallow and `allowShallow` is not set.                   |
| `UNEXPECTED_OUTPUT` | The output of `git log` did not match the expected format.                 |

A repository without commits is not an error: lookups return `null` and the map is empty.

## Development

```sh
pnpm check
pnpm test
pnpm build
```

Tests create real temporary Git repositories, so `git` must be installed.

## License

MIT
