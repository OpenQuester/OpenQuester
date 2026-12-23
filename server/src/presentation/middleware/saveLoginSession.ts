import type { Request } from "express";

import type { UserService } from "application/services/user/UserService";
import { ClientResponse } from "domain/enums/ClientResponse";
import { ClientError } from "domain/errors/ClientError";

/** Recheck status at issuance, then rotate the cookie without losing Activity attributes. */
export async function saveLoginSession(req: Request, users: UserService, userId: number) {
  const account = await users.getUserBySession(userId, {
    select: ["id", "is_guest", "session_version"],
    relations: []
  });
  const { cookie, discordActivity } = req.session;
  try {
    await new Promise<void>((resolve, reject) =>
      req.session.regenerate((err) => (err ? reject(err) : resolve()))
    );
    req.session.cookie = cookie;
    req.session.discordActivity = discordActivity;
    req.session.userId = account.id;
    req.session.sessionVersion = account.session_version;
    req.session.isGuest = account.is_guest;
    await new Promise<void>((resolve, reject) =>
      req.session.save((err) => (err ? reject(err) : resolve()))
    );
  } catch {
    throw new ClientError(ClientResponse.SESSION_SAVING_ERROR);
  }
}
