import { assertPlayableCompatibility } from "./siqCompatibility";
import { api, ApiError, unwrap } from "@/api/client";
import type { components } from "@/api/schema";

import {
  scanSiq,
  scanOq,
  PackageImportCancelledError,
  HtmlConfirmationRequiredError,
  type HtmlRemovalReport,
} from "./htmlRemoval";
import { EntryIndex, md5Base64, md5Hex, mimeFor, readZip } from "./archive";
import { assertOqContentLimits, parseOq } from "./oq";
import { parseSiq, scanSiqContentLimits } from "./siq";
import type { OptimizeProgress } from "./optimize/index";
import { clearStash, loadStash, stashFiles, unstashFile } from "./stash";
import type { MediaFile, ParsedPackage, UploadContent, UploadQuestion } from "./types";
import { answerFormat } from "@/game/answerFormat";
import { withPointImageDimensions } from "./pointImageDimensions";
import { withFinalMediaDurations } from "./finalMediaDuration";

export const ACCEPT = ".siq,.oq";

/** Reads a picked .siq or .oq file. Errors carry an i18n code as their message. */
export async function readPackageFile(
  file: File,
  options: {
    confirmHtmlRemoval?: (report: HtmlRemovalReport) => Promise<boolean>;
    signal?: AbortSignal;
  } = {},
): Promise<ParsedPackage> {
  const ext = file.name.split(".").pop()?.toLowerCase();
  if (ext !== "siq" && ext !== "oq") throw new Error("wrongType");
  const check = () => {
    if (options.signal?.aborted) throw new PackageImportCancelledError();
  };
  const bytes = new Uint8Array(await file.arrayBuffer());
  check();
  const names: string[] = [];
  const nonEmptyNames: string[] = [];
  const manifestName = ext === "siq" ? "content.xml" : "content.json";
  const isManifest = (name: string) => {
    if (ext === "oq") return name === manifestName;
    let decoded = name;
    try {
      decoded = decodeURIComponent(name);
    } catch {
      /* Keep the literal name. */
    }
    return decoded.toLowerCase() === manifestName;
  };
  const manifest = await readZip(bytes, (name, originalSize) => {
    names.push(name);
    if (originalSize > 0) nonEmptyNames.push(name);
    return isManifest(name);
  });
  check();
  // Duplicate names cannot be matched reliably after ZIP extraction collapses them.
  if (new Set(names).size !== names.length) throw new Error("notZip");
  // Async inflate completion can reorder keys. Never approve one alias and parse another.
  if (names.filter(isManifest).length > 1) throw new Error("ambiguousManifest");
  let report: HtmlRemovalReport;
  if (ext === "siq") {
    const raw = new EntryIndex(manifest).find(manifestName)?.bytes;
    if (!raw) throw new Error("noContentXml");
    const doc = new DOMParser().parseFromString(new TextDecoder().decode(raw), "application/xml");
    if (
      doc.documentElement?.localName !== "package" ||
      doc.getElementsByTagName("parsererror").length
    )
      throw new Error("badContentXml");
    scanSiqContentLimits(doc.documentElement);
    report = scanSiq(doc.documentElement, names, false, nonEmptyNames);
  } else {
    const raw = manifest["content.json"];
    if (!raw) throw new Error("noContentJson");
    let json: unknown;
    try {
      json = JSON.parse(new TextDecoder().decode(raw));
    } catch {
      throw new Error("badContentJson");
    }
    if (
      typeof json !== "object" ||
      json === null ||
      Array.isArray(json) ||
      !Array.isArray((json as Record<string, unknown>).rounds)
    )
      throw new Error("badContentJson");
    assertOqContentLimits(json as Record<string, unknown>);
    report = scanOq(json as Record<string, unknown>, false);
  }
  let approved = false;
  if (report.questions.length) {
    if (!options.confirmHtmlRemoval) throw new HtmlConfirmationRequiredError(report);
    const accepted = await options.confirmHtmlRemoval(report);
    check();
    if (!accepted) throw new PackageImportCancelledError();
    approved = true;
    if (report.questions.length === report.totalQuestions) throw new Error("allHtmlQuestions");
  }
  const entries = await readZip(bytes);
  check();
  const result = await (ext === "siq" ? parseSiq(entries, approved) : parseOq(entries, approved));
  check();
  return result;
}

