import { cloudBundleContentType } from "@plansplease/core/cloud-bundle";

export const isStoredCloudBundle = (contentType: string | undefined) =>
  contentType === cloudBundleContentType || contentType === "application/vnd.planview.bundle";

export {
  cloudBundleContentType,
  cloudBundleMaxBytes,
  cloudBundleMime,
  cloudBundleEntry,
  isCloudBundleTextMime,
  packCloudBundle,
  parseCloudBundle,
  type CloudBundle,
} from "@plansplease/core/cloud-bundle";
