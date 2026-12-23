import { inject, singleton } from "tsyringe";
import { FindOptionsWhere, In, IsNull, type Repository } from "typeorm";

import { DI_TOKENS } from "shared/di/tokens";
import { ClientResponse } from "domain/enums/ClientResponse";
import { UserStatus } from "domain/enums/user/UserStatus";
import { UserType } from "domain/enums/user/UserType";
import { ClientError } from "domain/errors/ClientError";
import { UsersStats } from "domain/types/admin/AdminTypes";
import { userId } from "domain/types/ids";
import { PaginationOrder } from "domain/types/pagination/PaginationOpts";
import { UserPaginationOpts } from "domain/types/pagination/user/UserPaginationOpts";
import { type ShortUserInfo } from "domain/types/user/ShortUserInfo";
import { SelectOptions } from "domain/types/SelectOptions";
import { FileUsage } from "infrastructure/database/models/FileUsage";
import { Permission } from "infrastructure/database/models/Permission";
import { User } from "infrastructure/database/models/User";
import { QueryBuilder } from "infrastructure/database/QueryBuilder";
import { ILogger } from "shared/logging/ILogger";
import { LogPrefix } from "shared/logging/LogPrefix";
import { UserCacheStore } from "infrastructure/cache/UserCacheStore";
import { FileUsageRepository } from "infrastructure/database/repositories/FileUsageRepository";
import { RedisRepository } from "infrastructure/database/repositories/RedisRepository";

interface UserCreateData {
  username: string;
  name?: string | null;
  email?: string | null;
  discord_id?: string | null;
  birthday?: Date | null;
  avatar?: User["avatar"];
  is_guest?: boolean;
}

/** Redis key for atomic guest username counter */
const GUEST_USERNAME_COUNTER_KEY = "user:guest:counter";

/**
 * Repository for User entity operations.
 */
@singleton()
export class UserRepository {
  /** Flag to track if guest counter has been initialized from DB */
  private guestCounterInitialized = false;

  constructor(
    @inject(DI_TOKENS.TypeORMUserRepository)
    private readonly repository: Repository<User>,
    private readonly fileUsageRepository: FileUsageRepository,
    private readonly cache: UserCacheStore,
    private readonly redisRepository: RedisRepository,
    @inject(DI_TOKENS.Logger) private readonly logger: ILogger
  ) {
    //
  }

  /**
   * Always read committed account state. A query started before a permission
   * or moderation change can refill Redis even after a post-commit invalidation.
   */
  public get(
    id: userId,
    selectOptions: SelectOptions<User>,
    opts?: { searchDeleted: boolean }
  ): Promise<User | null> {
    return this.findOne({ id, is_deleted: opts?.searchDeleted ?? false }, selectOptions);
  }

  /** Only the public identity shown on a game card may come from the user cache. */
  public async getCreatorForGameList(id: userId): Promise<ShortUserInfo | null> {
    const selectOptions: SelectOptions<User> = { select: ["id", "username"], relations: [] };
    const cached = await this.cache.get(id, selectOptions);
    if (cached) {
      return cached;
    }

    const user = await this.get(id, selectOptions);
    if (user) {
      await this.cache.set(user, selectOptions);
    }

    return user;
  }

  /** Read just the current mute deadline for moderation checks. */
  public async getMutedUntil(id: userId): Promise<Date | null> {
    const row = await this.repository
      .createQueryBuilder("user")
      .select("user.muted_until", "mutedUntil")
      .where("user.id = :id", { id })
      .andWhere("user.is_deleted = false")
      .getRawOne<{ mutedUntil: Date | null }>();

    if (!row) {
      throw new ClientError(ClientResponse.USER_NOT_FOUND, 404);
    }

    return row.mutedUntil ?? null;
  }

  public async count(where: FindOptionsWhere<User>): Promise<number> {
    return this.repository.count({ where });
  }

  public async getStats(): Promise<UsersStats> {
    const total = await this.count({});
    const deleted = await this.count({ is_deleted: true });
    const banned = await this.count({ is_banned: true });
    const guests = await this.count({ is_guest: true });

    return {
      total,
      deleted,
      active: total - (deleted + banned),
      banned,
      guests
    };
  }

  public async findOne(where: FindOptionsWhere<User>, selectOptions: SelectOptions<User>) {
    this.logger.trace("findOne for user with options: ", {
      where,
      selectOptions,
      prefix: LogPrefix.USER
    });

    const qb = await QueryBuilder.buildFindQuery<User>(this.repository, where, selectOptions);

    return qb.getOne();
  }

