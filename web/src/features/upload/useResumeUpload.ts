import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useMe } from "@/features/auth/useMe";
import { usePackage } from "@/features/packages/usePackages";
import { clearStash, loadStash } from "./stash";
import { uploadError } from "./uploadError";
import {
  getUploadState,
  resumeFromFile,
  resumeUpload,
  type UploadProgress,
  type UploadResult,
} from "./upload";
import { PackageImportCancelledError } from "./htmlRemoval";
import { useHtmlRemovalConfirmation } from "./HtmlRemovalDialog";
import { useUploadWarning } from "./useUploadWarning";

type Run =
  | { kind: "idle"; error?: string }
  | { kind: "reading"; name: string }
  | { kind: "uploading"; progress: UploadProgress };

export function useResumeUpload(id: number) {
  const { t } = useTranslation();
  const me = useMe();
  const qc = useQueryClient();
  const pkg = usePackage(id);
  const [run, setRun] = useState<Run>({ kind: "idle" });

  function invalidatePackage() {
    void qc.invalidateQueries({ queryKey: ["package", id], refetchType: "none" });
    void qc.invalidateQueries({ queryKey: ["packages"] });
    void qc.invalidateQueries({ queryKey: ["me", "storage"] });
    void qc.invalidateQueries({ queryKey: ["upload-stash", id] });
  }

  const state = useQuery({
    queryKey: ["package-upload", id],
    enabled: me.data != null,
    refetchOnWindowFocus: run.kind === "idle",
    refetchOnReconnect: run.kind === "idle",
    queryFn: async ({ signal }) => {
      const progress = await getUploadState(id, signal);
      if (progress.status === "ready" && !signal.aborted) {
        await clearStash(id);
        invalidatePackage();
      }
      return progress;
    },
    retry: false,
  });
  // A legacy upload without approved lengths needs the original archive.
  const missing = Object.keys(state.data?.uploadLinks ?? {});
  const stash = useQuery({
    queryKey: ["upload-stash", id, missing],
    enabled: missing.length > 0,
    queryFn: () => loadStash(id, missing),
  });
  const confirmation = useHtmlRemovalConfirmation();

  useUploadWarning(run.kind === "uploading");

  const onProgress = (progress: UploadProgress) => setRun({ kind: "uploading", progress });

  async function finish(job: Promise<UploadResult & { unmatched: string[] }>) {
    try {
      const result = await job;
      // The job already checked storage. Refetching here would start another retry cycle.
      if (result.state) qc.setQueryData(["package-upload", id], result.state);
      else void qc.invalidateQueries({ queryKey: ["package-upload", id], refetchType: "none" });
      invalidatePackage();
      let error = result.confirmationError;
      if (!error && result.state?.status !== "ready") {
        if (result.unmatched.length)
          error = t("resume.notInFile", { count: result.unmatched.length });
        else if (result.failed.length) error = t("upload.partial", { count: result.failed.length });
        else if (!result.state) error = t("upload.confirmationPending");
      }
      setRun({ kind: "idle", error });
    } catch (err) {
      setRun({ kind: "idle", error: uploadError(err, t, "resume") });
    }
  }

  async function pick(file: File) {
    const { promise, signal } = confirmation.begin(file);
    setRun({ kind: "reading", name: file.name });
    try {
      const parsed = await promise;
      if (signal.aborted) return;
      // Saving from a different file would replace this package's content.
      if (pkg.data && parsed.content.title.trim() !== pkg.data.title.trim()) {
        setRun({
          kind: "idle",
          error: t("resume.otherPackage", { picked: parsed.content.title, title: pkg.data.title }),
        });
        return;
      }
      await finish(resumeFromFile(id, parsed, onProgress));
    } catch (err) {
      if (signal.aborted) return;
      if (err instanceof PackageImportCancelledError) {
        setRun({ kind: "idle" });
        return;
      }
      const code = err instanceof Error ? err.message : "";
      setRun({
        kind: "idle",
        error: t(`upload.readErrors.${code}`, { defaultValue: t("upload.readErrors.generic") }),
      });
    }
  }

  return {
    confirmation,
    me,
    pkg,
    state,
    stash,
    run,
    pick,
    check: () => {
      setRun({ kind: "idle" });
      return state.refetch();
    },
    uploadStashed: () => finish(resumeUpload(id, stash.data ?? new Map(), onProgress)),
  };
}
