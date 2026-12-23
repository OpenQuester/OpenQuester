import fs from "node:fs";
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

import { UserService } from "application/services/user/UserService";
import { ClientResponse } from "domain/enums/ClientResponse";
import { HttpStatus } from "domain/enums/HttpStatus";
import { ClientError } from "domain/errors/ClientError";
import { User } from "infrastructure/database/models/User";
import { AccountSessions_0_34_7_1794418572618 as AccountSessions } from "infrastructure/database/migrations/0.34.7_AccountSessions_1794418572618";
import { createHttpTestClient, type HttpTestClient } from "tests/e2e/harness/HttpTestClient";
import { ServerTestHarness } from "tests/e2e/harness/ServerTestHarness";

describe("Session authentication", () => {
  let harness: ServerTestHarness;
  let http: HttpTestClient;
  let user: User;
  let cookie: string;

  beforeAll(async () => {
    harness = await ServerTestHarness.start({ apiPort: 0 });
  });

  beforeEach(async () => {
    http = createHttpTestClient(harness.serverUrl);
    const users = harness.dataSource.getRepository(User);
    user = await users.save(
      users.create({ username: "session-test", is_guest: true, is_deleted: false })
    );
    const login = await http.post("/v1/test/login").send({ userId: user.id });
    expect(login.status).toBe(200);
    const cookies = login.headers["set-cookie"] as unknown as string[];
    cookie = cookies.map((value) => value.split(";")[0]).join("; ");
  });

  afterEach(async () => {
    jest.restoreAllMocks();
    await harness.dataSource.getRepository(User).delete({ username: "session-test" });
    await harness.resetState();
  });

  afterAll(async () => {
    await harness?.stop();
  });

  it("migrates legacy sessions and keeps pre-existing bans revoked after restore", async () => {
    const runner = harness.dataSource.createQueryRunner();
    await runner.startTransaction();
    try {
      const migration = new AccountSessions();
      await migration.down(runner);
      await runner.query('UPDATE "user" SET "is_banned" = true WHERE "id" = $1', [user.id]);
      await migration.up(runner);
      const account = await runner.manager.findOneOrFail(User, {
        select: ["id", "session_version"],
        where: { id: user.id }
      });
      expect(account.session_version).toBe(1);
    } finally {
      await runner.rollbackTransaction();
      await runner.release();
    }
  });

  it("invalidates a session whose user was deleted and keeps serving requests", async () => {
    const users = harness.dataSource.getRepository(User);
    await users.delete(user.id);

    const stale = await http.get("/v1/me").set("Cookie", cookie);
    expect(stale.status).toBe(401);
    expect(stale.body.error).toEqual(expect.any(String));

    // The stale session must stay unauthenticated even if this user ID is reused.
    await users.save(user);
    const retry = await http.get("/v1/me").set("Cookie", cookie);
    expect(retry.status).toBe(401);

    const login = await http.post("/v1/test/login").send({ userId: user.id });
    expect(login.status).toBe(200);
    const me = await http.get("/v1/me").set("Cookie", login.headers["set-cookie"]);
    expect(me.status).toBe(200);
    expect(me.body.id).toBe(user.id);
  });

  it("bypasses session lookup for public routes and rejects unauthenticated protected requests", async () => {
    const lookup = jest.spyOn(UserService.prototype, "getUserBySession");

    const publicResponse = await http.get("/v1/auth/settings").set("Cookie", cookie);
    expect(publicResponse.status).toBe(200);
    const protectedResponse = await http.get("/v1/me");
    expect(protectedResponse.status).toBe(401);
    expect(lookup).not.toHaveBeenCalled();
  });

  it("uses the installed catalog for unauthenticated errors without reading other files", async () => {
    const reads = jest.spyOn(fs.promises, "readFile");
    for (const language of ["en", "EN-US", "fr, en;q=0.8", "./en", ".//en"]) {
      const res = await http.get("/v1/me").set("Accept-Language", language).expect(401);
      expect(res.body.error).toBe("Access denied");
    }
    expect(reads).not.toHaveBeenCalled();
  });

  it.each([
    { error: new Error("Session lookup failed"), status: HttpStatus.INTERNAL },
    {
      error: new ClientError(ClientResponse.NO_PERMISSION, HttpStatus.FORBIDDEN),
      status: HttpStatus.FORBIDDEN
    }
  ])(
    "forwards lookup failures as $status and preserves the valid session",
    async ({ error, status }) => {
      jest.spyOn(UserService.prototype, "getUserBySession").mockRejectedValueOnce(error);

      const failed = await http.get("/v1/me").set("Cookie", cookie);
      expect(failed.status).toBe(status);
      expect(failed.body.error).toEqual(expect.any(String));

      const me = await http.get("/v1/me").set("Cookie", cookie);
      expect(me.status).toBe(200);
      expect(me.body.id).toBe(user.id);
    }
  );
});
