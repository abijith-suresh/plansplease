import type {
  createSnapshotManagement,
  DocumentPublicationCoordinator,
  DocumentPublishOptions,
} from "@plansplease/storage";
import { Effect } from "effect";
import type { OperationGate } from "./operation-gate.js";

/** Shared daemon operations for native CLI requests and the browser adapter. */
export const createDaemonApplication = ({
  publication,
  snapshots,
  operationGate,
  cleanExpired,
}: {
  publication: DocumentPublicationCoordinator;
  snapshots: ReturnType<typeof createSnapshotManagement>;
  operationGate: OperationGate;
  cleanExpired: (signal: AbortSignal) => Promise<void>;
}) => {
  const publishSource = (path: string, signal?: AbortSignal, options?: DocumentPublishOptions) =>
    operationGate(async (activeSignal) => {
      await cleanExpired(activeSignal);
      activeSignal.throwIfAborted();
      return Effect.runPromise(publication.publish(path, activeSignal, options));
    }, signal);
  return {
    list: (options: Parameters<typeof snapshots.list>[0]) =>
      Effect.runPromise(snapshots.list(options)),
    usage: () => Effect.runPromise(snapshots.usage()),
    deleteSnapshot: (id: string, signal?: AbortSignal) =>
      operationGate(
        (activeSignal) => Effect.runPromise(snapshots.deleteSnapshot(id, activeSignal)),
        signal
      ),
    publishSource,
  };
};
export type DaemonApplication = ReturnType<typeof createDaemonApplication>;