export type FileState = "waiting" | "uploading" | "done" | "failed";

/** One media file of an upload, shown in the per-file list. */
export interface FileProgress {
  md5: string;
  name: string;
  type: MediaFile["type"];
  bytes: number;
  sent: number;
  state: FileState;
}

export interface UploadProgress {
  phase: "optimizing" | "creating" | "checking" | "media" | "done";
  /** Media files finished, and the total the server asked for. */
  done: number;
  total: number;
  sentBytes: number;
  totalBytes: number;
  /** Set while media is re-encoded before the upload. */
  optimize?: OptimizeProgress;
  /** Every file being sent, in upload order. */
  files: FileProgress[];
}

/** Server-confirmed progress, including files that still need verification. */
export type UploadState = components["schemas"]["PackageUploadProgress"];

export interface UploadResult {
  id: number;
  /** Files the server asked for that failed; resume with `resumeUpload`. */
  failed: PendingFile[];
  /** Media size before and after re-encoding, when it ran. */
  savings?: { before: number; after: number };
  /** What the server confirmed after the upload; null when it couldn't be asked. */
  state: UploadState | null;
  /** A measured storage limit can reject the upload after its package has been saved. */
  confirmationError?: string;
}

export interface PendingFile {
  url: string;
  file: MediaFile;
}

const PARALLEL = 3;
const DUPLICATES_PAGE_SIZE = 5;
const MAX_PACKAGE_MEDIA_FILES = 1000;
const UPLOAD_CHECK_RETRIES = 2;
const UPLOAD_CHECK_FALLBACK_SECONDS = 2;

export class PackageMediaLimitError extends Error {
  readonly max = MAX_PACKAGE_MEDIA_FILES;

  constructor(readonly actual: number) {
    super("Package references too many media files");
  }
}

function assertPackageMediaLimit(content: UploadContent): void {
  const names = new Set<string>();
  if (content.logo?.file.md5) names.add(content.logo.file.md5);

  for (const round of content.rounds) {
    for (const theme of round.themes) {
      for (const question of theme.questions) {
        for (const { file } of [
          ...(question.questionFiles ?? []),
          ...(question.answerFiles ?? []),
          ...(question.answers ?? []),
        ]) {
          if (file?.md5) names.add(file.md5);
        }
      }
    }
  }
  if (names.size > MAX_PACKAGE_MEDIA_FILES) throw new PackageMediaLimitError(names.size);
}

const idle = (phase: UploadProgress["phase"]): UploadProgress => ({
  phase,
  done: 0,
  total: 0,
  sentBytes: 0,
  totalBytes: 0,
  files: [],
});

/**
 * Fingerprint of a package file's content, taken before media is re-encoded,
 * so uploading the same file again finds the package it already became.
 */
export function contentHash(parsed: ParsedPackage): string {
  return md5Hex(new TextEncoder().encode(JSON.stringify(parsed.content)));
}

/** Packages already uploaded from a file with this fingerprint. */
export async function findDuplicates(hash: string, offset = 0) {
  const res = await unwrap(
    api.GET("/v1/packages", {
      params: {
        query: {
          limit: DUPLICATES_PAGE_SIZE,
          offset,
          sourceHash: hash,
          sortBy: "created_at",
          order: "desc",
        },
      },
    }),
  );
  return res.data;
}

