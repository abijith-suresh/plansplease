export const V1_PORT = 4777;
export const V1_MAX_HTML_SIZE_BYTES = 10 * 1024 * 1024;
export const V1_MAX_BUNDLE_FILES = 512;
export const V1_MAX_BUNDLE_MANIFEST_BYTES = 512 * 1024;
export const V1_MAX_BUNDLE_PATH_BYTES = 1024;
export const V1_RETENTION_DAYS = 30;
export const V1_CLEANUP_INTERVAL_HOURS = 24;
/**
 * The fixed ceiling for stored snapshots (plain sum of snapshot sizes). This
 * is deliberately a policy constant rather than user configuration.
 */
export const V1_STORAGE_QUOTA_BYTES = 1 * 1024 * 1024 * 1024;

export const V1_POLICY = Object.freeze({
  port: V1_PORT,
  maxHtmlSizeBytes: V1_MAX_HTML_SIZE_BYTES,
  maxBundleFiles: V1_MAX_BUNDLE_FILES,
  maxBundleManifestBytes: V1_MAX_BUNDLE_MANIFEST_BYTES,
  maxBundlePathBytes: V1_MAX_BUNDLE_PATH_BYTES,
  retentionDays: V1_RETENTION_DAYS,
  cleanupIntervalHours: V1_CLEANUP_INTERVAL_HOURS,
  storageQuotaBytes: V1_STORAGE_QUOTA_BYTES,
} as const);
