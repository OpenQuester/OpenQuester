import { inject, singleton } from "tsyringe";

import { DI_TOKENS } from "shared/di/tokens";
import { GAME_NAMESPACE, GAME_TTL_IN_SECONDS } from "domain/constants/game";
import { RoundIndexEntry } from "domain/types/dto/game/RoundIndexEntry";
import { GameStateRoundDTO } from "domain/types/dto/game/state/GameStateRoundDTO";
import { GameStateThemeDTO } from "domain/types/dto/game/state/GameStateThemeDTO";
import { PackageDTO } from "domain/types/dto/package/PackageDTO";
import { PackageRoundDTO } from "domain/types/dto/package/PackageRoundDTO";
import { PackageQuestionDTO } from "domain/types/dto/package/PackageQuestionDTO";
import { PackageThemeDTO } from "domain/types/dto/package/PackageThemeDTO";
import { PackageRoundType } from "domain/types/package/PackageRoundType";
import { type PackageMetaDTO } from "domain/types/dto/package/PackageMetaDTO";
import { ILogger } from "shared/logging/ILogger";
import { LogPrefix } from "shared/logging/LogPrefix";
import { RedisRepository } from "infrastructure/database/repositories/RedisRepository";
import { PackageMediaLogic } from "domain/logic/package/PackageMediaLogic";
import { PackageUploadStatus } from "domain/enums/package/PackageUploadStatus";
import { ClientResponse } from "domain/enums/ClientResponse";
import { HttpStatus } from "domain/enums/HttpStatus";
import { ServerError } from "domain/errors/ServerError";
import { ClientError } from "domain/errors/ClientError";
import { StorageUtils } from "infrastructure/utils/StorageUtils";
import { snapshotMediaDigest } from "domain/utils/mediaDigest";

interface PackageThemeStoreDTO {
  id: number;
  name: string;
  order: number;
  description?: string | null;
  questionIds: number[];
}

/** Round data stored under "round:{order}" field */
interface PackageRoundStoreDTO {
  id: number;
  name: string;
  order: number;
  description?: string | null;
  type: string;
  themes: PackageThemeStoreDTO[];
}

/** Theme metadata stored under "q:{id}:theme" field */
interface PackageQuestionThemeDTO {
  id: number;
  name: string;
}

/**
 * Stores and retrieves immutable package data in Redis as a dedicated hash,
 * separate from the mutable game state.
 *
 * Redis key: `game:package:{gameId}` → HASH
 *   - `meta` → JSON: package metadata (title, author, etc.)
 *   - `files` → JSON: media filenames retained until this snapshot is removed
 *   - `round:{order}` → JSON: round metadata with theme structure
 *   - `roundState:{order}` → JSON: precomputed GameStateRoundDTO for gameplay
 *   - `q:{id}` → JSON: full PackageQuestionDTO
 *   - `q:{id}:theme` → JSON: { id, name } theme metadata for the question
 */
@singleton()
export class PackageStore {
  private static readonly PACKAGE_KEY_PREFIX = `${GAME_NAMESPACE}:package`;
  private static readonly FILES_FIELD = "files";

  constructor(
    private readonly redisRepository: RedisRepository,
    @inject(DI_TOKENS.Logger) private readonly logger: ILogger
  ) {
    //
  }

  /** Media files of every game still running, which storage cleanup must not delete. */
  public async getFilenamesInRunningGames(): Promise<Set<string>> {
    const keys = await this.redisRepository.scan(`${PackageStore.PACKAGE_KEY_PREFIX}:*`);
    const filenames = new Set<string>();

    for (const key of keys) {
      const files = await this.redisRepository.hget(key, PackageStore.FILES_FIELD);
      // Games created before the file index was introduced still carry the
      // immutable question data. Read it without extending the snapshot TTL.
      const referenced = files
        ? (JSON.parse(files) as string[])
        : await this.getLegacyFilenames(key);
      for (const filename of referenced) {
        const digest = snapshotMediaDigest(filename);
        if (digest) {
          filenames.add(digest);
        }
      }
    }

    return filenames;
  }

  private async getLegacyFilenames(key: string): Promise<string[]> {
    const fields = await this.redisRepository.hgetall(key);
    const meta = fields.meta ? (JSON.parse(fields.meta) as Pick<PackageDTO, "logo">) : null;
    const questions = Object.entries(fields)
      .filter(([field]) => /^q:\d+$/.test(field))
      .map(([, value]) => JSON.parse(value) as PackageQuestionDTO);

    const media = PackageMediaLogic.media({
      logo: meta?.logo,
      rounds: [{ themes: [{ questions }] }]
    });
    const filenames: string[] = [];
    for (const file of media) {
      if (file?.md5) {
        filenames.push(file.md5);
      }
    }
    return filenames;
  }