export async function getUploadState(id: number, signal?: AbortSignal): Promise<UploadState> {
  for (let attempt = 0; ; attempt++) {
    signal?.throwIfAborted();
    const result = await api.GET("/v1/packages/{id}/upload", { params: { path: { id } }, signal });
    const { response } = result;
    if (attempt === UPLOAD_CHECK_RETRIES || (response.status !== 429 && response.status !== 503)) {
      return unwrap(Promise.resolve(result));
    }
    const retryAfter = response.headers.get("Retry-After");
    // Only retry a 429 when the server gives a delay. Reservation limits have none.
    if (response.status === 429 && retryAfter === null) return unwrap(Promise.resolve(result));
    // Only retry short delta-seconds automatically. Other directives need a manual retry.
    if (retryAfter !== null && (!/^\d+$/.test(retryAfter) || Number(retryAfter) > 5)) {
      return unwrap(Promise.resolve(result));
    }
    const seconds = retryAfter === null ? UPLOAD_CHECK_FALLBACK_SECONDS : Number(retryAfter);
    if (seconds > 0) await new Promise<void>((resolve) => setTimeout(resolve, seconds * 1000));
  }
}

/**
 * Creates a package, uploads its media and checks completion.
 * POST /v1/packages with the content, then PUT each media file to the
 * presigned link the server returns for its MD5. Files still to send are
 * stashed in IndexedDB first so an interrupted upload can be resumed, and
 * the server is asked afterwards whether every file arrived.
 */
export async function uploadPackage(
  parsed: ParsedPackage,
  onProgress: (p: UploadProgress) => void,
  /** Replace the content of this published package instead of creating one. */
  replaceId?: number,
  /** `contentHash` of the picked file; null for edited content; undefined keeps it on replace. */
  sourceHash?: string | null,
): Promise<UploadResult> {
  assertPlayableCompatibility(parsed.content, parsed.warnings);
  let savings: UploadResult["savings"];
  const hasLocalMedia = [...parsed.files.values()].some((file) => file.bytes.byteLength > 0);
  onProgress(idle(hasLocalMedia ? "optimizing" : "creating"));
  if (hasLocalMedia) {
    // Its own chunk: the encoders are only downloaded by people who upload.
    const { optimizePackage } = await import("./optimize/index");
    const result = await optimizePackage(parsed, (p) =>
      onProgress({ ...idle("optimizing"), optimize: p }),
    );
    parsed = result.parsed;
    savings = { before: result.bytesBefore, after: result.bytesAfter };
  }
  return uploadPreparedPackage(parsed, onProgress, replaceId, sourceHash, savings);
}

function publicationQuestion({
  selectSource,
  compatibilityIssues: _issues,
  ...question
}: UploadQuestion): UploadQuestion {
  if (question.script || !selectSource || answerFormat(question) !== "select") return question;

  return { ...question, selectSource: { rightLabels: selectSource.rightLabels } };
}

/** Resume can already have encoded bytes; keep their hashes instead of encoding twice. */
async function uploadPreparedPackage(
  parsed: ParsedPackage,
  onProgress: (p: UploadProgress) => void,
  replaceId?: number,
  sourceHash?: string | null,
  savings?: UploadResult["savings"],
): Promise<UploadResult> {
  assertPackageMediaLimit(parsed.content);
  parsed = await withPointImageDimensions(parsed);
  parsed = await withFinalMediaDurations(parsed);
  onProgress(idle("creating"));
  // The generated union types are stricter than the server's scheme.
  // Sizes let the server check the storage limits before handing out links.
  const fileSizes: Record<string, number> = {};
  for (const f of parsed.files.values())
    if (f.bytes.byteLength > 0) fileSizes[f.md5] = f.bytes.byteLength;
  const body = {
    content: {
      ...parsed.content,
      rounds: parsed.content.rounds.map((round) => ({
        ...round,
        themes: round.themes.map((theme) => ({
          ...theme,
          questions: theme.questions.map(publicationQuestion),
        })),
      })),
    },
    fileSizes,
    ...(sourceHash !== undefined ? { sourceHash } : {}),
  } as never;
  const res = await unwrap(
    replaceId != null
      ? api.PUT("/v1/packages/{id}", { params: { path: { id: replaceId } }, body })
      : api.POST("/v1/packages", { body }),
  );
  let links: Record<string, string> = res.uploadLinks;
  if (replaceId != null && res.uploadStatus !== "ready") {
    // A replaced package mostly reuses stored files: send only what storage lacks.
    onProgress(idle("checking"));
    const state = await getUploadState(res.id).catch(() => null);
    if (state) links = state.uploadLinks;
  }
  const pending: PendingFile[] = [];
  for (const [md5, url] of Object.entries(links)) {
    const file = parsed.files.get(md5.toLowerCase());
    // A file the archive lacked was already reported as a warning before upload;
    // one opened from storage is already there.
    if (file && file.bytes.byteLength > 0) pending.push({ url, file });
  }
  await stashFiles(
    res.id,
    pending.map((p) => p.file),
  );
  const failed = await uploadMedia(res.id, pending, onProgress);
  return { id: res.id, failed, savings, ...(await confirm(res.id, onProgress)) };
}

