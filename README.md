# git-mtime

Get the last commit author, date, and hash for every file in a Git repository.

The library resolves the whole repository in one streaming `git log` pass. It stops reading as soon as every file in the `HEAD` tree is found. It has no dependencies, uses ESM, and includes TypeScript types.

## Install

```sh
npm install git-mtime
```

## Usage

### One file or the full map

```ts
import { getLastModified, getLastModifiedMap } from "git-mtime";

const info = await getLastModified("src/index.ts");
// {
//   date: 2026-02-14T12:00:00.000Z,
//   timestamp: 1771070400000,
//   author: "outslept",
//   hash: "a1b2c3d4..."
// }

const all = await getLastModifiedMap();
const readme = all.get("README.md");
```

Each call walks the history from scratch. If you look up more than one file, share one instance instead.

### Shared instance

`createGitHistory` reads the repository once and serves later lookups from memory. This fits build tools and static site plugins:

```ts
import { createGitHistory } from "git-mtime";

const history = createGitHistory({ cwd: process.cwd() });

const [intro, api] = await Promise.all([history.get("docs/intro.md"), history.get("docs/api.md")]);
```

> [!NOTE]
> An instance is a snapshot of `HEAD` taken on first use. It does not refresh. Create a new instance if new commits may have appeared, such as in a long-running dev server.

## API

### `getLastModified(filePath, options?): Promise<LastUpdatedInfo | null>`

Returns the most recent commit that touched `filePath`, or `null` if the file is not in the `HEAD` tree. Untracked files, staged-only files, deleted files, and directories return `null`.

### `getLastModifiedMap(options?): Promise<Map<string, LastUpdatedInfo>>`

Returns a `Map` for every file in the `HEAD` tree. Keys are POSIX paths relative to the repository root, such as `"src/index.ts"`.

### `createGitHistory(options?): GitHistory`

Creates a cached instance:

- `get(filePath)` resolves to `LastUpdatedInfo | null`, like `getLastModified`.
- `getAll()` resolves to the full map, like `getLastModifiedMap`.
- `getLastUpdatedInfo(filePath)` is an alias of `get`.

`filePath` must be a non-empty string without NUL characters. Otherwise the method throws a `TypeError`.

### `LastUpdatedInfo`

| Field       | Type     | Description                                  |
| :---------- | :------- | :------------------------------------------- |
| `date`      | `Date`   | Author date of the commit.                   |
| `timestamp` | `number` | The same moment in milliseconds since epoch. |
| `author`    | `string` | Author name, without the email.              |
| `hash`      | `string` | Full commit hash (40 or 64 hex digits).      |

### `GitHistoryOptions`

| Option         | Type      | Default         | Description                                                                           |
| :------------- | :-------- | :-------------- | :------------------------------------------------------------------------------------ |
| `cwd`          | `string`  | `process.cwd()` | Working directory inside the target Git repository.                                   |
| `allowShallow` | `boolean` | `false`         | Allow shallow clones. Results may be wrong for files older than the shallow boundary. |

## Semantics

- **Author date.** `date` is the author date, not the commit date. It does not change on rebase or cherry-pick.
- **HEAD only.** The library reports files in the `HEAD` tree. It ignores the working tree and the index.
- **Merges.** Merge commits are compared against their first parent. A file that arrives through a merge belongs to the merge commit, so the result can differ from `git log -1 -- <file>`.
- **No rename tracking.** A rename counts as a deletion plus an addition, so the renamed file gets the date of the rename.
- **No `.mailmap`.** The author name is reported as recorded in the commit.
- **Case sensitivity.** Paths match exactly as stored in Git, even on case-insensitive file systems.

## Shallow clones

In a shallow clone, the oldest available commit acts as the root. Every older file then looks like it was added there. By default the library throws `SHALLOW_CLONE` instead of returning misleading dates.

In CI, fetch the full history:

```yaml
- uses: actions/checkout@v5
  with:
    fetch-depth: 0
```

Pass `allowShallow: true` only if approximate dates are fine.

## Errors

Failures are reported as `GitHistoryError` with a `code` and, when available, the original error as `cause`.

| Code                | When                                                                   |
| :------------------ | :--------------------------------------------------------------------- |
| `SPAWN_FAILED`      | `git` could not start: it is not installed, or `cwd` does not exist.   |
| `GIT_FAILED`        | `git` exited with a non-zero status, for example outside a repository. |
| `SHALLOW_CLONE`     | The repository is shallow and `allowShallow` is not set.               |
| `UNEXPECTED_OUTPUT` | The `git log` output did not match the expected format.                |

A repository without commits is not an error. Lookups return `null` and the map is empty.

## Development

The project uses [pnpm](https://pnpm.io). Clone the repo, then run:

```sh
pnpm install
pnpm check
pnpm test
pnpm coverage
pnpm build
```

Tests create real temporary Git repositories, so `git` must be installed.

- `src/index.ts` holds the public API and file path resolution.
- `src/history.ts` holds the `git log` parser.
- `src/git.ts` holds the Git process helpers and error class.
- `test/` holds the tests, shared constants, and repository helpers.
- `.github/` holds CI and Dependabot config.

## Contributing

Open an issue or a pull request at [outslept/git-mtime](https://github.com/outslept/git-mtime). Run `pnpm check` and `pnpm test` before you send a change.

## License

MIT