  public findActiveByDiscordId(
    discordId: string,
    selectOptions: SelectOptions<User>
  ): Promise<User | null> {
    return this.findOne({ discord_id: discordId, is_deleted: false }, selectOptions);
  }

  public findActiveByIdentity(
    input: { username: string; email: string; discordId: string },
    selectOptions: SelectOptions<User>
  ): Promise<User | null> {
    return this.findOne(
      {
        username: input.username,
        email: input.email,
        discord_id: input.discordId,
        is_deleted: false
      },
      selectOptions
    );
  }

  public async existsByUsername(username: string): Promise<boolean> {
    const existing = await this.repository.findOne({
      select: ["id"],
      where: { username }
    });

    return !!existing;
  }

  public async findByIds(ids: number[], selectOptions: SelectOptions<User>): Promise<User[]> {
    const qb = this.repository
      .createQueryBuilder("user")
      .where({ id: In(ids) })
      .select(selectOptions.select.map((field) => `user.${String(field)}`));

    return (
      await QueryBuilder.buildRelationsSelect(
        qb,
        selectOptions.relations,
        selectOptions.relationSelects
      )
    ).getMany();
  }

  public async list(paginationOpts: UserPaginationOpts, selectOptions: SelectOptions<User>) {
    const alias = this.repository.metadata.name.toLowerCase();

    const {
      order = PaginationOrder.ASC,
      sortBy = "created_at",
      limit,
      offset,
      search,
      status,
      userType
    } = paginationOpts;

    const qbBase = this.repository.createQueryBuilder(alias);

    if (search) {
      qbBase.andWhere(
        `(LOWER(${alias}.username) LIKE :search OR LOWER(${alias}.email) LIKE :search)`,
        { search: `%${search.toLowerCase()}%` }
      );
    }

    if (status === UserStatus.BANNED) {
      qbBase.andWhere(`${alias}.is_banned = :banned`, { banned: true });
    } else if (status === UserStatus.ACTIVE) {
      qbBase.andWhere(`${alias}.is_banned = :banned`, { banned: false });
      qbBase.andWhere(`${alias}.is_deleted = :deleted`, { deleted: false });
    } else if (status === UserStatus.DELETED) {
      qbBase.andWhere(`${alias}.is_deleted = :deleted`, { deleted: true });
    }

    if (userType === UserType.GUEST) {
      qbBase.andWhere(`${alias}.is_guest = :isGuest`, { isGuest: true });
    } else if (userType === UserType.REGISTERED) {
      qbBase.andWhere(`${alias}.is_guest = :isGuest`, { isGuest: false });
    }
    // UserType.ALL doesn't need any additional filtering

    const [idRows, total] = await qbBase
      .select([`${alias}.id`, `${alias}.${String(sortBy)}`])
      .orderBy(`${alias}.${String(sortBy)}`, order.toUpperCase() as "ASC" | "DESC")
      .skip(offset)
      .take(limit)
      .getManyAndCount();

    const ids = idRows.map((u) => u.id);

    if (ids.length === 0) {
      return {
        data: [],
        pageInfo: {
          total,
          limit,
          offset,
          hasNext: false,
          hasPrev: offset > 0
        }
      };
    }

    let qb = this.repository
      .createQueryBuilder(alias)
      .select(selectOptions.select.map((field) => `${alias}.${field}`))
      .whereInIds(ids);

    qb = await QueryBuilder.buildRelationsSelect(
      qb,
      selectOptions.relations,
      selectOptions.relationSelects
    );

    qb.orderBy(`${alias}.${String(sortBy)}`, order.toUpperCase() as "ASC" | "DESC");

    const users = await qb.getMany();

    const usersByIdSet = new Set(ids);
    const orderedUsers = users
      .filter((u) => usersByIdSet.has(u.id))
      .sort((a, b) => {
        if (a.id === b.id) {
          return 0;
        }

        if (order === PaginationOrder.ASC) {
          return a[sortBy]! < b[sortBy]! ? -1 : 1;
        } else {
          return a[sortBy]! > b[sortBy]! ? -1 : 1;
        }
      });

    const pageInfo = {
      total,
      limit,
      offset,
      hasNext: offset + limit < total,
      hasPrev: offset > 0
    };

    return { data: orderedUsers, pageInfo };
  }

