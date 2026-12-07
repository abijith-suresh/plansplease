import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  isBundleHeader,
  validateSourceFileExtension,
  validateSourceFileSize,
} from "@plansplease/core";
import type {
  createSnapshotManagement,
  DocumentPublicationCoordinator,
} from "@plansplease/storage";
import { Effect } from "effect";
import type { OperationGate } from "./operation-gate.js";
import type { ProfileOperations } from "./profiles.js";

/** Shared daemon operations for native CLI requests and the browser adapter. */
export const createDaemonApplication = ({
  publication,
  snapshots,
  operationGate,
  cleanExpired,
  profiles,
}: {
  publication: DocumentPublicationCoordinator;
  snapshots: ReturnType<typeof createSnapshotManagement>;
  operationGate: OperationGate;
  cleanExpired: (signal: AbortSignal) => Promise<void>;
  profiles?: ProfileOperations;
}) => {
  const publishSource = (path: string, signal?: AbortSignal) =>
    operationGate(async (activeSignal) => {
      await cleanExpired(activeSignal);
      activeSignal.throwIfAborted();
      return Effect.runPromise(publication.publish(path, activeSignal));
    }, signal);
  const importHtml = async (filename: string, bytes: Uint8Array, signal?: AbortSignal) => {
    if (filename.length > 255 || /[/\\\0]/.test(filename))
      throw new Error("Choose one standalone HTML file.");
    validateSourceFileExtension(filename);
    validateSourceFileSize(bytes.byteLength);
    if (isBundleHeader(bytes))
      throw new Error("Folder bundles cannot be imported as standalone HTML.");
    signal?.throwIfAborted();
    const directory = await mkdtemp(join(tmpdir(), "plansplease-import-"));
    try {
      const source = join(directory, "import.html");
      await writeFile(source, bytes, {
        mode: 0o600,
        flag: "wx",
        ...(signal === undefined ? {} : { signal }),
      });
      return await publishSource(source, signal);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  };
  return {
    profilesList: (limit?: number) => {
      if (!profiles) throw new Error("Profile discovery is unavailable.");
      return profiles.list(limit);
    },
    profilePlan: (name: string) => {
      if (!profiles) throw new Error("Profile selection is unavailable.");
      return profiles.plan(name);
    },
    list: (options: Parameters<typeof snapshots.list>[0]) =>
      Effect.runPromise(snapshots.list(options)),
    usage: () => Effect.runPromise(snapshots.usage()),
    deleteSnapshot: (id: string, signal?: AbortSignal) =>
      operationGate(
        (activeSignal) => Effect.runPromise(snapshots.deleteSnapshot(id, activeSignal)),
        signal
      ),
    publishSource,
    importHtml,
  };
};
export type DaemonApplication = ReturnType<typeof createDaemonApplication>;
