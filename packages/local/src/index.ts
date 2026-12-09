import { type DocumentId, normalizeSnapshotName, type StorageSettings } from "@plansplease/core";
import {
  launchDaemonManager,
  type ManagerLaunch,
  listDaemonSnapshots,
  getDaemonStorageUsage,
  deleteDaemonSnapshot,
  cleanDaemon,
  type DaemonConfig,
  type DaemonError,
  inspectDaemon,
  publishDocument,
  resolveDaemonConfig,
  resolveDaemonConfigForTest,
  restartDaemon,
  retrieveDocument,
  startDetachedDaemon,
  stopDaemon,
} from "@plansplease/daemon";
import {
  readStorageSettings,
  storageSettingsPath,
  updateStorageSettings,
  type SnapshotListOptions,
  type SnapshotInventory,
  type SnapshotUsage,
  type SnapshotDeleteResult,
  type DocumentCleanupResult,
} from "@plansplease/storage";
import { Data, Effect } from "effect";
import { preparePublishSource } from "./publish-source.js";
import { parseDocumentReferenceDetails } from "./reference.js";

export type LocalOperation =
  | "publish"
  | "get"
  | "start"
  | "stop"
  | "restart"
  | "inspect"
  | "clean"
  | "ui"
  | "list"
  | "usage"
  | "delete"
  | "config";

export class LocalApplicationError extends Data.TaggedError("LocalApplicationError")<{
  readonly operation: LocalOperation;
  readonly cause: unknown;
  readonly message: string;
}> {}

export type LocalApplicationFailure = LocalApplicationError | DaemonError;

export type LocalApplicationOptions = Readonly<{
  readonly daemonScriptPath: string;
  readonly config?: DaemonConfig;
}>;

export type LocalPublishedDocument = Readonly<{
  readonly id: DocumentId;
  /** Stored display name; null when the daemon did not record one. */
  readonly name: string | null;
  readonly url: string;
}>;

export type LocalPublishOptions = Readonly<{
  /** Overrides the name derived from the file or folder. */
  readonly name?: string;
}>;

export type LocalDaemonRunningStatus = Readonly<{
  readonly state: "running";
  readonly packageVersion?: string;
  readonly pid: number;
  readonly host: string;
  readonly port: number;
  readonly startedAt: number;
}>;

export type LocalDaemonStatus = Readonly<{ readonly state: "stopped" }> | LocalDaemonRunningStatus;

export type LocalDaemonStartResult = Readonly<{
  readonly status: LocalDaemonRunningStatus;
  readonly reused: boolean;
}>;

export type LocalGetOptions = Readonly<{
  readonly reference: string;
  readonly onChunk: (chunk: Uint8Array) => void | Promise<void>;
}>;

export type LocalSettings = StorageSettings &
  Readonly<{
    /** The settings file. It need not exist; a missing file means both limits are off. */
    readonly path: string;
  }>;

export type LocalApplication = Readonly<{
  /** Reads the settings file directly; no daemon is started. */
  readonly readSettings: () => Effect.Effect<LocalSettings, LocalApplicationFailure>;
  /**
   * Writes the settings file directly. The running daemon reads it for each
   * publication and cleanup pass, so no restart is needed.
   */
  readonly updateSettings: (
    change: Partial<StorageSettings>
  ) => Effect.Effect<LocalSettings, LocalApplicationFailure>;
  readonly manager: () => Effect.Effect<ManagerLaunch, LocalApplicationFailure>;
  readonly list: (
    options?: SnapshotListOptions
  ) => Effect.Effect<SnapshotInventory, LocalApplicationFailure>;
  readonly usage: () => Effect.Effect<SnapshotUsage, LocalApplicationFailure>;
  readonly deleteSnapshot: (
    id: string
  ) => Effect.Effect<SnapshotDeleteResult, LocalApplicationFailure>;
  readonly publish: (
    sourcePath: string,
    options?: LocalPublishOptions
  ) => Effect.Effect<LocalPublishedDocument, LocalApplicationFailure>;
  readonly get: (options: LocalGetOptions) => Effect.Effect<void, LocalApplicationFailure>;
  readonly start: () => Effect.Effect<LocalDaemonStartResult, LocalApplicationFailure>;
  readonly stop: () => Effect.Effect<void, LocalApplicationFailure>;
  readonly restart: () => Effect.Effect<LocalDaemonRunningStatus, LocalApplicationFailure>;
  readonly inspect: () => Effect.Effect<LocalDaemonStatus, LocalApplicationFailure>;
  readonly clean: () => Effect.Effect<DocumentCleanupResult, LocalApplicationFailure>;
}>;

