import { useTranslation } from "react-i18next";
import { Button } from "@/ui/Button";
import { Card } from "@/ui/Card";
import { UploadIcon } from "@/ui/icons";
import { MediaCompressionNotice } from "./MediaCompressionNotice";
import { PackageImportDropZone } from "./PackageImportDropZone";
import type { UploadState } from "./upload";

export function ResumeUploadProgress({
  state: s,
  stashed,
  error,
  onFile,
  onUploadStashed,
  onCheck,
  checking,
}: {
  state: UploadState;
  stashed: number;
  error?: string;
  onFile: (file: File) => void;
  onUploadStashed: () => void;
  onCheck: () => void;
  checking: boolean;
}) {
  const { t } = useTranslation();
  return (
    <div className="flex flex-col gap-5" data-testid="resume-pending">
      <Card>
        <div className="flex flex-col gap-3">
          <p className="m-0 text-lg font-semibold" data-testid="resume-summary">
            {s.unchecked?.length
              ? t("upload.confirmationPending")
              : t("upload.unfinished", { uploaded: s.uploadedFiles, total: s.totalFiles })}
          </p>
          <div
            role="progressbar"
            aria-valuemin={0}
            aria-valuemax={s.totalFiles}
            aria-valuenow={s.uploadedFiles}
            aria-label={t("upload.progressLabel")}
            className="h-3 overflow-hidden rounded-full bg-surface-2"
          >
            <div
              className="h-full rounded-full bg-accent"
              style={{ width: `${(100 * s.uploadedFiles) / Math.max(1, s.totalFiles)}%` }}
            />
          </div>
          <p className="m-0 text-soft">{t("upload.unfinishedHelp")}</p>
          <Button className="sm:self-start" onClick={onCheck} disabled={checking}>
            {t(checking ? "upload.checking" : "upload.checkAgain")}
          </Button>
        </div>
      </Card>
      {error && (
        <p role="alert" className="m-0 text-danger [overflow-wrap:anywhere]">
          {error}
        </p>
      )}
      {!checking && stashed > 0 && (
        <Card tone="raised" data-testid="resume-stash">
          <div className="flex flex-col gap-3">
            <p className="m-0 text-soft">
              {stashed === s.missing.length
                ? t("resume.stashAll", { count: stashed })
                : t("resume.stashSome", { count: stashed, total: s.missing.length })}
            </p>
            <Button
              variant="accent"
              size="lg"
              className="sm:self-start"
              icon={<UploadIcon size={20} />}
              onClick={onUploadStashed}
            >
              {t("resume.uploadStashed", { count: stashed })}
            </Button>
          </div>
        </Card>
      )}
      {!checking && stashed < s.missing.length && (
        <div className="flex flex-col gap-3" data-testid="resume-pick">
          <p className="m-0 text-soft">{t("resume.pickHelp")}</p>
          <PackageImportDropZone onFile={onFile} />
          <MediaCompressionNotice />
        </div>
      )}
    </div>
  );
}
