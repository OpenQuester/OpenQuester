import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { afterEach, expect, it, vi } from "vitest";

import {
  emptyPackage,
  newQuestion,
  newRound,
  newTheme,
  toUpload,
} from "@/features/package-editor/packageDraft";
import { PublishPackageDialog } from "@/features/package-editor/PublishPackageDialog";
import {
  createPackageEditorStore,
  PackageEditorContext,
} from "@/features/package-editor/packageEditorStore";
import { validatePackage } from "@/features/package-editor/validatePackage";
import type { ImportWarning, MediaFile, ParsedPackage } from "./types";
import { parseSiq } from "./siq";
import { SI_SCRIPT_TEMPLATES } from "./siqScript";
import type * as Upload from "./upload";
import { resumeFromFile, uploadPackage } from "./upload";
import { UploadPackagePage } from "./UploadPackagePage";
import { draftFromParsed } from "@/features/package-editor/createDraft";
import { optimizePackage } from "./optimize/index";

vi.mock("@/features/package-editor/createDraft", () => ({ draftFromParsed: vi.fn() }));
vi.mock("./optimize/index", () => ({
  optimizePackage: vi.fn(async (parsed: ParsedPackage) => ({
    parsed,
    bytesBefore: 0,
    bytesAfter: 0,
  })),
}));

vi.mock("@/api/config", () => ({ API_URL: "http://api.test" }));
const { fetchMock, readFile } = vi.hoisted(() => {
  const fetchMock = vi.fn<typeof fetch>();
  globalThis.fetch = fetchMock;
  return { fetchMock, readFile: vi.fn() };
});
vi.mock("./upload", async (importOriginal) => ({
  ...(await importOriginal<typeof Upload>()),
  readPackageFile: readFile,
}));
vi.mock("@tanstack/react-router", () => ({
  Link: ({
    to,
    params,
    children,
  }: {
    to: string;
    params?: Record<string, string>;
    children: ReactNode;
  }) => <a href={to.replace(/\$(\w+)/g, (_, key: string) => params?.[key] ?? key)}>{children}</a>,
  useNavigate: () => vi.fn(),
}));

afterEach(() => {
  fetchMock.mockReset();
  readFile.mockReset();
  vi.mocked(draftFromParsed).mockReset();
});

const promptParam = '<param name="question" type="content"><item>Prompt</item></param>';
const secretParams =
  promptParam +
  '<param name="selectionMode">any</param>' +
  '<param name="price" type="numberSet"><numberSet minimum="100" maximum="500" step="50"/></param>';
const legacyNoRisk = SI_SCRIPT_TEMPLATES.noRisk!.replace(">multiply<", ">noRisk<").replace(
  '<param name="duration" isRef="true">answerDuration</param>',
  "",
);
const selectParams =
  promptParam +
  '<param name="answerType">select</param>' +
  '<param name="answerOptions" type="group"><param name="42"><item>Right</item></param><param name="B"><item>Wrong</item></param></param>';