/**
 * Finishes an interrupted upload: asks the server which files storage still
 * lacks (with fresh links) and sends those found in `files`.
 */
export async function resumeUpload(
  id: number,
  files: Map<string, MediaFile>,
  onProgress: (p: UploadProgress) => void,
): Promise<UploadResult & { unmatched: string[] }> {
  onProgress(idle("checking"));
  const state = await getUploadState(id);
  return resumeWithState(state, files, onProgress);
}

async function resumeWithState(
  state: UploadState,
  files: Map<string, MediaFile>,
  onProgress: (p: UploadProgress) => void,
): Promise<UploadResult & { unmatched: string[] }> {
  const id = state.id;
  if (state.status === "ready") {
    await clearStash(id);
    return { id, failed: [], state, unmatched: [] };
  }
  const pending: PendingFile[] = [];
  const unmatched: string[] = [];
  for (const md5 of state.missing) {
    const file = files.get(md5);
    const url = state.uploadLinks[md5];
    if (file && url && file.bytes.byteLength > 0) pending.push({ url, file });
    else if (!state.unchecked?.includes(md5)) unmatched.push(md5);
  }
  if (!pending.length) return { id, failed: [], state, unmatched };
  const failed = await uploadMedia(id, pending, onProgress);
  return { id, failed, unmatched, ...(await confirm(id, onProgress)) };
}

/**
 * Resumes from a package file picked again. Its media is matched to the
 * missing files by MD5, first as it is, then re-encoded the way the first
 * upload did. Encoders don't always give the same bytes twice (video), so
 * when files still don't match the package is saved again from this file
 * (same id), and only what storage lacks is sent.
 */
/** Error code: the picked file is not the one the package was uploaded from. */
export const RESUME_OTHER_SOURCE = "otherSource";

export async function resumeFromFile(
  id: number,
  parsed: ParsedPackage,
  onProgress: (p: UploadProgress) => void,
): Promise<UploadResult & { unmatched: string[] }> {
  assertPlayableCompatibility(parsed.content, parsed.warnings);
  onProgress(idle("checking"));
  const state = await getUploadState(id);
  // An incomplete check is not evidence that the stored encoding needs replacing.
  const unchecked = new Set(state.unchecked);
  const covered = (files: Map<string, MediaFile>) =>
    state.missing.every((m) => files.has(m) || unchecked.has(m));
  const files = new Map([...(await loadStash(id, state.missing)), ...parsed.files]);
  // A digest match alone cannot resume an old upload with no approved length.
  // Keep the source fingerprint check below before replacing any content.
  const hasLinks = state.missing.every((md5) => state.uploadLinks[md5] || unchecked.has(md5));
  if (state.status === "ready" || (hasLinks && covered(files))) {
    return resumeWithState(state, files, onProgress);
  }

  let source = parsed;
  if (!covered(files) && parsed.files.size > 0) {
    const { optimizePackage } = await import("./optimize/index");
    source = (
      await optimizePackage(parsed, (p) => onProgress({ ...idle("optimizing"), optimize: p }))
    ).parsed;
    for (const [md5, f] of source.files) files.set(md5, f);
    if (hasLinks && covered(files)) return resumeWithState(state, files, onProgress);
  }

  // Saving again replaces the whole package: only from the file it came from
  const hash = contentHash(parsed);
  for (let offset = 0; ; offset += DUPLICATES_PAGE_SIZE) {
    const matches = await findDuplicates(hash, offset);
    if (matches.some((pack) => pack.id === id)) break;
    if (matches.length < DUPLICATES_PAGE_SIZE) throw new Error(RESUME_OTHER_SOURCE);
  }

  const result = await uploadPreparedPackage(source, onProgress, id, hash);
  return { ...result, unmatched: [] };
}