  /** Get the Redis key for a game's package hash. */
  public getPackageKey(gameId: string): string {
    return `${PackageStore.PACKAGE_KEY_PREFIX}:${gameId}`;
  }

  /**
   * Explode a PackageDTO into per-question hash fields and store in Redis.
   * Written once at game creation; never updated during gameplay.
   */
  public async storePackage(
    gameId: string,
    pack: PackageDTO,
    ttl: number = GAME_TTL_IN_SECONDS
  ): Promise<void> {
    const filenames = new Set<string>();
    for (const file of PackageMediaLogic.media(pack)) {
      if (file?.md5) {
        filenames.add(StorageUtils.storedFileHash(file.md5));
      }
    }
    // Check the exact snapshot: content can be replaced after the earlier
    // ID-based readiness check, before creation or package switching loads it.
    if (pack.uploadStatus === PackageUploadStatus.UPLOADING) {
      throw new ClientError(ClientResponse.PACKAGE_UPLOAD_UNFINISHED, HttpStatus.CONFLICT, {
        missing: filenames.size,
        total: filenames.size
      });
    }
    const key = this.getPackageKey(gameId);
    const fields: Record<string, string> = {};

    // Store package metadata
    const meta: PackageMetaDTO = {
      id: pack.id,
      title: pack.title,
      description: pack.description,
      author: { id: pack.author.id, username: pack.author.username },
      ageRestriction: pack.ageRestriction,
      language: pack.language,
      logo: pack.logo,
      tags: pack.tags.map((t) => ({ tag: t.tag })),
      createdAt:
        pack.createdAt instanceof Date ? pack.createdAt.toISOString() : String(pack.createdAt)
    };
    fields["meta"] = JSON.stringify(meta);

    // Every media file the game may show: storage cleanup must keep them while
    // the game runs, even if the package is edited and stops using them
    fields[PackageStore.FILES_FIELD] = JSON.stringify([...filenames]);

    // Store each round and its questions
    for (const round of pack.rounds) {
      const roundStore: PackageRoundStoreDTO = {
        id: round.id!,
        name: round.name,
        order: round.order,
        description: round.description,
        type: round.type,
        themes: round.themes.map((theme) => ({
          id: theme.id!,
          name: theme.name,
          order: theme.order,
          description: theme.description,
          questionIds: theme.questions.map((q) => q.id!)
        }))
      };
      fields[`round:${round.order}`] = JSON.stringify(roundStore);
      fields[`roundState:${round.order}`] = JSON.stringify(
        this.buildRoundStateFromPackageRound(round)
      );

      // Store individual questions and their theme metadata
      for (const theme of round.themes) {
        const themeRef: PackageQuestionThemeDTO = {
          id: theme.id!,
          name: theme.name
        };
        const themeRefJson = JSON.stringify(themeRef);

        for (const question of theme.questions) {
          fields[`q:${question.id}`] = JSON.stringify(question);
          fields[`q:${question.id}:theme`] = themeRefJson;
        }
      }
    }

    // Replace the entire snapshot atomically. HSET alone leaves old round and question fields.
    const results = await this.redisRepository
      .multi()
      .del(key)
      .hset(key, fields)
      .expire(key, ttl)
      .exec();
    if (!results || results.some(([error]) => error)) {
      throw new ServerError("Failed to replace game package snapshot");
    }

    this.logger.debug("Package stored in Redis", {
      prefix: LogPrefix.GAME,
      gameId,
      fieldsCount: Object.keys(fields).length
    });
  }

  /**
   * Build a RoundIndexEntry[] from a PackageDTO.
   * Used at game creation to store a lightweight round index on the Game entity.
   */
  public static buildRoundIndex(pack: PackageDTO): RoundIndexEntry[] {
    return pack.rounds.map((round) => ({
      order: round.order,
      type: round.type
    }));
  }

  /**
   * Retrieve a single question by ID.
   */
  public async getQuestions(gameId: string, questionIds: number[]): Promise<PackageQuestionDTO[]> {
    const values = await this.redisRepository.hmget(
      this.getPackageKey(gameId),
      questionIds.map((id) => `q:${id}`)
    );
    return values
      .filter((value): value is string => value !== null)
      .map((value) => JSON.parse(value) as PackageQuestionDTO);
  }

  public async getQuestion(gameId: string, questionId: number): Promise<PackageQuestionDTO | null> {
    const key = this.getPackageKey(gameId);
    const results = await this.redisRepository.hmget(key, [`q:${questionId}`]);

    const [raw] = results;

    if (!raw) {
      return null;
    }

    return JSON.parse(raw) as PackageQuestionDTO;
  }

