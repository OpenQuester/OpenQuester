import { afterEach, describe, expect, it, vi } from "vitest";

// openapi-fetch needs an absolute base URL to build requests in the test DOM
vi.mock("@/api/config", () => ({ API_URL: "http://api.test" }));

// The API client keeps the fetch it finds when it is created, so replace it first
const fetchMock = vi.hoisted(() => {
  const mock = vi.fn<typeof fetch>();
  globalThis.fetch = mock;
  return mock;
});

import type { ParsedPackage } from "./types";
import {
  contentHash,
  getUploadState,
  RESUME_OTHER_SOURCE,
  resumeFromFile,
  uploadPackage,
} from "./upload";
import { optimizePackage } from "./optimize/index";

vi.mock("./optimize/index", () => ({ optimizePackage: vi.fn() }));

const json = (body: unknown) =>
  new Response(JSON.stringify(body), {
    status: 200,
    headers: { "content-type": "application/json" },
  });

describe("resuming an upload from a picked file", () => {
  afterEach(() => {
    vi.useRealTimers();
    fetchMock.mockReset();
    vi.mocked(optimizePackage).mockReset();
  });

  it("waits for the upload status retry and confirms the upload", async () => {
    vi.useFakeTimers();
    fetchMock
      .mockResolvedValueOnce(new Response(null, { status: 429, headers: { "Retry-After": "2" } }))
      .mockResolvedValueOnce(json({ id: 7, status: "ready" }));

    const state = getUploadState(7);
    await vi.advanceTimersByTimeAsync(1999);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    await expect(state).resolves.toMatchObject({ status: "ready" });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls.every(([request]) => (request as Request).method === "GET")).toBe(
      true,
    );
  });

  it("reports exhausted reservations without retrying the status check", async () => {
    fetchMock.mockResolvedValueOnce(Response.json({ error: "Too many uploads" }, { status: 429 }));

    await expect(getUploadState(7)).rejects.toMatchObject({
      status: 429,
      message: "Too many uploads",
    });
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it("stops retrying upload status after two retries", async () => {
    vi.useFakeTimers();
    fetchMock.mockImplementation(async () => new Response(null, { status: 503 }));

    const failed = expect(getUploadState(7)).rejects.toMatchObject({ status: 503 });
    await vi.advanceTimersByTimeAsync(4000);
    await failed;
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it("respects a zero retry delay and leaves a dated retry to the user", async () => {
    vi.useFakeTimers();
    fetchMock
      .mockResolvedValueOnce(new Response(null, { status: 429, headers: { "Retry-After": "0" } }))
      .mockResolvedValueOnce(
        new Response(null, {
          status: 503,
          headers: { "Retry-After": new Date(Date.now() + 60_000).toUTCString() },
        }),
      );

    await expect(getUploadState(7)).rejects.toMatchObject({ status: 503 });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("rejects media above the package limit before sending the package", async () => {
    const files = Array.from({ length: 1001 }, (_, order) => ({
      file: { md5: order.toString(16).padStart(32, "0"), type: "image" as const },
      displayTime: null,
      order,
    }));
    const parsed: ParsedPackage = {
      format: "oq",
      warnings: [],
      files: new Map(),
      content: {
        title: "Large package",
        ageRestriction: "NONE",
        tags: [],
        logo: { file: files[0]!.file },
        rounds: [
          {
            name: "Round",
            order: 0,
            type: "simple",
            themes: [
              {
                name: "Theme",
                order: 0,
                questions: Array.from({ length: 51 }, (_, order) => ({
                  type: "simple",
                  order,
                  price: 100,
                  showAnswerDuration: 0,
                  questionFiles: files.slice(order * 20, (order + 1) * 20),
                })),
              },
            ],
          },
        ],
      },
    };

    await expect(uploadPackage(parsed, () => {})).rejects.toMatchObject({
      actual: 1001,
      max: 1000,
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("prepares a replacement once when encoded hashes differ, preserving the source fingerprint", async () => {
    const original = {
      md5: "original",
      type: "audio" as const,
      name: "sound.wav",
      bytes: new Uint8Array(20),
    };
    const encoded = { ...original, md5: "encoded", name: "sound.m4a", bytes: new Uint8Array(10) };
    const parsed: ParsedPackage = {
      format: "oq",
      content: { title: "Same source", rounds: [] } as unknown as ParsedPackage["content"],
      warnings: [],
      files: new Map([[original.md5, original]]),
    };
    vi.mocked(optimizePackage).mockResolvedValue({
      parsed: { ...parsed, files: new Map([[encoded.md5, encoded]]) },
      bytesBefore: 20,
      bytesAfter: 10,
    });
    let replaced = false;
    fetchMock.mockImplementation(async (input) => {
      const request = input as Request;
      const url = new URL(request.url);
      if (url.pathname.endsWith("/upload"))
        return json({
          id: 7,
          status: replaced ? "ready" : "uploading",
          missing: replaced ? [] : ["other-encoded-hash"],
          uploadLinks: {},
        });
      if (url.pathname === "/v1/packages")
        return json({ data: [{ id: 7 }], pageInfo: { total: 1 } });
      if (request.method === "PUT") {
        expect(await request.json()).toMatchObject({
          fileSizes: { encoded: 10 },
          sourceHash: contentHash(parsed),
        });
        replaced = true;
        return json({ id: 7, uploadStatus: "ready", uploadLinks: {} });
      }
      throw new Error(`Unexpected ${request.method} ${url.pathname}`);
    });
    expect((await resumeFromFile(7, parsed, () => {})).state?.status).toBe("ready");
    expect(optimizePackage).toHaveBeenCalledOnce();
  });

  it("resubmits exact lengths for a matching legacy archive with no PUT grant", async () => {
    const image = {
      md5: "a".repeat(32),
      bytes: new Uint8Array(13),
      type: "image" as const,
      name: "picture.png",
    };
    const parsed: ParsedPackage = {
      format: "oq",
      content: { title: "Same", rounds: [], ageRestriction: "NONE", tags: [] },
      files: new Map([[image.md5, image]]),
      warnings: [],
    };
    let replaced = false;
    fetchMock.mockImplementation(async (input) => {
      const request = input as Request;
      const url = new URL(request.url);
      if (url.pathname.endsWith("/upload"))
        return json({
          id: 7,
          status: replaced ? "ready" : "uploading",
          missing: replaced ? [] : [image.md5],
          uploadLinks: {},
        });
      if (url.pathname === "/v1/packages")
        return json({ data: [{ id: 7 }], pageInfo: { total: 1 } });
      if (request.method === "PUT") {
        expect(await request.json()).toMatchObject({
          sourceHash: contentHash(parsed),
          fileSizes: { [image.md5]: 13 },
        });
        replaced = true;
        return json({ id: 7, uploadStatus: "ready", uploadLinks: {} });
      }
      throw new Error("Unexpected request");
    });
    expect((await resumeFromFile(7, parsed, () => {})).state?.status).toBe("ready");
    expect(replaced).toBe(true);
  });

  it("does not replace a package just because storage could not check a file", async () => {
    const parsed: ParsedPackage = {
      format: "oq",
      content: { title: "Quiz", rounds: [], ageRestriction: "NONE", tags: [] },
      files: new Map(),
      warnings: [],
    };
    const state = { id: 7, status: "uploading", missing: ["a"], unchecked: ["a"], uploadLinks: {} };
    fetchMock.mockResolvedValueOnce(json(state)).mockResolvedValueOnce(json({ data: [{ id: 7 }] }));
    const result = await resumeFromFile(7, parsed, () => {});
    expect(result.state).toEqual(state);
    expect(result.unmatched).toEqual([]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("refuses to replace the package from a different file", async () => {
    fetchMock.mockImplementation(async (input) => {
      const url = String(input instanceof Request ? input.url : input);
      if (url.includes("/v1/packages/7/upload"))
        return json({
          id: 7,
          status: "uploading",
          totalFiles: 1,
          uploadedFiles: 0,
          missing: ["a".repeat(32)],
          uploadLinks: {},
        });
      if (url.includes("sourceHash=")) return json({ data: [], pageInfo: { total: 0 } });
      throw new Error(`unexpected request ${url}`);
    });
    const parsed: ParsedPackage = {
      format: "oq",
      content: { title: "Other", rounds: [] } as unknown as ParsedPackage["content"],
      files: new Map(),
      warnings: [],
    };

    await expect(resumeFromFile(7, parsed, () => {})).rejects.toThrow(RESUME_OTHER_SOURCE);
    // Nothing was saved over the package
    expect(
      fetchMock.mock.calls.some(([input]) => input instanceof Request && input.method === "PUT"),
    ).toBe(false);
  });

  it.each([0, 5])(
    "can verify the original source at duplicate-list offset %s",
    async (matchOffset) => {
      const parsed: ParsedPackage = {
        format: "oq",
        content: { title: "Same title", rounds: [] } as unknown as ParsedPackage["content"],
        files: new Map(),
        warnings: [],
      };
      let replaced = false;
      const offsets: number[] = [];
      fetchMock.mockImplementation(async (input) => {
        const request = input as Request;
        const url = new URL(request.url);
        if (url.pathname === "/v1/packages/7/upload")
          return json({
            id: 7,
            status: replaced ? "ready" : "uploading",
            totalFiles: 1,
            uploadedFiles: replaced ? 1 : 0,
            missing: replaced ? [] : ["a".repeat(32)],
            uploadLinks: {},
          });
        if (url.pathname === "/v1/packages") {
          expect(url.searchParams.get("sourceHash")).toBe(contentHash(parsed));
          const offset = Number(url.searchParams.get("offset"));
          offsets.push(offset);
          return json({
            data: offset === matchOffset ? [{ id: 7 }] : [8, 9, 10, 11, 12].map((id) => ({ id })),
            pageInfo: { total: matchOffset + 1 },
          });
        }
        if (url.pathname === "/v1/packages/7" && request.method === "PUT") {
          expect(await request.json()).toMatchObject({
            content: parsed.content,
            sourceHash: contentHash(parsed),
          });
          replaced = true;
          return json({ id: 7, uploadStatus: "ready", uploadLinks: {} });
        }
        throw new Error(`unexpected request ${request.method} ${url}`);
      });
      expect((await resumeFromFile(7, parsed, () => {})).state?.status).toBe("ready");
      expect(replaced).toBe(true);
      expect(offsets).toEqual(matchOffset ? [0, 5] : [0]);
    },
  );
});