/** Asks the server whether every file arrived; a finished package drops its stash. */
async function confirm(
  id: number,
  onProgress: (p: UploadProgress) => void,
): Promise<Pick<UploadResult, "state" | "confirmationError">> {
  onProgress(idle("checking"));
  try {
    const state = await getUploadState(id);
    if (state.status === "ready") await clearStash(id);
    return { state };
  } catch (error) {
    if (error instanceof ApiError && (error.status === 413 || error.status === 507)) {
      return { state: null, confirmationError: error.message };
    }
    return { state: null };
  } finally {
    onProgress(idle("done"));
  }
}

async function uploadMedia(
  packageId: number,
  pending: PendingFile[],
  onProgress: (p: UploadProgress) => void,
): Promise<PendingFile[]> {
  const totalBytes = pending.reduce((n, p) => n + p.file.bytes.byteLength, 0);
  const queue = pending.map((item) => ({
    item,
    row: {
      md5: item.file.md5,
      name: item.file.name,
      type: item.file.type,
      bytes: item.file.bytes.byteLength,
      sent: 0,
      state: "waiting",
    } as FileProgress,
  }));
  const files = queue.map((q) => q.row);
  let done = 0;
  const report = (phase: UploadProgress["phase"]) =>
    onProgress({
      phase,
      done,
      total: pending.length,
      sentBytes: files.reduce((a, f) => a + f.sent, 0),
      totalBytes,
      files: files.map((f) => ({ ...f })),
    });
  report("media");

  const failed: PendingFile[] = [];
  const worker = async () => {
    for (let next = queue.shift(); next; next = queue.shift()) {
      const { item, row } = next;
      row.state = "uploading";
      report("media");
      try {
        await put(item, (n) => {
          row.sent = n;
          report("media");
        });
        row.sent = row.bytes;
        row.state = "done";
        void unstashFile(packageId, item.file.md5);
      } catch {
        row.sent = 0;
        row.state = "failed";
        failed.push(item);
      }
      done += 1;
      report("media");
    }
  };
  await Promise.all(Array.from({ length: Math.min(PARALLEL, pending.length) }, worker));
  return failed;
}

/** XHR rather than fetch: it reports upload progress. */
export function put(
  { url, file }: PendingFile,
  onSent: (bytes: number) => void = () => {},
): Promise<void> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("PUT", url);
    xhr.setRequestHeader("Content-MD5", md5Base64(file.md5));
    xhr.setRequestHeader("If-None-Match", "*");
    xhr.setRequestHeader("Content-Type", mimeFor(file.name));
    xhr.upload.onprogress = (e) => onSent(e.loaded);
    xhr.onload = () =>
      // 412: the storage already has this exact file (another package uses it).
      xhr.status === 412 || (xhr.status >= 200 && xhr.status < 300)
        ? resolve()
        : reject(new ApiError(xhr.statusText || "upload failed", xhr.status));
    xhr.onerror = () => reject(new ApiError("network", 0));
    xhr.send(new Blob([file.bytes as BlobPart]));
  });
}

/** Totals shown before upload. */
export function describe(parsed: ParsedPackage) {
  let questions = 0;
  for (const r of parsed.content.rounds) for (const t of r.themes) questions += t.questions.length;
  let bytes = 0;
  for (const f of parsed.files.values()) bytes += f.bytes.byteLength;
  return { questions, mediaCount: parsed.files.size, bytes };
}
