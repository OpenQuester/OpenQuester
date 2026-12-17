import { inject, singleton } from "tsyringe";

import { ClientResponse } from "domain/enums/ClientResponse";
import { HttpStatus } from "domain/enums/HttpStatus";
import { ClientError } from "domain/errors/ClientError";
import { type DiscordProfile } from "domain/types/discord/DiscordProfile";
import { type DiscordToken } from "domain/types/discord/DiscordToken";
import { DiscordApiClient } from "infrastructure/discord/DiscordApiClient";
import { type Environment } from "shared/config/Environment";
import { DI_TOKENS } from "shared/di/tokens";

/** Discord sign-in calls that need the server (the client secret, or Discord's API) */
@singleton()
export class DiscordAuthService {
  constructor(
    @inject(DI_TOKENS.Environment) private readonly env: Environment,
    private readonly discordApiClient: DiscordApiClient
  ) {
    //
  }

  /** Swaps the Activity's `authorize` code for a Discord access token */
  public async exchangeActivityCode(code: string): Promise<DiscordToken> {
    if (!this.env.DISCORD_ACTIVITY_ENABLED) {
      throw new ClientError(ClientResponse.DISCORD_ACTIVITY_DISABLED, HttpStatus.NOT_FOUND);
    }

    return this.discordApiClient.exchangeCode(code);
  }

  /** Website PKCE and Activity sign-ins must authorize the same configured application. */
  public async getCurrentUser(token: string, scheme?: string | null): Promise<DiscordProfile> {
    // Older clients may send the whole Bearer header in token and omit tokenSchema.
    const credential = scheme ? `${scheme} ${token}` : token;
    const bearer = /^(?:Bearer )?([!-~]+)$/i.exec(credential);
    if (!this.env.DISCORD_CLIENT_ID || !bearer) {
      throw this.tokenRejected();
    }

    const authorization = `Bearer ${bearer[1]}`;
    const grant = await this.discordApiClient.getAuthorization(authorization);
    const userId = grant?.user?.id;
    const validGrant =
      grant?.application?.id === this.env.DISCORD_CLIENT_ID &&
      Array.isArray(grant.scopes) &&
      grant.scopes.every((scope) => typeof scope === "string") &&
      grant.scopes.includes("identify") &&
      typeof grant.expires === "string" &&
      Date.parse(grant.expires) > Date.now() &&
      typeof userId === "string" &&
      userId.length > 0;
    if (!validGrant) {
      throw this.tokenRejected();
    }

    // Fetch the full profile, including email when the user granted that scope.
    const profile = await this.discordApiClient.getCurrentUser(authorization);
    if (profile?.id !== userId) {
      throw this.tokenRejected();
    }
    return profile;
  }

  private tokenRejected(): ClientError {
    return new ClientError(ClientResponse.DISCORD_TOKEN_REJECTED, HttpStatus.UNAUTHORIZED);
  }
}