it.each([
  [
    "auction",
    SI_SCRIPT_TEMPLATES.stake!,
    promptParam,
    { type: "stake", subType: "simple", maxPrice: null, script: null },
  ],
  [
    "custom",
    SI_SCRIPT_TEMPLATES.stakeAll!,
    promptParam,
    { type: "stake", subType: "forEveryone", maxPrice: null, script: null },
  ],
  [
    "custom",
    SI_SCRIPT_TEMPLATES.forAll!,
    promptParam,
    { type: "simple", subType: "forEveryone", script: null },
  ],
  ...(["secret", "secretPublicPrice", "secretOpenerPrice", "secretNoQuestion"] as const).map(
    (kind) =>
      [
        kind === "secret" ? "custom" : kind,
        SI_SCRIPT_TEMPLATES[kind]!,
        secretParams,
        {
          type: "secret",
          subType: "simple",
          transferType: "any",
          script: null,
          secretRules: {
            outcome: kind === "secretNoQuestion" ? "award" : "question",
            priceAnnouncement: ["secret", "secretNoQuestion"].includes(kind)
              ? "afterTransfer"
              : "beforeTransfer",
            priceChooser: kind === "secretOpenerPrice" ? "opener" : "receiver",
            priceRule: { kind: "range", min: 100, max: 500, step: 50 },
          },
        },
      ] as const,
  ),
  [
    "sponsored",
    legacyNoRisk,
    promptParam,
    { type: "noRisk", subType: "simple", priceMultiplier: 2, script: null },
  ],
  ...["noRisk", "forYourself", "sponsored", "custom"].map(
    (kind) =>
      [
        kind,
        SI_SCRIPT_TEMPLATES.noRisk!,
        promptParam,
        {
          ...(kind === "custom"
            ? { type: "simple" }
            : { type: "noRisk", subType: "simple", priceMultiplier: 2 }),
          script: expect.objectContaining({
            steps: expect.arrayContaining([{ op: "setPrice", mode: "multiply" }]),
          }),
        },
      ] as const,
  ),
  [
    "stake",
    SI_SCRIPT_TEMPLATES.stake!,
    selectParams,
    {
      type: "stake",
      subType: "simple",
      maxPrice: null,
      script: expect.objectContaining({
        steps: expect.arrayContaining([
          expect.objectContaining({
            op: "setAnswerType",
            answerType: "select",
            correctChoiceOrder: 0,
          }),
        ]),
      }),
    },
  ],
] as const)(
  "posts valid SIQ question fields for source type %s",
  async (kind, script, params, expected) => {
    const xml = `<package name="SIQ"><rounds><round name="R"><themes><theme name="T"><questions><question type="${kind}" price="100"><params>${params}</params><script>${script}</script><right><answer>42</answer></right></question></questions></theme></themes></round></rounds></package>`;
    const parsed = await parseSiq({ "content.xml": new TextEncoder().encode(xml) });
    fetchMock.mockImplementation(async (request) =>
      Response.json(
        (request as Request).method === "POST"
          ? { id: 7, uploadStatus: "ready", uploadLinks: {} }
          : { id: 7, status: "ready", missing: [], uploadLinks: {} },
      ),
    );

    await uploadPackage(parsed, vi.fn());

    const [post] = fetchMock.mock.calls[0]!;
    expect(post).toMatchObject({ method: "POST", url: "http://api.test/v1/packages" });
    const body = await (post as Request).json();
    const question = body.content.rounds[0].themes[0].questions[0];
    expect(question).toMatchObject(expected);
  },
);

it("reports a busy upload synchronously before loading or running the encoders", async () => {
  vi.mocked(optimizePackage).mockRejectedValueOnce(new Error("encoder failed"));
  const progress = vi.fn();
  const file: MediaFile = {
    md5: "image",
    type: "image",
    name: "image.png",
    bytes: new Uint8Array([1]),
  };
  const job = uploadPackage(
    {
      format: "oq",
      content: toUpload(emptyPackage("Busy")),
      warnings: [],
      files: new Map([[file.md5, file]]),
    },
    progress,
  );
  expect(progress).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ phase: "optimizing" }),
  );
  await expect(job).rejects.toThrow("encoder failed");
});

it("keeps an imported package review retryable when creating a local draft fails", async () => {
  const parsed: ParsedPackage = {
    format: "oq",
    content: toUpload(emptyPackage("Recover me")),
    files: new Map(),
    warnings: [],
  };
  readFile.mockResolvedValue(parsed);
  vi.mocked(draftFromParsed)
    .mockRejectedValueOnce(new Error("Storage full"))
    .mockResolvedValueOnce("retry-draft");
  fetchMock.mockResolvedValue(
    new Response(JSON.stringify({ data: [], pageInfo: { total: 0 } }), {
      headers: { "content-type": "application/json" },
    }),
  );
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity } },
  });
  client.setQueryData(["me"], { id: 1, username: "Author", isGuest: false });
  client.setQueryData(["auth-settings"], { oauthProviders: [] });
  const view = render(
    <QueryClientProvider client={client}>
      <UploadPackagePage />
    </QueryClientProvider>,
  );
  const user = userEvent.setup();
  await user.upload(
    view.container.querySelector<HTMLInputElement>("input[type=file]")!,
    new File(["archive"], "recover.oq"),
  );
  await user.click(await screen.findByTestId("upload-edit"));
  expect(await screen.findByRole("alert")).toHaveTextContent("Storage full");
  expect(screen.getByTestId("upload-review")).toHaveTextContent("Recover me");
  expect(screen.getByTestId("upload-edit")).toBeEnabled();
  await user.click(screen.getByTestId("upload-edit"));
  expect(draftFromParsed).toHaveBeenCalledTimes(2);
  expect(draftFromParsed).toHaveBeenLastCalledWith(parsed);
  client.clear();
});

