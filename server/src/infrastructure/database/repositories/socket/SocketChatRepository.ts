import { singleton } from "tsyringe";

import { GAME_CHAT_NSP, GAME_CHAT_TTL } from "domain/constants/game";
import { SOCKET_SESSION_PREFIX, SOCKET_USER_PREFIX } from "domain/constants/socket";
import { ClientResponse } from "domain/enums/ClientResponse";
import { ClientError } from "domain/errors/ClientError";
import { ChatMapper } from "domain/mappers/ChatMapper";
import { ChatMessageDTO } from "domain/types/dto/game/chat/ChatMessageDTO";
import { ChatSaveInputData } from "domain/types/socket/chat/ChatSaveInputData";
import { ValueUtils } from "domain/utils/ValueUtils";
import { RedisRepository } from "infrastructure/database/repositories/RedisRepository";

/**
 * Repository for game chat messages (stored in Redis).
 */
@singleton()
export class SocketChatRepository {
  constructor(private readonly redisRepository: RedisRepository) {
    //
  }

  private getGameChatKey(gameId: string, createdAt: Date) {
    return `${GAME_CHAT_NSP}:${gameId}:${createdAt.getTime()}`;
  }

  public async saveChatMessage(data: ChatSaveInputData): Promise<ChatMessageDTO> {
    const messageId = ValueUtils.generateUUID();

    const message: Omit<ChatMessageDTO, "gameId"> = {
      message: data.message,
      uuid: messageId,
      user: data.user,
      timestamp: new Date(),
      ...(data.system ? { system: data.system } : {})
    };

    const key = this.getGameChatKey(data.gameId, data.gameCreatedAt);

    // Direct chat bypasses the game lock. Close the gap between checking the
    // player snapshot and appending the message if a kick wins that race.
    const keys = [key];
    if (!data.system) {
      keys.push(`${SOCKET_SESSION_PREFIX}:${data.socketId}`, `${SOCKET_USER_PREFIX}:${data.user}`);
    }
    const saved = await this.redisRepository.eval(
      `if KEYS[2] then
         if redis.call('HGET', KEYS[2], 'gameId') ~= ARGV[4] or
            redis.call('HGET', KEYS[2], 'id') ~= ARGV[5] or
            redis.call('GET', KEYS[3]) ~= ARGV[6] then return 0 end
       end
       redis.call('ZADD', KEYS[1], ARGV[1], ARGV[2])
       redis.call('EXPIRE', KEYS[1], ARGV[3])
       return 1`,
      keys.length,
      ...keys,
      message.timestamp.getTime(),
      JSON.stringify(message),
      GAME_CHAT_TTL,
      data.gameId,
      data.user,
      data.socketId ?? ""
    );
    if (saved !== 1) {
      throw new ClientError(ClientResponse.NOT_IN_GAME);
    }

    return {
      ...message,
      gameId: data.gameId
    };
  }

  public async getMessages(gameId: string, gameCreatedAt: Date, limit: number) {
    const messages = await this.redisRepository.zrevrange(
      this.getGameChatKey(gameId, gameCreatedAt),
      0,
      limit - 1
    );

    return ChatMapper.serializeChatMessages(messages);
  }
}