  public async listRecent(
    limit: number,
    selectOptions: SelectOptions<User>,
    since?: Date
  ): Promise<User[]> {
    const alias = this.repository.metadata.name.toLowerCase();

    let qb = this.repository
      .createQueryBuilder(alias)
      .select(selectOptions.select.map((f) => `${alias}.${f}`))
      .orderBy(`${alias}.created_at`, "DESC")
      .limit(limit);

    if (since) {
      qb = qb.where(`${alias}.created_at >= :since`, { since });
    }

    qb = await QueryBuilder.buildRelationsSelect(
      qb,
      selectOptions.relations,
      selectOptions.relationSelects
    );

    return qb.getMany();
  }

  public async create(data: UserCreateData) {
    // If this is a guest user, generate unique username
    let username = data.username;
    if (data.is_guest) {
      username = await this.generateGuestUsername();
    }

    const whereOpts: FindOptionsWhere<User>[] = [{ username: username }];

    if (data.email) {
      whereOpts.push({ email: data.email });
    }

    if (data.discord_id) {
      whereOpts.push({ discord_id: data.discord_id });
    }

    const existing = await this.repository.findOne({
      select: ["id"],
      where: whereOpts
    });

    if (existing && existing.id >= 0) {
      throw new ClientError(ClientResponse.USER_ALREADY_EXISTS);
    }

    // Set all data to new user instance
    let user = new User();
    user.import({
      username: username,
      name: data.is_guest ? data.username : null, // Store original name for guests
      email: data.email,
      discord_id: data.discord_id,
      birthday: data.birthday ? new Date(data.birthday) : undefined,
      avatar: data.avatar,
      permissions: [],
      created_at: new Date(),
      updated_at: new Date(),
      is_deleted: false,
      is_banned: false,
      is_guest: data.is_guest ?? false
    });

    // Save new user
    user = await this.repository.save(user);
    if (data.avatar) {
      await this.fileUsageRepository.writeUsage(data.avatar, user);
    }

    return user;
  }

  /**
   * Generates the next available guest username in format guest_001, guest_002, etc.
   * Uses Redis INCR for atomic, race-condition-free counter.
   */
  private async generateGuestUsername(): Promise<string> {
    // Initialize counter from DB if not yet done (lazy init, only on first call)
    await this.initializeGuestCounterIfNeeded();

    // Atomically increment and get next number
    const nextNumber = await this.redisRepository.incr(GUEST_USERNAME_COUNTER_KEY);

    // Pad with leading zeros only if number is less than 1000
    const paddedNumber =
      nextNumber < 1000 ? nextNumber.toString().padStart(3, "0") : nextNumber.toString();

    return `guest_${paddedNumber}`;
  }

  /**
   * Initializes the guest username counter in Redis from DB max value.
   * Uses SETNX for atomic "set if not exists" to handle concurrent server starts.
   * Only runs once per server instance (tracked by guestCounterInitialized flag).
   */
  private async initializeGuestCounterIfNeeded(): Promise<void> {
    // Skip if already initialized this instance
    if (this.guestCounterInitialized) {
      return;
    }

    // Query DB for current max guest number
    const result = await this.repository
      .createQueryBuilder("user")
      .select("user.username")
      .where("user.username LIKE :pattern", { pattern: "guest_%" })
      .orderBy("LENGTH(user.username)", "DESC")
      .addOrderBy("user.username", "DESC")
      .limit(1)
      .getOne();

    let maxNumber = 0;
    if (result) {
      const match = result.username.match(/guest_(\d+)/);
      if (match) {
        maxNumber = parseInt(match[1], 10);
      }
    }

    // Atomically set counter only if it doesn't exist (SETNX)
    // This handles race condition when multiple server instances start simultaneously
    const wasSet = await this.redisRepository.setnx(
      GUEST_USERNAME_COUNTER_KEY,
      maxNumber.toString()
    );

    if (wasSet === 1) {
      this.logger.info(`Guest username counter initialized from DB`, {
        prefix: LogPrefix.USER,
        maxNumber
      });
    }

    this.guestCounterInitialized = true;
  }

  public async delete(user: User) {
    const updateResult = await this.revokeSessions(user.id, "is_deleted");

    this.logger.audit(`User '${user.id} | ${user.email}' is deleted`, {
      prefix: LogPrefix.USER
    });

    return updateResult;
  }

  private async revokeSessions(id: userId, flag: "is_banned" | "is_deleted") {
    await this.cache.delete(id);
    return this.repository.update(id, {
      [flag]: true,
      session_version: () => '"session_version" + 1'
    });
  }