it.each([
  ["choiceCorrectUnresolved", "choice"],
  ["siqCompatibility", "script"],
  ["contentNeedsRepair", "content"],
  ["pointInvalid", "point coordinates"],
  ["pointTargetMissing", "point image"],
  [undefined, "point fields"],
] as const)("requires repair for %s (%s) before upload or resume", async (code, feature) => {
  const pkg = emptyPackage("Needs repair");
  const criticalIssue: ImportWarning[] =
    code === "siqCompatibility" || code === "contentNeedsRepair"
      ? [{ code, feature, severity: "critical", resolution: "needsRepair", where: "Round › Theme" }]
      : [];
  const question = newQuestion(100, { text: "Q", compatibilityIssues: criticalIssue });
  if (feature === "point fields") {
    question.answerType = "point";
    question.answerPoint = { x: 0.5, y: 0.5 };
  }
  pkg.rounds = [{ ...newRound("Round"), themes: [newTheme("Theme", [question])] }];
  const parsed: ParsedPackage = {
    format: "oq",
    content: toUpload(pkg),
    files: new Map(),
    warnings: criticalIssue.length ? criticalIssue : code ? [{ code, where: "Round › Theme" }] : [],
  };

  readFile.mockResolvedValue(parsed);
  vi.mocked(draftFromParsed).mockResolvedValue("repair-draft");
  fetchMock.mockImplementation(
    async () =>
      new Response(
        JSON.stringify({
          data: [
            {
              id: 7,
              title: "Earlier upload",
              createdAt: "2026-11-10",
              author: { id: 1, username: "Author" },
              uploadStatus: "uploading",
            },
          ],
          pageInfo: { total: 1 },
        }),
        { headers: { "content-type": "application/json" } },
      ),
  );
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity } },
  });
  client.setQueryData(["me"], { id: 1, username: "Author", isGuest: false });
  client.setQueryData(["auth-settings"], { oauthProviders: [] });
  const view = render(
    <QueryClientProvider client={client}>
      <UploadPackagePage />
    </QueryClientProvider>,
  );
  const user = userEvent.setup();
  await user.upload(
    view.container.querySelector<HTMLInputElement>("input[type=file]")!,
    new File(["archive"], "repair.oq"),
  );
  expect(await screen.findByTestId("upload-warnings")).toHaveTextContent(/before publishing/i);
  expect(screen.getByTestId("upload-warnings")).not.toHaveTextContent("The package still uploads");
  expect(screen.getByRole("button", { name: /^upload/i })).toBeDisabled();
  expect(await screen.findByRole("button", { name: "Finish this upload" })).toBeDisabled();
  await user.click(screen.getByTestId("upload-edit"));
  expect(draftFromParsed).toHaveBeenCalledWith(parsed);

  fetchMock.mockClear();
  const progress = vi.fn();
  await expect(uploadPackage(parsed, progress)).rejects.toThrow("compatibilityNeedsRepair");
  await expect(resumeFromFile(7, parsed, progress)).rejects.toThrow("compatibilityNeedsRepair");
  expect(progress).not.toHaveBeenCalled();
  expect(fetchMock).not.toHaveBeenCalled();
  client.clear();
});

it("retries finishing the selected upload without creating a copy", async () => {
  const pkg = emptyPackage("Earlier upload");
  pkg.rounds = [{ ...newRound("Round"), themes: [newTheme("Theme", [newQuestion(100)])] }];
  readFile.mockResolvedValue({
    format: "oq",
    content: toUpload(pkg),
    files: new Map(),
    warnings: [],
  });
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity } },
  });
  client.setQueryData(["me"], { id: 1, username: "Author", isGuest: false });
  client.setQueryData(["auth-settings"], { oauthProviders: [] });
  const earlier = {
    id: 7,
    title: pkg.title,
    author: { id: 1 },
    createdAt: "2026-11-10",
    uploadStatus: "uploading",
  };
  fetchMock
    .mockResolvedValueOnce(Response.json({ data: [earlier], pageInfo: { total: 1 } }))
    .mockResolvedValueOnce(
      Response.json({ error: "Busy" }, { status: 429, headers: { "Retry-After": "30" } }),
    )
    .mockResolvedValueOnce(Response.json({ id: 7, status: "ready", missing: [], uploadLinks: {} }));
  const { container } = render(
    <QueryClientProvider client={client}>
      <UploadPackagePage />
    </QueryClientProvider>,
  );
  const user = userEvent.setup();
  await user.upload(
    container.querySelector<HTMLInputElement>("input[type=file]")!,
    new File(["archive"], "quiz.oq"),
  );
  await user.click(await screen.findByRole("button", { name: "Finish this upload" }));
  await user.click(await screen.findByRole("button", { name: "Try again" }));
  expect(await screen.findByTestId("upload-done")).toBeVisible();
  expect(fetchMock.mock.calls.map(([input]) => (input as Request).method)).toEqual([
    "GET",
    "GET",
    "GET",
  ]);
  expect((fetchMock.mock.calls[2]![0] as Request).url).toMatch(/\/v1\/packages\/7\/upload$/);
  client.clear();
});

