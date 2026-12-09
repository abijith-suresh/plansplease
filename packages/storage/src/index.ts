export {
  type DocumentMetadata,
  type MetadataStore,
  StorageClosedError,
  StorageInvariantError,
  StorageOpenError,
  StoragePathError,
  StorageQuotaExceededError,
  StorageSchemaError,
} from "./metadata-contracts.js";

export {
  createDocumentCleanupCoordinator,
  type DocumentCleanupFailure,
  type DocumentCleanupResult,
  V1_ORPHAN_RECONCILIATION_GRACE_MILLISECONDS,
} from "./cleanup.js";
export {
  DocumentFileAlreadyExistsError,
  DocumentFileCloneError,
  DocumentFileDeleteError,
  DocumentFileFinalizeError,
  DocumentFileNotBundleError,
  DocumentFileNotRegularError,
  type DocumentFileStore,
  DocumentFileStoreClosedError,
  type DocumentFileStoreOptions,
  DocumentFileStorePathError,
  DocumentFileTargetBusyError,
  InvalidStagedDocumentFileHandleError,
  openDocumentFileStore,
  openDocumentFileStoreScoped,
  type StagedDocumentFileHandle,
} from "./document-files.js";
export {
  createDocumentPublicationCoordinator,
  createMetadataGatedDocumentReader,
  type DocumentPublicationCoordinator,
  type DocumentPublicationCoordinatorOptions,
  DocumentPublicationError,
  DocumentPublicationNotFoundError,
  DocumentPublicationReadError,
  type DocumentPublishOptions,
  DocumentPublicationRetryLimitError,
} from "./publication.js";

export {
  CURRENT_SCHEMA_VERSION,
  openStorage,
  openStorageScoped,
  STORAGE_SCHEMA_ERROR_PREFIX,
} from "./sqlite-metadata-store.js";

export * from "./management.js";
export * from "./settings-file.js";