  public async ban(userId: userId) {
    const user = await this.get(userId, {
      select: ["id", "email", "updated_at", "is_banned"],
      relations: []
    });

    if (!user) {
      throw new ClientError(ClientResponse.USER_NOT_FOUND, 404);
    }

    await this.revokeSessions(user.id, "is_banned");

    this.logger.audit(`User '${user.id} | ${user.email}' is banned`, {
      prefix: LogPrefix.USER
    });
  }

  public async unban(userId: userId) {
    const user = await this.get(userId, {
      select: ["id", "email", "updated_at", "is_banned"],
      relations: []
    });

    if (!user) {
      throw new ClientError(ClientResponse.USER_NOT_FOUND, 404);
    }

    if (!user.is_banned) {
      return;
    }

    await this.cache.delete(user.id);
    await this.repository.update(user.id, { is_banned: false });

    this.logger.audit(`User '${user.id} | ${user.email}' is unbanned`, {
      prefix: LogPrefix.USER
    });
  }

  public async mute(userId: userId, mutedUntil: Date) {
    const user = await this.get(userId, {
      select: ["id", "email", "updated_at", "muted_until"],
      relations: []
    });

    if (!user) {
      throw new ClientError(ClientResponse.USER_NOT_FOUND, 404);
    }

    await this.cache.delete(user.id);
    await this.repository.update(user.id, { muted_until: mutedUntil });

    this.logger.audit(
      `User '${user.id} | ${user.email}' is muted until ${mutedUntil.toISOString()}`,
      {
        prefix: LogPrefix.USER
      }
    );
  }

  public async unmute(userId: userId) {
    const user = await this.get(userId, {
      select: ["id", "email", "updated_at", "muted_until"],
      relations: []
    });

    if (!user) {
      throw new ClientError(ClientResponse.USER_NOT_FOUND, 404);
    }

    if (!user.muted_until) {
      return;
    }

    await this.cache.delete(user.id);
    await this.repository.update(user.id, { muted_until: null });

    this.logger.audit(`User '${user.id} | ${user.email}' is unmuted`, {
      prefix: LogPrefix.USER
    });
  }

  /**
   * Updates user entity fields, sets updated_at and clears cache
   *
   * Use this method if existing user modified. If creating - use `.save()`
   */
  public async update(user: User) {
    user.updated_at = new Date();
    await this.cache.delete(user.id);
    const updateResult = await this.repository.update(
      { id: user.id },
      {
        username: user.username,
        name: user.name,
        email: user.email,
        birthday: user.birthday ?? null,
        avatar: user.avatar ?? null,
        updated_at: user.updated_at
      }
    );

    this.logger.audit(`User '${user.id} | ${user.email}' is updated`, {
      prefix: LogPrefix.USER
    });

    return updateResult;
  }

  /** A stale removal request must never detach a replacement or another user's usage. */
  public async clearAvatar(id: userId, fileId: number): Promise<boolean> {
    const detached = await this.repository.manager.transaction(async (manager) => {
      const result = await manager.update(
        User,
        { id, avatar: { id: fileId } },
        {
          avatar: null,
          updated_at: new Date()
        }
      );
      if (!result.affected) {
        return false;
      }
      await manager.delete(FileUsage, {
        file: { id: fileId },
        user: { id },
        package: IsNull()
      });
      return true;
    });
    if (detached) {
      await this.cache.delete(id);
    }
    return detached;
  }

  public async restore(userId: userId) {
    const user = await this.get(
      userId,
      {
        select: ["id", "is_deleted", "email", "updated_at"],
        relations: []
      },
      { searchDeleted: true }
    );

    if (!user) {
      throw new ClientError(ClientResponse.USER_NOT_FOUND, 404);
    }

    if (!user.is_deleted) {
      return;
    }

    await this.cache.delete(user.id);
    await this.repository.update(user.id, { is_deleted: false });

    this.logger.audit(`User '${user.id} | ${user.email}' is restored`, {
      prefix: LogPrefix.USER
    });
  }

  /**
   * Get permission entities by their names
   */
  public async getPermissionsByNames(permissionNames: string[]): Promise<Permission[]> {
    const permissionRepository = this.repository.manager.getRepository(Permission);

    return await permissionRepository
      .createQueryBuilder("permission")
      .where("permission.name IN (:...names)", { names: permissionNames })
      .getMany();
  }

  /**
   * A permissions edit must not write back an older moderation snapshot.
   */
  public async savePermissions(user: User): Promise<void> {
    await this.cache.delete(user.id);
    await this.repository.save({ id: user.id, permissions: user.permissions, updated_at: new Date() });
  }
}
