import { randomBytes } from "node:crypto";
import { statSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { PlanspleaseError, type Settings, type Snapshot } from "../protocol.ts";
import type { source } from "./source.ts";

const alphabet = "_-0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ";
const hour = 3600000;

type Row = {
  id: string;
  name: string;
  bytes: number;
  folder: number;
  createdAt: number;
  openedAt: number;
};

export function openStore(path: string) {
  const db = new DatabaseSync(path);
  const identity = statSync(path);
  /** False once the database was moved, replaced or deleted. Writes here would be lost. */
  function attached() {
    const now = statSync(path, { throwIfNoEntry: false });
    return now?.ino === identity.ino && now.dev === identity.dev;
  }
  // EXCLUSIVE keeps the file lock across commits. A crash gives it back to the OS.
  db.exec(`PRAGMA locking_mode=EXCLUSIVE;
    PRAGMA synchronous=EXTRA;
    PRAGMA journal_size_limit=0;
    PRAGMA auto_vacuum=FULL;
    BEGIN EXCLUSIVE`);
  const { user_version: version } = db.prepare("PRAGMA user_version").get() as {
    user_version: number;
  };
  if (version === 0 && !db.prepare("SELECT 1 FROM sqlite_schema LIMIT 1").get()) {
    db.exec(`
      CREATE TABLE snapshots (
        id TEXT PRIMARY KEY, name TEXT, folder INTEGER, bytes INTEGER,
        createdAt INTEGER, openedAt INTEGER
      );
      CREATE TABLE files (
        id TEXT REFERENCES snapshots ON DELETE CASCADE,
        path TEXT, body BLOB, PRIMARY KEY (id, path)
      );
      CREATE TABLE settings (capBytes INTEGER, expiryDays INTEGER, port INTEGER);
      INSERT INTO settings DEFAULT VALUES;
      PRAGMA user_version=1;`);
  } else if (version !== 1) throw new PlanspleaseError("StoreUnsupported");
  db.exec("COMMIT");

  const settings = () => db.prepare("SELECT capBytes, expiryDays FROM settings").get() as Settings;
  const usage = () =>
    db.prepare("SELECT count(*) snapshots, coalesce(sum(bytes),0) bytes FROM snapshots").get() as {
      snapshots: number;
      bytes: number;
    };
  function expire(now = Date.now()) {
    const { expiryDays } = settings();
    if (expiryDays !== null)
      db.prepare("DELETE FROM snapshots WHERE openedAt <= ?").run(now - expiryDays * 24 * hour);
  }

  function snapshot(row: Row, origin: string): Snapshot {
    const { id, name, bytes, folder, createdAt, openedAt } = row;
    return {
      id,
      name,
      bytes,
      url: `${origin}/${id}${folder ? "/" : ""}`,
      createdAt: new Date(createdAt).toISOString(),
      openedAt: new Date(openedAt).toISOString(),
    };
  }

  return {
    identity,
    attached,
    settings,
    usage,
    expire,
    port: (db.prepare("SELECT port FROM settings").get() as { port: number | null }).port,
    remember(port: number) {
      db.prepare("UPDATE settings SET port=? WHERE port IS NULL").run(port);
    },
    update(change: Partial<Settings>) {
      const next = { ...settings(), ...change };
      db.prepare("UPDATE settings SET capBytes=?, expiryDays=?").run(
        next.capBytes,
        next.expiryDays
      );
      return next;
    },
    publish({ name, files, folder, bytes }: ReturnType<typeof source>, origin: string) {
      const id = Array.from(randomBytes(21), (byte) => alphabet[byte & 63]).join("");
      const now = Date.now();
      expire(now);
      db.exec("BEGIN");
      try {
        const { capBytes } = settings();
        if (capBytes !== null && usage().bytes + bytes > capBytes)
          throw new PlanspleaseError("CapReached");
        db.prepare("INSERT INTO snapshots VALUES (?,?,?,?,?,?)").run(
          id,
          name,
          Number(folder),
          bytes,
          now,
          now
        );
        const insert = db.prepare("INSERT INTO files VALUES (?,?,?)");
        for (const [path, body] of files) insert.run(id, path, body);
        db.exec("COMMIT");
      } catch (error) {
        if (db.isTransaction) db.exec("ROLLBACK");
        throw error;
      }
      if (!attached()) throw new PlanspleaseError("OutcomeUnknown");
      return snapshot(
        { id, name, folder: Number(folder), bytes, createdAt: now, openedAt: now },
        origin
      );
    },
    list(origin: string, limit = -1) {
      const rows = db.prepare("SELECT * FROM snapshots ORDER BY rowid DESC LIMIT ?").all(limit);
      return {
        snapshots: rows.map((row) => snapshot(row as Row, origin)),
        total: usage().snapshots,
      };
    },
    delete(id: string) {
      if (!db.prepare("DELETE FROM snapshots WHERE id=?").run(id).changes)
        throw new PlanspleaseError("SnapshotNotFound");
      return { id };
    },
    file(id: string, path?: string) {
      const row = db.prepare("SELECT folder FROM snapshots WHERE id=?").get(id) as
        | Pick<Row, "folder">
        | undefined;
      if (!row) throw new PlanspleaseError("SnapshotNotFound");
      if (path && !row.folder) throw new PlanspleaseError("FileNotFound");
      const file = db
        .prepare("SELECT body FROM files WHERE id=? AND path=?")
        .get(id, path ?? "index.html") as { body: Uint8Array } | undefined;
      if (!file) throw new PlanspleaseError("FileNotFound");
      return { folder: Boolean(row.folder), body: file.body };
    },
    opened(id: string) {
      const now = Date.now();
      db.prepare("UPDATE snapshots SET openedAt=? WHERE id=? AND openedAt<=?").run(
        now,
        id,
        now - hour
      );
    },
    close: () => db.close(),
  };
}
export type Store = ReturnType<typeof openStore>;
