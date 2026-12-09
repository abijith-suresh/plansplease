export const V1_PORT = 4777;
export const V1_MAX_HTML_SIZE_BYTES = 10 * 1024 * 1024;
export const V1_MAX_BUNDLE_FILES = 512;
export const V1_MAX_BUNDLE_MANIFEST_BYTES = 512 * 1024;
export const V1_MAX_BUNDLE_PATH_BYTES = 1024;
export const V1_CLEANUP_INTERVAL_HOURS = 24;

export const V1_POLICY = Object.freeze({
  port: V1_PORT,
  maxHtmlSizeBytes: V1_MAX_HTML_SIZE_BYTES,
  maxBundleFiles: V1_MAX_BUNDLE_FILES,
  maxBundleManifestBytes: V1_MAX_BUNDLE_MANIFEST_BYTES,
  maxBundlePathBytes: V1_MAX_BUNDLE_PATH_BYTES,
  cleanupIntervalHours: V1_CLEANUP_INTERVAL_HOURS,
} as const);
