import { useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { ApiError } from "@/api/client";
import { useDiscordClientId } from "@/features/auth/discord";
import { useMe } from "@/features/auth/useMe";
import { uploadPackage, type UploadProgress } from "@/features/upload/upload";
import { uploadError } from "@/features/upload/uploadError";
import { toParsed } from "../packageMedia";
import { usePackageEditor } from "../packageEditorStore";
import { playableNumericContent } from "../numericAnswer";

export type PublishStep =
  | { kind: "check" }
  | { kind: "uploading"; progress: UploadProgress }
  | { kind: "done"; id: number; failed: number; unfinished: boolean; confirmationError?: string }
  | { kind: "failed"; error: string };

export function usePublishPackage(setStep: (step: PublishStep) => void) {
  const { t } = useTranslation();
  const me = useMe();
  const discordClientId = useDiscordClientId();
  const qc = useQueryClient();
  const pkg = usePackageEditor((s) => s.pkg);
  const media = usePackageEditor((s) => s.media);
  const setPublished = usePackageEditor((s) => s.setPublished);
  const publishedId = usePackageEditor((s) => s.publishedId);
  const importWarnings = usePackageEditor((s) => s.importWarnings);

  /** With `replace`, saves over the package this draft was published as. */
  const publish = async (replace: boolean) => {
    try {
      const draft = toParsed(pkg, media);
      const parsed = { ...draft, content: playableNumericContent(draft.content) };
      const { id, failed, state, confirmationError } = await uploadPackage(
        parsed,
        (progress) => setStep({ kind: "uploading", progress }),
        replace ? publishedId : undefined,
        // Edited content isn't any imported file any more.
        null,
      );
      setPublished(id);
      void qc.invalidateQueries({ queryKey: ["package", id] });
      void qc.invalidateQueries({ queryKey: ["packages"] });
      void qc.invalidateQueries({ queryKey: ["me", "storage"] });
      void qc.invalidateQueries({ queryKey: ["package-upload", id] });
      setStep({
        kind: "done",
        id,
        failed: failed.length,
        confirmationError,
        // Without the server's final status, completion is unknown: keep it resumable
        unfinished: state === null || state.status !== "ready",
      });
    } catch (err) {
      const forbidden = replace && err instanceof ApiError && err.status === 403;
      setStep({
        kind: "failed",
        error: forbidden ? t("editor.publish.notYours") : uploadError(err, t, "publish"),
      });
    }
  };

  return { me, discordClientId, publishedId, importWarnings, publish };
}