const describe = (cause: unknown) => (cause instanceof Error ? cause.message : String(cause));

const localFailure = (operation: LocalOperation, cause: unknown) =>
  new LocalApplicationError({
    operation,
    cause,
    message: `Local ${operation} failed: ${describe(cause)}`,
  });

const statusFromDescriptor = (descriptor: {
  readonly packageVersion?: string;
  readonly pid: number;
  readonly host: string;
  readonly port: number;
  readonly startedAt: number;
}): LocalDaemonRunningStatus => ({
  state: "running",
  ...(descriptor.packageVersion === undefined ? {} : { packageVersion: descriptor.packageVersion }),
  pid: descriptor.pid,
  host: descriptor.host,
  port: descriptor.port,
  startedAt: descriptor.startedAt,
});

const withConfig = Effect.fnUntraced(function* <A, E>(
  operation: LocalOperation,
  resolveConfig: () => DaemonConfig,
  run: (config: DaemonConfig) => Effect.Effect<A, E>
): Effect.fn.Return<A, E | LocalApplicationError> {
  const config = yield* Effect.try({
    try: resolveConfig,
    catch: (cause) => localFailure(operation, cause),
  });
  return yield* run(config);
});

export const createLocalApplication = (options: LocalApplicationOptions): LocalApplication => {
  const resolveConfig = () => {
    if (options.config !== undefined) {
      return options.config;
    }
    const { NODE_ENV, PLANSPLEASE_TEST_DAEMON_PORT: configuredTestPort } = process.env;
    return NODE_ENV === "test" && configuredTestPort !== undefined
      ? resolveDaemonConfigForTest({ port: Number(configuredTestPort) })
      : resolveDaemonConfig();
  };
  const daemonOptions = { daemonScriptPath: options.daemonScriptPath };

  const publish = Effect.fn("LocalApplication.publish")(function* (
    sourcePath: string,
    publishOptions: LocalPublishOptions = {}
  ) {
    const explicitName = yield* Effect.try({
      try: () =>
        publishOptions.name === undefined ? undefined : normalizeSnapshotName(publishOptions.name),
      catch: (cause) => localFailure("publish", cause),
    });
    return yield* Effect.acquireUseRelease(
      Effect.tryPromise({
        try: () => preparePublishSource(sourcePath),
        catch: (cause) => localFailure("publish", cause),
      }),
      (prepared) =>
        withConfig("publish", resolveConfig, (config) => {
          const name = explicitName ?? prepared.defaultName;
          return publishDocument(config, {
            ...daemonOptions,
            sourcePath: prepared.sourcePath,
            sourceSizeBytes: prepared.sourceSizeBytes,
            ...(name === undefined ? {} : { name }),
          }).pipe(
            Effect.map((published) => ({
              id: published.id,
              name: published.name,
              url: `http://localhost:${published.descriptor.port}/${published.id}`,
            }))
          );
        }),
      (prepared) =>
        Effect.tryPromise({
          try: () => prepared.cleanup(),
          catch: (cause) => localFailure("publish", cause),
        })
    );
  });

  const get = Effect.fn("LocalApplication.get")(function* ({
    reference,
    onChunk,
  }: LocalGetOptions) {
    const config = yield* Effect.try({
      try: resolveConfig,
      catch: (cause) => localFailure("get", cause),
    });
    const parsed = yield* Effect.try({
      try: () => parseDocumentReferenceDetails(reference),
      catch: (cause) => localFailure("get", cause),
    });
    if (parsed.port !== undefined) {
      const running = yield* startDetachedDaemon(config, daemonOptions);
      if (running.descriptor.port !== parsed.port) {
        return yield* Effect.fail(
          localFailure(
            "get",
            new Error(
              `The URL uses port ${parsed.port}, but the local daemon is running on port ${running.descriptor.port}.`
            )
          )
        );
      }
    }
    yield* retrieveDocument(config, {
      ...daemonOptions,
      documentId: parsed.documentId,
      onChunk,
    });
  });

  const start = Effect.fn("LocalApplication.start")(function* () {
    return yield* withConfig("start", resolveConfig, (config) =>
      startDetachedDaemon(config, daemonOptions).pipe(
        Effect.map(({ descriptor, reused }) => ({
          status: statusFromDescriptor(descriptor),
          reused,
        }))
      )
    );
  });

  const stop = Effect.fn("LocalApplication.stop")(function* () {
    return yield* withConfig("stop", resolveConfig, (config) =>
      stopDaemon(config).pipe(Effect.asVoid)
    );
  });

  const restart = Effect.fn("LocalApplication.restart")(function* () {
    return yield* withConfig("restart", resolveConfig, (config) =>
      restartDaemon(config, daemonOptions).pipe(
        Effect.map(({ descriptor }) => statusFromDescriptor(descriptor))
      )
    );
  });

  const inspect = Effect.fn("LocalApplication.inspect")(function* () {
    return yield* withConfig("inspect", resolveConfig, (config) =>
      inspectDaemon(config).pipe(
        Effect.map((status) =>
          status.state === "running" ? statusFromDescriptor(status.status) : status
        )
      )
    );
  });

  const clean = Effect.fn("LocalApplication.clean")(function* () {
    return yield* withConfig("clean", resolveConfig, (config) =>
      cleanDaemon(config, daemonOptions).pipe(Effect.map(({ result }) => result))
    );
  });

  const list = (input: SnapshotListOptions = {}) =>
    withConfig("list", resolveConfig, (config) =>
      listDaemonSnapshots(config, daemonOptions, input)
    );
  const usage = () =>
    withConfig("usage", resolveConfig, (config) => getDaemonStorageUsage(config, daemonOptions));
  const deleteSnapshot = (id: string) =>
    withConfig("delete", resolveConfig, (config) =>
      deleteDaemonSnapshot(config, daemonOptions, id)
    );
  const manager = () =>
    withConfig("ui", resolveConfig, (config) => launchDaemonManager(config, daemonOptions));
  const settingsEffect = (run: (appDataDir: string) => Promise<StorageSettings>) =>
    withConfig("config", resolveConfig, (config) =>
      Effect.tryPromise({
        try: async (): Promise<LocalSettings> => ({
          ...(await run(config.appDataDir)),
          path: storageSettingsPath(config.appDataDir),
        }),
        catch: (cause) =>
          new LocalApplicationError({ operation: "config", cause, message: describe(cause) }),
      })
    );
  const readSettings = () => settingsEffect(readStorageSettings);
  const updateSettings = (change: Partial<StorageSettings>) =>
    settingsEffect((appDataDir) => updateStorageSettings(appDataDir, change));
  return {
    readSettings,
    updateSettings,
    manager,
    publish,
    get,
    start,
    stop,
    restart,
    inspect,
    clean,
    list,
    usage,
    deleteSnapshot,
  };
};

export { normalizeMacosSystemPath, resolveAppDataPaths } from "@plansplease/core";
export { resolveAppDataDirectory } from "@plansplease/daemon";
export {
  parseDocumentReference,
  parseDocumentReferenceDetails,
} from "./reference.js";
export { preparePublishSource };

export type {
  SnapshotListOptions,
  SnapshotInventory,
  SnapshotInventoryRow,
  SnapshotUsage,
  SnapshotDeleteResult,
} from "@plansplease/storage";
