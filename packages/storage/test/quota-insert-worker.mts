import { parentPort, workerData } from "node:worker_threads";
import { Effect } from "effect";
import { openStorage, StorageQuotaExceededError } from "../dist/index.js";
import type { MetadataStore } from "../dist/index.js";

if (parentPort === null) {
  throw new Error("The quota insert worker requires a parent port.");
}
const port = parentPort;
const CAP_BYTES = 1024 ** 3;

const { databasePath, id } = workerData as {
  readonly databasePath: string;
  readonly id: string;
};
let storage: MetadataStore | undefined;
try {
  storage = Effect.runSync(openStorage(databasePath));
  storage.insertDocumentMetadata(
    {
      id,
      createdAt: 1,
      lastAccessedAt: 1,
      size: CAP_BYTES,
    },
    { quotaBytes: CAP_BYTES }
  );
  port.postMessage("accepted");
} catch (error) {
  port.postMessage(error instanceof StorageQuotaExceededError ? "quota" : "error");
} finally {
  storage?.close();
}
