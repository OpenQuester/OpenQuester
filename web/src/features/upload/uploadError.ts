import type { TFunction } from "i18next";
import { ApiError } from "@/api/client";
import { FinalMediaDurationError } from "./finalMediaDuration";
import { PointImageDimensionsError } from "./pointImageDimensions";
import { COMPATIBILITY_NEEDS_REPAIR } from "./siqCompatibility";
import { PackageMediaLimitError, RESUME_OTHER_SOURCE } from "./upload";

export function uploadError(
  err: unknown,
  t: TFunction,
  context: "upload" | "resume" | "publish" = "upload",
): string {
  if (err instanceof PackageMediaLimitError)
    return t("upload.mediaFileLimit", { actual: err.actual, max: err.max });
  if (err instanceof FinalMediaDurationError)
    return t(`upload.finalMedia.${err.reason}`, { name: err.fileName });
  if (err instanceof PointImageDimensionsError) return t("upload.pointImageDimensions");
  if (err instanceof ApiError) {
    if (err.status === 0) return t("upload.networkError");
    if (context === "resume" || err.status === 413 || err.status === 507 || err.status === 409)
      return err.message || t("common.loadFailed");
    if (err.status === 401) return t("upload.signInFirst");
    if (err.status === 403 && context === "upload") return t("upload.guestTitle");
    return t("upload.serverRejected", { message: err.message });
  }
  if (err instanceof Error && err.message === COMPATIBILITY_NEEDS_REPAIR)
    return t("upload.errors.compatibilityNeedsRepair");
  if (err instanceof Error && err.message === RESUME_OTHER_SOURCE)
    return t("upload.readErrors.otherSource");
  return err instanceof Error && context !== "publish" ? err.message : String(err);
}
