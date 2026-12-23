import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  jest
} from "@jest/globals";
import dotenv from "dotenv";
import { Environment } from "shared/config/Environment";
import { type ILogger } from "shared/logging/ILogger";
import { createHttpTestClient, type HttpTestClient } from "tests/e2e/harness/HttpTestClient";
import { ServerTestHarness } from "tests/e2e/harness/ServerTestHarness";
import { User } from "infrastructure/database/models/User";
import { deleteAll } from "tests/utils/TypeOrmTestUtils";
import { setTestEnvDefaults } from "tests/utils/utils";

const trusted = "http://localhost:5173";
const otherSite = "https://other.localhost:8443";

describe("Production browser configuration", () => {
  const logger = { info: jest.fn(), warn: jest.fn() } as unknown as ILogger;
  beforeEach(() => {
    jest.replaceProperty(process, "env", { ...process.env });
    setTestEnvDefaults();
    jest.spyOn(dotenv, "config").mockReturnValue({});
    process.env.ENV = "prod";
    process.env.SOCKET_IO_ADMIN_UI_ENABLE = "false";
    delete process.env.SOCKET_IO_CORS_ORIGINS;
    delete process.env.SESSION_CROSS_SITE;
    delete process.env.DISCORD_CLIENT_ID;
    delete process.env.DISCORD_CLIENT_SECRET;
  });
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it.each([
    undefined,
    "",
    "*",
    trusted + ",*",
    "localhost",
    "null",
    "https://*.example.com",
    "https://site.test/path",
    "https://user@site.test"
  ])("rejects %s as a trusted origin at startup", (value) => {
    if (value === undefined) delete process.env.CORS_ORIGINS;
    else process.env.CORS_ORIGINS = value;

    const env = Environment.getInstance(logger, { overwrite: true });
    expect(() => env.load(true)).toThrow(/CORS_ORIGINS/);
  });

  it("accepts exact origins, including explicit ports", () => {
    process.env.CORS_ORIGINS = "https://site.test, https://site.test:8443";
    const env = Environment.getInstance(logger, { overwrite: true });
    env.load(true);
    expect(env.CORS_ORIGINS).toEqual(["https://site.test", "https://site.test:8443"]);
    expect(env.SOCKET_IO_CORS_ORIGINS).toEqual(env.CORS_ORIGINS);
    expect(env.SESSION_SAME_SITE).toBe("lax");
  });

  it("keeps explicit cross-site sessions and the configured Activity origin", () => {
    process.env.CORS_ORIGINS = "https://site.test";
    process.env.SOCKET_IO_CORS_ORIGINS = "https://socket.test";
    process.env.SESSION_CROSS_SITE = "true";
    process.env.DISCORD_CLIENT_ID = "12345";
    process.env.DISCORD_CLIENT_SECRET = "test-secret";
    const env = Environment.getInstance(logger, { overwrite: true });
    env.load(true);
    expect(env.SESSION_SAME_SITE).toBe("none");
    expect(env.CORS_ORIGINS).toEqual(["https://site.test", "https://12345.discordsays.com"]);
    expect(env.SOCKET_IO_CORS_ORIGINS).toEqual([
      "https://socket.test",
      "https://12345.discordsays.com"
    ]);
  });

  it("requires explicit credentials when enabling the production socket admin UI", () => {
    process.env.CORS_ORIGINS = "https://site.test";
    process.env.SOCKET_IO_ADMIN_UI_ENABLE = "true";
    process.env.SOCKET_IO_ADMIN_UI_USERNAME = "operator";
    delete process.env.SOCKET_IO_ADMIN_UI_PASSWORD;
    const env = Environment.getInstance(logger, { overwrite: true });
    expect(() => env.load(true)).toThrow(/SOCKET_IO_ADMIN_UI/);
  });

  it("rejects a wildcard socket override independently", () => {
    process.env.CORS_ORIGINS = "https://site.test";
    process.env.SOCKET_IO_CORS_ORIGINS = "*";
    const env = Environment.getInstance(logger, { overwrite: true });
    expect(() => env.load(true)).toThrow(/SOCKET_IO_CORS_ORIGINS/);
  });
});