it.each([
  ["upload", false, undefined],
  ["upload", true, undefined],
  ["publish", false, undefined],
  ["publish", true, undefined],
  ["upload", false, 413],
  ["publish", false, 507],
] as const)(
  "keeps %s resumable unless the final server status is ready (%s), quota status %s",
  async (surface, ready, quotaStatus) => {
    const md5 = "a".repeat(32);
    const question = newQuestion(100, {
      text: "Q?",
      answerText: "A",
      questionFiles: [{ md5, type: "image", displayTime: null }],
    });
    const pkg = {
      ...emptyPackage("Quiz"),
      rounds: [{ ...newRound("Round"), themes: [newTheme("Theme", [question])] }],
    };
    const parsed: ParsedPackage = {
      format: "oq",
      content: toUpload(pkg),
      files: new Map(),
      warnings: [
        { code: "missingFile", where: "", detail: md5 },
        { code: "htmlQuestionRemoved", where: "Round › Theme › 200" },
      ],
    };
    readFile.mockResolvedValue(parsed);
    fetchMock.mockImplementation(async (input) => {
      const request = input as Request;
      const url = new URL(request.url);
      const json = (body: unknown, status = 200) =>
        new Response(JSON.stringify(body), {
          status,
          headers: { "content-type": "application/json" },
        });
      if (url.pathname === "/v1/packages" && request.method === "GET")
        return json({ data: [], pageInfo: { total: 0 } });
      if (url.pathname === "/v1/packages" && request.method === "POST")
        return json({
          id: 7,
          uploadStatus: "uploading",
          uploadLinks: { [md5]: "https://media.example/missing" },
        });
      if (url.pathname === "/v1/packages/7/upload")
        return ready
          ? json({
              id: 7,
              status: "ready",
              totalFiles: 1,
              uploadedFiles: 1,
              missing: [],
              uploadLinks: {},
            })
          : json(
              { error: quotaStatus ? "Storage limit exceeded" : "status unavailable" },
              quotaStatus ?? 500,
            );
      throw new Error(`unexpected request ${request.method} ${url}`);
    });
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false, staleTime: Infinity } },
    });
    client.setQueryData(["me"], { id: 1, username: "Author", isGuest: false });
    const media = new Map<string, MediaFile>([
      [
        md5,
        {
          md5,
          type: "image",
          name: "remote.png",
          bytes: new Uint8Array(),
          url: "https://media.example/old-file",
        },
      ],
    ]);
    const store = createPackageEditorStore({ draftId: "completion", pkg, media, savedAt: null });
    const { container } = render(
      <QueryClientProvider client={client}>
        {surface === "upload" ? (
          <UploadPackagePage />
        ) : (
          <PackageEditorContext.Provider value={store}>
            <PublishPackageDialog
              open
              onClose={() => {}}
              report={validatePackage(pkg, (hash) => media.has(hash))}
              onJump={() => {}}
            />
          </PackageEditorContext.Provider>
        )}
      </QueryClientProvider>,
    );
    const user = userEvent.setup();
    if (surface === "upload") {
      await user.upload(
        container.querySelector<HTMLInputElement>("input[type=file]")!,
        new File(["archive"], "quiz.oq"),
      );
      const upload = await screen.findByRole("button", { name: "Upload package" });
      expect(upload).toBeEnabled();
      await user.click(upload);
      await screen.findByTestId(ready ? "upload-done" : "upload-partial");
    } else {
      await user.click(screen.getByTestId("publish-confirm"));
      await screen.findByTestId("publish-done");
    }
    const resume =
      surface === "upload"
        ? screen.queryByRole("link", { name: "Finish later" })
        : document.querySelector('a[href="/packages/7/upload"]');
    expect(Boolean(resume)).toBe(!ready);
    if (quotaStatus) expect(screen.getByRole("alert")).toHaveTextContent("Storage limit exceeded");
    if (!ready && surface === "upload" && !quotaStatus) {
      expect(resume).toHaveAttribute("href", "/packages/mine");
      expect(screen.getByRole("alert")).toHaveTextContent(
        "Its upload status could not be confirmed",
      );
      expect(screen.getByRole("button", { name: "Try again" })).toBeEnabled();
    }
    if (surface === "publish") {
      expect(Boolean(screen.queryByText("Package uploaded"))).toBe(ready);
      expect(Boolean(document.querySelector('a[href="/games/new"]'))).toBe(ready);
    }
    expect(
      fetchMock.mock.calls.some(([input]) =>
        (input as Request).url.endsWith("/v1/packages/7/upload"),
      ),
    ).toBe(true);
  },
);
