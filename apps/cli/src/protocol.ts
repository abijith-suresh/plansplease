/**
 * The contract between the plansplease daemon and its clients, the terminal and the browser
 * manager. Both call the same operations by name with a JSON input and get a JSON `Reply`.
 * Clients import this module directly, so it has no runtime dependencies.
 */

export type Snapshot = {
  id: string;
  name: string;
  /** Opens the snapshot in a browser on this computer. */
  url: string;
  /** The total size of its files. */
  bytes: number;
  createdAt: string;
  /** Updated at most once an hour. */
  openedAt: string;
};

/** Both limits are off when null, so snapshots stay until someone deletes them. */
export type Settings = {
  /** Publishing fails rather than let all snapshots together grow past this. */
  capBytes: number | null;
  /** A snapshot nobody has opened for this many days is deleted. */
  expiryDays: number | null;
};

export type Status = Settings & {
  running: true;
  pid: number;
  version: string;
  /** Where snapshots are served, without a trailing slash. */
  origin: string;
  home: string;
  snapshots: number;
  bytes: number;
};

/** Every operation's input and result. */
export type Operations = {
  /**
   * Saves a copy of one HTML file, or of a folder with a root index.html. `path` is absolute. The
   * name defaults to one made from the file or folder name.
   */
  publish: { input: { path: string; name?: string }; data: Snapshot };
  /** Newest first, with the total before `limit`. Listing does not count as opening. */
  list: { input: { limit?: number }; data: { snapshots: readonly Snapshot[]; total: number } };
  /** One file of a snapshot. `path` defaults to its page. Reading does not count as opening. */
  get: { input: { id: string; path?: string }; data: { base64: string } };
  delete: { input: { id: string }; data: { id: string } };
  "settings get": { input: Empty; data: Settings };
  /** Changes the limits given and keeps the others. */
  "settings set": { input: Partial<Settings>; data: Settings };
  status: { input: Empty; data: Status };
  /** Replies once active work has ended. Snapshots stay saved. */
  stop: { input: Empty; data: { stopped: true } };
  /** Creates a single-use link that signs one browser in to the manager. */
  ui: { input: Empty; data: { url: string; expiresAt: string } };
};
type Empty = Record<string, never>;
export type OperationName = keyof Operations;
export type Input<Name extends OperationName> = Operations[Name]["input"];
export type Data<Name extends OperationName> = Operations[Name]["data"];

/** One newline-terminated JSON request per terminal connection, answered by one `Reply` line. */
export type Request = { token: string; operation: OperationName; input: unknown };
export type Reply<T> = { ok: true; data: T } | { ok: false; error: Failure };
export type Failure = { code: ErrorCode; message: string };

/** The private record a running daemon publishes for terminal clients. */
export type DaemonRecord = {
  token: string;
  instance: string;
  pid: number;
  /** Differs from the client's own build after an upgrade, so the client replaces the daemon. */
  build: string;
};

const MiB = 1024 * 1024;
export const LIMITS = {
  /** All files of one snapshot together. */
  snapshotBytes: 10 * MiB,
  files: 512,
  nameLength: 200,
  expiryDays: 3650,
  requestBytes: 64 * 1024,
  /** Holds the largest file in base64, or a list of about 50,000 snapshots. */
  replyBytes: 16 * MiB,
} as const;

/** The stable error codes, each with its default message. */
export const ERRORS = {
  InputInvalid: "The input is invalid.",
  SourceNotFound: "The file or folder does not exist.",
  SourceUnreadable: "The file or folder cannot be read. Check its permissions.",
  SourceUnsupported: "Publish an .html or .htm file, or a folder with index.html at its root.",
  SourceTooLarge: "A snapshot can hold at most 10 MiB in 512 files.",
  NameInvalid: "A name needs 1 to 200 visible characters.",
  CapReached: "This snapshot would pass the storage cap. Delete snapshots or raise the cap.",
  SnapshotNotFound: "There is no such snapshot.",
  FileNotFound: "The snapshot has no such file.",
  StoreUnavailable: "Cannot read or write the snapshot store. Check free space and permissions.",
  StoreUnsupported: "The snapshot store was written by another version of plansplease.",
  DaemonUnavailable: "The plansplease daemon did not start.",
  DaemonStopping: "The plansplease daemon is stopping. Retry shortly.",
  OutcomeUnknown: "The daemon did not answer. Run plansplease list before retrying.",
  Unauthorized: "This link has expired or was already used. Run plansplease ui for a new one.",
  Forbidden: "This request is not allowed.",
  InternalError: "plansplease could not complete the operation.",
} as const;
export type ErrorCode = keyof typeof ERRORS;

/** The one error that crosses module and process boundaries. Its message is safe to show. */
export class PlanspleaseError extends Error {
  readonly code: ErrorCode;
  constructor(code: ErrorCode, message: string = ERRORS[code]) {
    super(message);
    this.code = code;
  }
}