describe("Credentialed browser requests", () => {
  let harness: ServerTestHarness;
  let http: HttpTestClient;
  let cookie: string;

  beforeAll(async () => {
    harness = await ServerTestHarness.start({ apiPort: 0 });
  });

  beforeEach(async () => {
    http = createHttpTestClient(harness.serverUrl);
    const login = await http
      .post("/v1/auth/guest")
      .set("Origin", trusted)
      .send({ username: "Profile owner" })
      .expect(200);
    cookie = login.headers["set-cookie"][0].split(";")[0];
  });

  afterEach(async () => {
    await deleteAll(harness.dataSource.getRepository(User));
    await harness.resetState();
  });

  afterAll(async () => {
    await harness?.stop();
  });

  it("allows trusted credentialed reads, preflights and edits", async () => {
    const options = await http
      .options("/v1/me")
      .set("Origin", trusted)
      .set("Access-Control-Request-Method", "PATCH")
      .expect(204);
    expect(options.headers["access-control-allow-origin"]).toBe(trusted);
    expect(options.headers["access-control-allow-credentials"]).toBe("true");
    const edit = await http
      .patch("/v1/me")
      .set("Cookie", cookie)
      .set("Origin", trusted)
      .send({ name: "Allowed name" })
      .expect(200);
    expect(edit.body.name).toBe("Allowed name");
    const me = await http.get("/v1/me").set("Cookie", cookie).set("Origin", trusted).expect(200);
    expect(me.headers["access-control-allow-origin"]).toBe(trusted);
    expect(me.body.name).toBe("Allowed name");
  });

  it.each([
    otherSite,
    "http://localhost:9000",
    "https://localhost:5173",
    "null",
    trusted + "/",
    "https://unknown.test"
  ])("rejects %s without returning CORS approval", async (origin) => {
    const response = await http.get("/v1/me").set("Cookie", cookie).set("Origin", origin);
    expect(response.status).toBe(403);
    expect(response.headers["access-control-allow-origin"]).toBeUndefined();
    expect(response.headers["access-control-allow-credentials"]).toBeUndefined();
  });

  it.each(["cross-site", "same-site"])(
    "preserves the session after a %s logout navigation",
    async (site) => {
      await http
        .get("/v1/auth/logout")
        .set("Cookie", cookie)
        .set("Sec-Fetch-Site", site)
        .expect(403);
      await http
        .head("/V1/auth/logout/")
        .set("Cookie", cookie)
        .set("Sec-Fetch-Site", site)
        .expect(403);
      await http.get("/v1/me").set("Cookie", cookie).expect(200);
      await http
        .get("/v1/auth/logout")
        .set("Cookie", cookie)
        .set("Sec-Fetch-Site", "same-origin")
        .expect(200);
      await http.get("/v1/me").set("Cookie", cookie).expect(401);
    }
  );

  it("stops mutations before handlers, even without a preflight", async () => {
    const before = await http.get("/v1/me").set("Cookie", cookie).expect(200);
    await http
      .options("/v1/me")
      .set("Origin", otherSite)
      .set("Access-Control-Request-Method", "PATCH")
      .expect(403);
    await http
      .patch("/v1/me")
      .set("Cookie", cookie)
      .set("Origin", otherSite)
      .send({ name: "Denied" })
      .expect(403);
    await http.delete("/v1/me").set("Cookie", cookie).set("Origin", otherSite).expect(403);
    await http
      .post("/v1/auth/socket")
      .set("Cookie", cookie)
      .set("Sec-Fetch-Site", "cross-site")
      .send({})
      .expect(403);
    const after = await http.get("/v1/me").set("Cookie", cookie).expect(200);
    expect(after.body.name).toBe(before.body.name);
  });
});