  /**
   * Retrieve a question together with its theme metadata in a single round trip.
   */
  public async getQuestionWithTheme(
    gameId: string,
    questionId: number
  ): Promise<{
    question: PackageQuestionDTO;
    theme: PackageThemeDTO;
  } | null> {
    const key = this.getPackageKey(gameId);
    const results = await this.redisRepository.hmget(key, [
      `q:${questionId}`,
      `q:${questionId}:theme`
    ]);

    const [questionRaw, themeRaw] = results;
    if (!questionRaw || !themeRaw) {
      return null;
    }

    const question = JSON.parse(questionRaw) as PackageQuestionDTO;
    const themeRef = JSON.parse(themeRaw) as PackageQuestionThemeDTO;

    if (question?.id !== questionId || themeRef?.id == null) {
      return null;
    }

    // Return a PackageThemeDTO-compatible object (callers only use id and name)
    const theme: PackageThemeDTO = {
      id: themeRef.id,
      name: themeRef.name,
      order: 0,
      questions: []
    };

    return { question, theme };
  }

  /**
   * Retrieve round metadata (including theme structure) for building GameStateRoundDTO.
   */
  public async getRound(gameId: string, roundOrder: number): Promise<GameStateRoundDTO | null> {
    const key = this.getPackageKey(gameId);
    const [roundStateRaw, roundRaw] = await this.redisRepository.hmget(key, [
      `roundState:${roundOrder}`,
      `round:${roundOrder}`
    ]);

    if (roundStateRaw) {
      return JSON.parse(roundStateRaw) as GameStateRoundDTO;
    }

    if (!roundRaw) {
      return null;
    }

    return this.buildRoundFromStoredData(key, roundRaw);
  }

  private async buildRoundFromStoredData(
    key: string,
    raw: string
  ): Promise<GameStateRoundDTO | null> {
    const roundData = JSON.parse(raw) as PackageRoundStoreDTO;

    const questionIds = roundData.themes.flatMap((theme) => theme.questionIds);
    const questionFields = questionIds.map((id) => `q:${id}`);
    const questionResults = await this.redisRepository.hmget(key, questionFields);

    const questionMap = new Map<number, PackageQuestionDTO>();

    for (let i = 0; i < questionIds.length; i++) {
      const questionRaw = questionResults[i];
      if (questionRaw) {
        questionMap.set(questionIds[i], JSON.parse(questionRaw) as PackageQuestionDTO);
      }
    }

    return this.buildRoundStateFromStoredRound(roundData, questionMap);
  }

  private buildRoundStateFromPackageRound(round: PackageRoundDTO): GameStateRoundDTO {
    return {
      id: round.id!,
      name: round.name,
      type: round.type,
      description: round.description ?? null,
      order: round.order,
      themes: round.themes.map((theme) => ({
        id: theme.id!,
        name: theme.name,
        description: theme.description ?? null,
        order: theme.order,
        questions: theme.questions.map((question) => ({
          id: question.id!,
          order: question.order,
          price: question.isHidden ? null : question.price,
          questionComment: null,
          isPlayed: false
        }))
      }))
    };
  }

  private buildRoundStateFromStoredRound(
    roundData: PackageRoundStoreDTO,
    questionMap: Map<number, PackageQuestionDTO>
  ): GameStateRoundDTO {
    const themes: GameStateThemeDTO[] = roundData.themes.map((theme) => ({
      id: theme.id,
      name: theme.name,
      description: theme.description ?? null,
      order: theme.order,
      questions: theme.questionIds
        .map((questionId) => {
          const question = questionMap.get(questionId);
          if (!question) {
            return null;
          }

          return {
            id: question.id!,
            order: question.order,
            price: question.isHidden ? null : question.price,
            questionComment: null,
            isPlayed: false
          };
        })
        .filter((question): question is NonNullable<typeof question> => question !== null)
    }));

    return {
      id: roundData.id,
      name: roundData.name,
      type: roundData.type as PackageRoundType,
      description: roundData.description ?? null,
      order: roundData.order,
      themes
    };
  }

  /**
   * Retrieve package metadata for game listings.
   */
  public async getMeta(gameId: string): Promise<PackageMetaDTO | null> {
    const key = this.getPackageKey(gameId);
    const raw = await this.redisRepository.hget(key, "meta");

    if (!raw) {
      return null;
    }

    return JSON.parse(raw) as PackageMetaDTO;
  }

  /**
   * Delete a game's package hash from Redis.
   */
  public async deletePackage(gameId: string): Promise<void> {
    const key = this.getPackageKey(gameId);
    await this.redisRepository.del(key);
  }
}
