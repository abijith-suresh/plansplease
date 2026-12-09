import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { Worker } from "node:worker_threads";
const CAP_BYTES = 1024 ** 3;
import { Effect, Exit } from "effect";
import type { DocumentMetadata, MetadataStore } from "../dist/index.js";
import {
  CURRENT_SCHEMA_VERSION,
  openStorage,
  openStorageScoped,
  StorageClosedError,
  StorageInvariantError,
  StorageOpenError,
  StoragePathError,
  StorageQuotaExceededError,
  StorageSchemaError,
} from "../dist/index.js";

type SqliteRow = Readonly<{
  readonly count?: unknown;
  readonly name?: unknown;
  readonly sql?: unknown;
  readonly user_version?: unknown;
}>;
type StorageEnvironment = Readonly<{
  readonly databasePath: string;
  readonly directory: string;
  readonly storage: MetadataStore;
}>;

const withTempDirectory = async <T,>(
  prefix: string,
  callback: (directory: string) => T | PromiseLike<T>
): Promise<T> => {
  const directory = mkdtempSync(join(tmpdir(), prefix));
  try {
    return await callback(directory);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
};

const withStorage = <T,>(callback: (environment: StorageEnvironment) => T | PromiseLike<T>) =>
  withTempDirectory("plansplease-storage-", async (directory) => {
    const databasePath = join(directory, "metadata.sqlite");
    let storage: MetadataStore | undefined;
    try {
      storage = Effect.runSync(openStorage(databasePath));
      return await callback({ databasePath, directory, storage });
    } finally {
      storage?.close();
    }
  });

const metadata = (
  id: string,
  createdAt: number,
  size: number,
  lastAccessedAt = createdAt
): DocumentMetadata => ({
  id,
  createdAt,
  lastAccessedAt,
  size,
});

const generationCount = (databasePath: string): number => {
  const database = new DatabaseSync(databasePath);
  try {
    const count = (
      database.prepare("SELECT COUNT(*) AS count FROM document_generations").get() as SqliteRow
    ).count;
    if (typeof count !== "number") {
      throw new TypeError("SQLite returned a non-numeric generation count.");
    }
    return count;
  } finally {
    database.close();
  }
};

const inspectSchema = (databasePath: string) => {
  const database = new DatabaseSync(databasePath);
  try {
    const version = (database.prepare("PRAGMA user_version").get() as SqliteRow).user_version;
    const columns = database.prepare("PRAGMA table_info(documents)").all() as SqliteRow[];
    return {
      version,
      columns: columns.map((row) => row.name),
    };
  } finally {
    database.close();
  }
};

const createDatabase = (databasePath: string, schema: string, version = 1) => {
  const database = new DatabaseSync(databasePath);
  try {
    database.exec(schema);
    database.exec(`PRAGMA user_version = ${version}`);
  } finally {
    database.close();
  }
};

test("scoped metadata storage closes after the using effect fails", async () =>
  withTempDirectory("plansplease-storage-scope-", async (directory) => {
    const databasePath = join(directory, "metadata.sqlite");
    let scopedStorage: MetadataStore | undefined;
    const exit = Effect.runSyncExit(
      Effect.scoped(
        Effect.gen(function* () {
          const storage = yield* openStorageScoped(databasePath);
          scopedStorage = storage;
          storage.insertDocumentMetadata(metadata("scoped", 1, 10));
          return yield* Effect.fail("stop after acquisition");
        })
      )
    );

    assert.equal(Exit.isFailure(exit), true);
    assert.ok(scopedStorage);
    const closedStorage = scopedStorage;
    assert.throws(() => closedStorage.getDocumentMetadata("scoped"), StorageClosedError);
  }));

const waitForWorkerMessage = (worker: Worker, expected: string): Promise<void> =>
  new Promise<void>((resolve, reject) => {
    const onMessage = (message: unknown) => {
      if (message === expected) {
        worker.off("error", onError);
        resolve();
      }
    };
    const onError = (error: Error) => {
      worker.off("message", onMessage);
      reject(error);
    };
    worker.on("message", onMessage);
    worker.once("error", onError);
  });

const openWorker = (databasePath: string) => {
  const worker = new Worker(new URL("./concurrent-opener-worker.mts", import.meta.url), {
    workerData: { databasePath },
  });
  return { worker, ready: waitForWorkerMessage(worker, "ready") };
};

test("admits snapshots past any size when no cap is set", () =>
  withStorage(({ storage }) => {
    storage.insertDocumentMetadata(metadata("full", 1, CAP_BYTES));
    storage.insertDocumentMetadata(metadata("past", 2, CAP_BYTES));
    assert.deepEqual(storage.getDocumentStorageUsage(), {
      bytes: 2 * CAP_BYTES,
      documentCount: 2,
    });
  }));

test("accounts stored snapshot sizes before atomically admitting a publication", () =>
  withStorage(({ storage }) => {
    storage.insertDocumentMetadata(metadata("full", 1, CAP_BYTES), { quotaBytes: CAP_BYTES });
    assert.deepEqual(storage.getDocumentStorageUsage(), {
      bytes: CAP_BYTES,
      documentCount: 1,
    });

    assert.throws(
      () => storage.insertDocumentMetadata(metadata("next", 2, 1), { quotaBytes: CAP_BYTES }),
      (error) =>
        error instanceof StorageQuotaExceededError &&
        error.currentBytes === CAP_BYTES &&
        error.requestedBytes === 1 &&
        error.quotaBytes === CAP_BYTES &&
        /1 GiB of 1 GiB is used/.test(error.message) &&
        /plansplease delete <id>/.test(error.message)
    );
    assert.equal(storage.getDocumentMetadata("next"), undefined);
  }));

test("serializes concurrent quota admission across storage instances", () =>
  withTempDirectory("plansplease-storage-quota-race-", async (directory) => {
    const databasePath = join(directory, "metadata.sqlite");
    const workers = ["left", "right"].map(
      (id) =>
        new Worker(new URL("./quota-insert-worker.mts", import.meta.url), {
          workerData: { databasePath, id },
        })
    );
    try {
      const results = await Promise.all(
        workers.map(
          (worker) =>
            new Promise((resolve, reject) => {
              worker.once("message", resolve);
              worker.once("error", reject);
            })
        )
      );
      assert.equal(results.filter((result) => result === "accepted").length, 1);
      assert.equal(results.filter((result) => result === "quota").length, 1);
      const storage = Effect.runSync(openStorage(databasePath));
      try {
        assert.equal(storage.getDocumentStorageUsage().bytes, CAP_BYTES);
      } finally {
        storage.close();
      }
    } finally {
      await Promise.all(workers.map((worker) => worker.terminate()));
    }
  }));

test("retention deletion releases stored snapshot size quota", () =>
  withStorage(({ storage }) => {
    storage.insertDocumentMetadata(metadata("expired", 1, CAP_BYTES));
    assert.throws(
      () => storage.insertDocumentMetadata(metadata("blocked", 2, 1), { quotaBytes: CAP_BYTES }),
      StorageQuotaExceededError
    );
    assert.notEqual(storage.deleteDocumentIfLastAccessedBefore("expired", 2), undefined);
    storage.insertDocumentMetadata(metadata("reclaimed", 3, 1), { quotaBytes: CAP_BYTES });
    assert.equal(storage.getDocumentMetadata("reclaimed")?.size, 1);
  }));

test("fresh store creates current schema directly and supports reopen", () =>
  withTempDirectory("plansplease-storage-fresh-", (directory) => {
    const databasePath = join(directory, "metadata.sqlite");
    const store = Effect.runSync(openStorage(databasePath));
    try {
      store.insertDocumentMetadata(metadata("fresh-doc", 10, 31, 12));
      assert.deepEqual(store.getDocumentMetadata("fresh-doc"), {
        id: "fresh-doc",
        createdAt: 10,
        lastAccessedAt: 12,
        size: 31,
      });
    } finally {
      store.close();
    }

    assert.deepEqual(inspectSchema(databasePath), {
      version: CURRENT_SCHEMA_VERSION,
      columns: ["id", "createdAt", "lastAccessedAt", "size", "name"],
    });

    const database = new DatabaseSync(databasePath);
    try {
      const objects = database
        .prepare("SELECT name FROM sqlite_schema WHERE name NOT LIKE 'sqlite_%' ORDER BY name")
        .all()
        .map((row) => (row as SqliteRow).name);
      assert.deepEqual(objects, [
        "document_generations",
        "documents",
        "documents_last_accessed_at_idx",
      ]);
    } finally {
      database.close();
    }

    const reopened = Effect.runSync(openStorage(databasePath));
    try {
      assert.equal(reopened.getDocumentMetadata("fresh-doc")?.size, 31);
    } finally {
      reopened.close();
    }
  }));

test("existing v4 store with leftover share and pin tables opens and ignores them", () =>
  withTempDirectory("plansplease-storage-legacy-v4-", (directory) => {
    const databasePath = join(directory, "metadata.sqlite");
    const store = Effect.runSync(openStorage(databasePath));
    store.close();

    const database = new DatabaseSync(databasePath);
    try {
      database.exec(`
        CREATE TABLE share_attempts (
          operationKey TEXT PRIMARY KEY NOT NULL,
          localId TEXT NOT NULL,
          origin TEXT NOT NULL,
          accountId TEXT NOT NULL,
          record TEXT NOT NULL
        ) STRICT;
        CREATE INDEX share_scope_idx ON share_attempts (localId, origin, accountId);
        CREATE TABLE snapshot_pins (
          id TEXT PRIMARY KEY NOT NULL,
          generation TEXT NOT NULL
        ) STRICT;
      `);
    } finally {
      database.close();
    }

    const reopened = Effect.runSync(openStorage(databasePath));
    try {
      reopened.insertDocumentMetadata(metadata("existing-v4-doc", 10, 42, 10));
      const snapshot = reopened.getDocumentMetadataSnapshot("existing-v4-doc");
      assert.ok(snapshot);
      assert.equal(snapshot.size, 42);

      const legacyDb = new DatabaseSync(databasePath);
      try {
        legacyDb
          .prepare("INSERT INTO snapshot_pins (id, generation) VALUES (?, ?)")
          .run("existing-v4-doc", snapshot.generation);
      } finally {
        legacyDb.close();
      }

      assert.deepEqual(reopened.listDocumentMetadataSnapshots(), [snapshot]);
      assert.notEqual(reopened.deleteDocumentIfLastAccessedBefore(snapshot, 11), undefined);
      assert.equal(reopened.getDocumentMetadata("existing-v4-doc"), undefined);
    } finally {
      reopened.close();
    }
  }));

test("serializes concurrent fresh openers and lets both observe the committed schema", () =>
  withTempDirectory("plansplease-storage-concurrent-", async (directory) => {
    const databasePath = join(directory, "metadata.sqlite");
    createDatabase(databasePath, "", 0);

    let blocker: DatabaseSync | undefined;
    const openers: Array<ReturnType<typeof openWorker>> = [];
    try {
      blocker = new DatabaseSync(databasePath);
      blocker.exec("BEGIN IMMEDIATE");
      openers.push(openWorker(databasePath));
      openers.push(openWorker(databasePath));
      await Promise.all(openers.map(({ ready }) => ready));
      openers.forEach(({ worker }) => {
        worker.postMessage("open");
      });
      await Promise.all(openers.map(({ worker }) => waitForWorkerMessage(worker, "opening")));
      blocker.exec("COMMIT");
      await Promise.all(openers.map(({ worker }) => waitForWorkerMessage(worker, "opened")));
      assert.deepEqual(inspectSchema(databasePath), {
        version: CURRENT_SCHEMA_VERSION,
        columns: ["id", "createdAt", "lastAccessedAt", "size", "name"],
      });
      openers.forEach(({ worker }) => {
        worker.postMessage("close");
      });
      await Promise.all(openers.map(({ worker }) => waitForWorkerMessage(worker, "closed")));
    } finally {
      try {
        blocker?.exec("ROLLBACK");
      } catch {
        // The transaction may already have been committed.
      }
      blocker?.close();
      await Promise.all(openers.map(({ worker }) => worker.terminate()));
    }
  }));

test("rejects older schema versions with a reset message without modifying the file", () => {
  for (const [label, schema, version] of [
    ["unversioned non-empty", "CREATE TABLE documents (id TEXT);", 0],
    ["v1", "CREATE TABLE documents (id TEXT PRIMARY KEY NOT NULL) STRICT;", 1],
    ["v2", "CREATE TABLE documents (id TEXT PRIMARY KEY NOT NULL) STRICT;", 2],
    ["v3", "CREATE TABLE documents (id TEXT PRIMARY KEY NOT NULL) STRICT;", 3],
  ] as const) {
    withTempDirectory(`plansplease-storage-old-${label}-`, (directory) => {
      const databasePath = join(directory, "metadata.sqlite");
      createDatabase(databasePath, schema, version);
      const before = readFileSync(databasePath);

      assert.throws(
        () => Effect.runSync(openStorage(databasePath)),
        (error) =>
          error instanceof StorageSchemaError &&
          error.message.includes(`expected schema version ${CURRENT_SCHEMA_VERSION}`) &&
          error.message.includes(`found ${version}`) &&
          error.message.includes(`Delete ${directory} to reset local data.`) &&
          !/migrate/i.test(error.message)
      );
      assert.deepEqual(readFileSync(databasePath), before);
    });
  }
});

// The exact version 4 layout, before snapshot names existed.
const VERSION_4_SCHEMA = `
  CREATE TABLE documents (
    id TEXT PRIMARY KEY NOT NULL
      CHECK (typeof(id) = 'text' AND length(trim(id)) > 0),
    createdAt INTEGER NOT NULL
      CHECK (typeof(createdAt) = 'integer' AND createdAt >= 0),
    lastAccessedAt INTEGER NOT NULL
      CHECK (typeof(lastAccessedAt) = 'integer' AND lastAccessedAt >= createdAt),
    size INTEGER NOT NULL
      CHECK (typeof(size) = 'integer' AND size >= 0)
  ) STRICT;
  CREATE TABLE document_generations (
    id TEXT PRIMARY KEY NOT NULL
      CHECK (typeof(id) = 'text' AND length(trim(id)) > 0),
    generation TEXT NOT NULL
      CHECK (typeof(generation) = 'text' AND length(generation) > 0)
  ) STRICT;
  CREATE INDEX documents_last_accessed_at_idx ON documents (lastAccessedAt, id);
  INSERT INTO documents (id, createdAt, lastAccessedAt, size) VALUES ('kept-doc', 5, 6, 40);
  INSERT INTO document_generations (id, generation) VALUES ('kept-doc', 'g-1');
`;

test("a version 4 store gains the nullable name column in place and keeps its snapshots", () =>
  withTempDirectory("plansplease-storage-v4-", (directory) => {
    const databasePath = join(directory, "metadata.sqlite");
    createDatabase(databasePath, VERSION_4_SCHEMA, 4);

    const store = Effect.runSync(openStorage(databasePath));
    try {
      assert.deepEqual(store.getDocumentMetadata("kept-doc"), {
        id: "kept-doc",
        createdAt: 5,
        lastAccessedAt: 6,
        size: 40,
      });
      assert.equal(store.getDocumentMetadataSnapshot("kept-doc")?.generation, "g-1");
      store.insertDocumentMetadata({ ...metadata("named-doc", 7, 2), name: "Release notes" });
      assert.equal(store.getDocumentMetadata("named-doc")?.name, "Release notes");
      assert.deepEqual(
        store.listDocumentMetadataPage(10).rows.map(({ id, name }) => ({ id, name })),
        [
          { id: "kept-doc", name: undefined },
          { id: "named-doc", name: "Release notes" },
        ]
      );
    } finally {
      store.close();
    }

    assert.deepEqual(inspectSchema(databasePath), {
      version: CURRENT_SCHEMA_VERSION,
      columns: ["id", "createdAt", "lastAccessedAt", "size", "name"],
    });
    const reopened = Effect.runSync(openStorage(databasePath));
    try {
      assert.equal(reopened.getDocumentMetadata("named-doc")?.name, "Release notes");
    } finally {
      reopened.close();
    }
  }));

test("a store labelled version 4 without its tables still gets the reset message", () =>
  withTempDirectory("plansplease-storage-v4-empty-", (directory) => {
    const databasePath = join(directory, "metadata.sqlite");
    createDatabase(databasePath, "CREATE TABLE unrelated (id TEXT);", 4);
    const before = readFileSync(databasePath);
    assert.throws(
      () => Effect.runSync(openStorage(databasePath)),
      (error) =>
        error instanceof StorageSchemaError &&
        error.message.includes("found 4") &&
        error.message.includes(`Delete ${directory} to reset local data.`)
    );
    assert.deepEqual(readFileSync(databasePath), before);
    assert.equal(inspectSchema(databasePath).version, 4);
  }));

test("names round-trip and only normalized names within the limit are stored", () =>
  withStorage(({ storage, databasePath }) => {
    storage.insertDocumentMetadata({ ...metadata("named", 1, 1), name: "Typescript v6 vs v7" });
    storage.insertDocumentMetadata(metadata("unnamed", 1, 1));
    assert.equal(storage.getDocumentMetadata("named")?.name, "Typescript v6 vs v7");
    assert.equal("name" in (storage.getDocumentMetadata("unnamed") ?? {}), false);

    for (const name of ["", "  padded  ", "two  spaces", "line\nbreak", "x".repeat(201)]) {
      assert.throws(
        () => storage.insertDocumentMetadata({ ...metadata("rejected", 1, 1), name }),
        (error) => error instanceof StorageInvariantError && error.field === "name"
      );
    }
    assert.equal(storage.getDocumentMetadata("rejected"), undefined);

    const database = new DatabaseSync(databasePath);
    try {
      assert.throws(() =>
        database.exec(
          "INSERT INTO documents (id, createdAt, lastAccessedAt, size, name) VALUES ('raw', 1, 1, 1, '   ')"
        )
      );
    } finally {
      database.close();
    }
  }));

test("rejects newer and unknown schema versions with the same reset message without modifying the file", () => {
  for (const version of [CURRENT_SCHEMA_VERSION + 1, 99, -1]) {
    withTempDirectory("plansplease-storage-unknown-version-", (directory) => {
      const databasePath = join(directory, "metadata.sqlite");
      createDatabase(databasePath, "", version);
      const before = readFileSync(databasePath);

      assert.throws(
        () => Effect.runSync(openStorage(databasePath)),
        (error) =>
          error instanceof StorageSchemaError &&
          error.message.includes(`expected schema version ${CURRENT_SCHEMA_VERSION}`) &&
          error.message.includes(`found ${version}`) &&
          error.message.includes(`Delete ${directory} to reset local data.`) &&
          !/migrate/i.test(error.message)
      );
      assert.deepEqual(readFileSync(databasePath), before);
    });
  }
});

test("inventory pages use SQLite bytewise order", () =>
  withStorage(({ storage }) => {
    const ids = ["A", "_", "-", "a", "0"].map((character) => character.repeat(21));
    ids.forEach((id) => {
      storage.insertDocumentMetadata(metadata(id, 1, 1));
    });
    const expected = [...ids].sort((left, right) =>
      Buffer.compare(Buffer.from(left), Buffer.from(right))
    );
    const observed: string[] = [];
    let cursor: string | undefined;
    let page: ReturnType<MetadataStore["listDocumentMetadataPage"]>;
    do {
      page = storage.listDocumentMetadataPage(2, cursor);
      observed.push(...page.rows.map((row) => row.id));
      cursor = page.rows.at(-1)?.id;
    } while (page.hasMore);
    assert.deepEqual(observed, expected);
  }));

test("supports immutable insert, lookup, access recording, aggregate, and delete", () => {
  return withStorage(({ databasePath, storage }) => {
    const original = metadata("doc-1", 1_700_000_000_000, 120, 1_700_000_000_100);
    storage.insertDocumentMetadata(original);

    assert.deepEqual(storage.getDocumentMetadata("doc-1"), original);
    assert.equal(storage.recordDocumentAccess("doc-1", 1_700_000_000_200), true);
    assert.throws(
      () => storage.recordDocumentAccess("doc-1", 1_700_000_000_150),
      (error) =>
        error instanceof StorageInvariantError &&
        /must not be earlier than lastAccessedAt/.test(error.message)
    );
    assert.deepEqual(storage.getDocumentMetadata("doc-1"), {
      ...original,
      lastAccessedAt: 1_700_000_000_200,
    });
    assert.deepEqual(storage.getDocumentAggregate(), { count: 1, size: 120 });
    assert.equal(storage.deleteDocument("doc-1"), true);
    assert.equal(storage.getDocumentMetadata("doc-1"), undefined);
    assert.equal(generationCount(databasePath), 0);
    assert.deepEqual(storage.getDocumentAggregate(), { count: 0, size: 0 });
    assert.equal(storage.deleteDocument("doc-1"), false);
  });
});

test("deletes only the generation belonging to the deleted document", () =>
  withStorage(({ databasePath, storage }) => {
    storage.insertDocumentMetadata(metadata("reusable", 1, 1));
    const original = storage.getDocumentMetadataSnapshot("reusable");
    assert.ok(original);
    assert.equal(storage.deleteDocumentIfMatches(original), true);
    assert.equal(generationCount(databasePath), 0);

    storage.insertDocumentMetadata(metadata("reusable", 2, 2));
    const replacement = storage.getDocumentMetadataSnapshot("reusable");
    assert.ok(replacement);
    assert.notEqual(replacement.generation, original.generation);
    assert.equal(storage.deleteDocumentIfMatches(original), false);
    assert.equal(generationCount(databasePath), 1);
    assert.deepEqual(storage.getDocumentMetadata("reusable"), {
      id: "reusable",
      createdAt: 2,
      lastAccessedAt: 2,
      size: 2,
    });
    assert.equal(storage.deleteDocumentIfMatches(replacement), true);
    assert.equal(generationCount(databasePath), 0);
  }));

test("persists metadata across close and reopen", () =>
  withTempDirectory("plansplease-storage-persistence-", (directory) => {
    const databasePath = join(directory, "metadata.sqlite");
    let first: MetadataStore | undefined;
    let second: MetadataStore | undefined;
    try {
      first = Effect.runSync(openStorage(databasePath));
      const expected = metadata("persistent", 42, 9, 43);
      first.insertDocumentMetadata(expected);
      first.close();
      first = undefined;

      second = Effect.runSync(openStorage(databasePath));
      assert.deepEqual(second.getDocumentMetadata("persistent"), expected);
      assert.deepEqual(second.getDocumentAggregate(), { count: 1, size: 9 });
    } finally {
      first?.close();
      second?.close();
    }
  }));

test("enforces identifier, size, and epoch timestamp invariants", () => {
  return withStorage(({ storage }) => {
    for (const invalid of [
      metadata("", 1, 1),
      metadata("   ", 1, 1),
      metadata("negative-size", 1, -1),
      metadata("fractional-size", 1, 1.5),
      metadata("negative-created", -1, 1),
      metadata("unsafe-created", Number.MAX_SAFE_INTEGER + 1, 1),
      metadata("before-created", 2, 1, 1),
    ]) {
      assert.throws(() => storage.insertDocumentMetadata(invalid), StorageInvariantError);
    }

    storage.insertDocumentMetadata(metadata("valid", 10, 0));
    assert.throws(
      () => storage.recordDocumentAccess("valid", 9),
      (error) => error instanceof StorageInvariantError && error.field === "accessedAt"
    );
    assert.equal(storage.recordDocumentAccess("missing", 10), false);
  });
});

test("rejects duplicate ids without mutating the existing immutable row", () => {
  return withStorage(({ storage }) => {
    const original = metadata("same-id", 1, 10);
    storage.insertDocumentMetadata(original);
    assert.throws(
      () => storage.insertDocumentMetadata(metadata("same-id", 2, 20)),
      /UNIQUE|constraint/i
    );
    assert.deepEqual(storage.getDocumentMetadata("same-id"), original);
  });
});

test("closes idempotently and rejects operations after close", () => {
  return withStorage(({ storage }) => {
    storage.close();
    storage.close();
    assert.throws(() => storage.getDocumentAggregate(), StorageClosedError);
  });
});

test("reports clear typed errors for invalid and unavailable database paths", () => {
  assert.throws(
    () => Effect.runSync(openStorage("relative.sqlite")),
    (error) => error instanceof StoragePathError
  );

  return withTempDirectory("plansplease-storage-path-", (directory) => {
    assert.throws(
      () => Effect.runSync(openStorage(join(directory, "missing", "metadata.sqlite"))),
      (error) =>
        error instanceof StorageOpenError &&
        /Could not open SQLite metadata storage/.test(error.message)
    );
  });
});
