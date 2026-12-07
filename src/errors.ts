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
