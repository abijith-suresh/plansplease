import type { StorageSettings } from "@plansplease/core";
import type {
  createSnapshotManagement,
  DocumentPublicationCoordinator,
  DocumentPublishOptions,
} from "@plansplease/storage";
import { Effect } from "effect";
import type { OperationGate } from "./operation-gate.js";

export type StorageSettingsAccess = Readonly<{
  /** Reads the current settings file; throws when it is invalid. */
  read: () => Promise<StorageSettings>;
  /** Applies a partial change atomically. A key set to null turns that limit off. */
  update: (change: Partial<StorageSettings>) => Promise<StorageSettings>;
}>;

/** Shared daemon operations for native CLI requests and the browser adapter. */
export const createDaemonApplication = ({
  publication,
  snapshots,
  operationGate,
  cleanExpired,
  settings,
}: {
  publication: DocumentPublicationCoordinator;
  snapshots: ReturnType<typeof createSnapshotManagement>;
  operationGate: OperationGate;
  cleanExpired: (signal: AbortSignal, expiryDays: number | null) => Promise<void>;
  settings: StorageSettingsAccess;
}) => {
  const publishSource = (path: string, signal?: AbortSignal, options?: DocumentPublishOptions) =>
    operationGate(async (activeSignal) => {
      // An invalid settings file stops publication instead of silently dropping a cap.
      const { capBytes, expiryDays } = await settings.read();
      activeSignal.throwIfAborted();
      await cleanExpired(activeSignal, expiryDays);
      activeSignal.throwIfAborted();
      return Effect.runPromise(
        publication.publish(path, activeSignal, {
          ...options,
          ...(capBytes === null ? {} : { quotaBytes: capBytes }),
        })
      );
    }, signal);
  // Listing never fails on a bad settings file; it reports no expiry until it is fixed.
  const listExpiryDays = () =>
    settings.read().then(
      ({ expiryDays }) => expiryDays,
      () => null
    );
  return {
    list: async (options: Parameters<typeof snapshots.list>[0]) =>
      Effect.runPromise(snapshots.list(options, await listExpiryDays())),
    usage: async () => Effect.runPromise(snapshots.usage(await settings.read())),
    /** Serialized with publication and cleanup. Returns usage with the saved limits. */
    updateSettings: (change: Partial<StorageSettings>, signal?: AbortSignal) =>
      operationGate(async () => {
        const saved = await settings.update(change);
        return Effect.runPromise(snapshots.usage(saved));
      }, signal),
    deleteSnapshot: (id: string, signal?: AbortSignal) =>
      operationGate(
        (activeSignal) => Effect.runPromise(snapshots.deleteSnapshot(id, activeSignal)),
        signal
      ),
    publishSource,
  };
};
export type DaemonApplication = ReturnType<typeof createDaemonApplication>;
