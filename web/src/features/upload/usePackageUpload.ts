import { useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { ParsedPackage } from "./types";
import { uploadError } from "./uploadError";
import {
  contentHash,
  resumeFromFile,
  resumeUpload,
  uploadPackage,
  type PendingFile,
  type UploadProgress,
  type UploadResult,
} from "./upload";
import { PackageImportCancelledError } from "./htmlRemoval";
import { useHtmlRemovalConfirmation } from "./HtmlRemovalDialog";
import { useUploadWarning } from "./useUploadWarning";

export type UploadStep =
  | { kind: "pick"; error?: string }
  | { kind: "reading"; name: string }
  | { kind: "review"; name: string; parsed: ParsedPackage; editing?: boolean; error?: string }
  | { kind: "uploading"; parsed: ParsedPackage; progress: UploadProgress }
  | ({ kind: "partial"; parsed: ParsedPackage } & UploadResult)
  | { kind: "done"; id: number; title: string; savings?: { before: number; after: number } }
  | { kind: "failed"; parsed: ParsedPackage; name: string; error: string; resumeId?: number };

export function usePackageUpload() {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const confirmation = useHtmlRemovalConfirmation();
  const [step, setStep] = useState<UploadStep>({ kind: "pick" });

  useUploadWarning(step.kind === "uploading");

  async function pick(file: File) {
    const { promise, signal } = confirmation.begin(file);
    setStep({ kind: "reading", name: file.name });
    try {
      const parsed = await promise;
      if (signal.aborted) return;
      setStep({ kind: "review", name: file.name, parsed });
    } catch (err) {
      if (signal.aborted) return;
      if (err instanceof PackageImportCancelledError) {
        setStep({ kind: "pick" });
        return;
      }
      const code = err instanceof Error ? err.message : "";
      setStep({
        kind: "pick",
        error: t(`upload.readErrors.${code}`, { defaultValue: t("upload.readErrors.generic") }),
      });
    }
  }

  /** Done only when the server confirms every file; anything else can be resumed. */
  function finish(parsed: ParsedPackage, result: UploadResult) {
    const { id, savings, state } = result;
    void qc.invalidateQueries({ queryKey: ["packages"] });
    void qc.invalidateQueries({ queryKey: ["package", id] });
    void qc.invalidateQueries({ queryKey: ["package-upload", id] });
    void qc.invalidateQueries({ queryKey: ["me", "storage"] });
    // No answer from the final status check proves nothing (skipped archive files
    // never enter `failed`), so the upload stays resumable
    const complete = state !== null && state.status === "ready";
    setStep(
      complete
        ? { kind: "done", id, title: parsed.content.title, savings }
        : { kind: "partial", parsed, ...result },
    );
  }

  async function upload(parsed: ParsedPackage, name: string, resumeId?: number) {
    const onProgress = (progress: UploadProgress) =>
      setStep({ kind: "uploading", parsed, progress });
    try {
      const result =
        resumeId === undefined
          ? await uploadPackage(parsed, onProgress, undefined, contentHash(parsed))
          : await resumeFromFile(resumeId, parsed, onProgress);
      finish(parsed, result);
    } catch (err) {
      const error = uploadError(err, t, resumeId === undefined ? "upload" : "resume");
      setStep({ kind: "failed", parsed, name, resumeId, error });
    }
  }

  async function edit(parsed: ParsedPackage, name: string) {
    setStep({ kind: "review", parsed, name, editing: true });
    try {
      const { draftFromParsed } = await import("@/features/package-editor/createDraft");
      const draftId = await draftFromParsed(parsed);
      await navigate({ to: "/packages/editor/$draftId", params: { draftId } });
    } catch (err) {
      setStep({ kind: "review", parsed, name, error: uploadError(err, t) });
    }
  }

  async function retry(parsed: ParsedPackage, id: number, pending: PendingFile[]) {
    // Only retry failed PUTs. With no failures the user is just checking status.
    const files = new Map(pending.map(({ file }) => [file.md5, file]));
    try {
      finish(
        parsed,
        await resumeUpload(id, files, (progress) =>
          setStep({ kind: "uploading", parsed, progress }),
        ),
      );
    } catch (err) {
      setStep({
        kind: "partial",
        parsed,
        id,
        failed: pending,
        state: null,
        confirmationError: uploadError(err, t, "resume"),
      });
    }
  }

  return {
    confirmation,
    step,
    pick,
    upload,
    edit,
    retry,
    reset: () => setStep({ kind: "pick" }),
  };
}
