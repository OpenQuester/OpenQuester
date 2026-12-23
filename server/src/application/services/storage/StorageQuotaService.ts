import { inject, singleton } from "tsyringe";

import { DI_TOKENS } from "shared/di/tokens";
import { UPLOAD_PACKAGE_LINKS_EXPIRES_IN } from "domain/constants/storage";
import { staffRoleOf, StaffRole } from "domain/constants/staffRoles";
import { ClientError } from "domain/errors/ClientError";
import { ClientResponse } from "domain/enums/ClientResponse";
import { HttpStatus } from "domain/enums/HttpStatus";
import { PackageFileType } from "domain/enums/package/PackageFileType";
import { type PackageFileDTO } from "domain/types/dto/package/PackageFileDTO";
import { type PackageDTO } from "domain/types/dto/package/PackageDTO";
import { type S3Context } from "domain/types/file/S3Context";
import {
  type AdminStorageDTO,
  type ClientFileSizes,
  type EffectiveStorageLimits,
  type MyStorageDTO,
  StorageGroup,
  type StorageGroupLimits,
  type StorageLimits,
  type UploadPlan,
  type StorageQuotaUser
} from "domain/types/storage/StorageTypes";
import { StorageLimit } from "infrastructure/database/models/StorageLimit";
import { StorageRepository } from "infrastructure/database/repositories/StorageRepository";
import { StorageUtils } from "infrastructure/utils/StorageUtils";
import { mediaDigest } from "domain/utils/mediaDigest";
import { Environment } from "shared/config/Environment";
import { type ILogger } from "shared/logging/ILogger";
import { LogPrefix } from "shared/logging/LogPrefix";
import { type ObjectStorage } from "shared/storage/ObjectStorage";
import { PackageMediaLogic } from "domain/logic/package/PackageMediaLogic";
import { ByteUtils } from "domain/utils/ByteUtils";

/** Uploads stop when the bucket reaches this share of S3_BUCKET_QUOTA_BYTES. */
const BUCKET_HARD_SHARE = 0.95;
/** Unverified sizes checked against storage on each upload, at most. */
const VERIFY_ON_UPLOAD = 50;
const MAX_PACKAGE_MEDIA_FILES = 1000;

const NO_LIMITS: StorageLimits = {
  userQuotaBytes: null,
  packageBytes: null,
  imageBytes: null,
  audioBytes: null,
  videoBytes: null
};

/**
 * Storage limits (docs/specs/storage-limits.md). A user's usage is every
 * distinct file their packages and avatar reference; a file shared with
 * other users counts for each of them, while the bucket stores it once.
 */
@singleton()
export class StorageQuotaService {
  constructor(
    private readonly storageRepository: StorageRepository,
    @inject(DI_TOKENS.S3Context) private readonly s3Context: S3Context,
    @inject(DI_TOKENS.ObjectStorage) private readonly objectStorage: ObjectStorage,
    @inject(DI_TOKENS.Logger) private readonly logger: ILogger
  ) {
    //
  }

  private get env(): Environment {
    return Environment.getInstance(this.logger);
  }

  public groupOf(user: StorageQuotaUser): StorageGroup {
    if (user.is_guest) {
      return StorageGroup.GUEST;
    }

    const role = staffRoleOf((user.permissions ?? []).map((permission) => permission.name));
    if (role === StaffRole.ADMIN) {
      return StorageGroup.ADMIN;
    }

    if (role === StaffRole.MODERATOR) {
      return StorageGroup.MODERATOR;
    }

    return StorageGroup.USER;
  }

  public async getGroupLimits(group: StorageGroup): Promise<StorageLimits> {
    const row = await this.storageRepository.getLimit(group);

    return row ? this.toLimits(row) : NO_LIMITS;
  }

  /** The group's limits with the user's own quota applied. */
  public async getLimitsFor(user: StorageQuotaUser): Promise<EffectiveStorageLimits> {
    if (user.id && (user.permissions === undefined || user.is_guest === undefined)) {
      const facts = await this.storageRepository.getUserFacts(user.id);
      user = { ...user, ...facts };
    }

    const group = this.groupOf(user);
    const limits = { ...(await this.getGroupLimits(group)) };
    const userQuota = user.id ? await this.storageRepository.getUserQuota(user.id) : null;
    if (userQuota !== null) {
      limits.userQuotaBytes = userQuota;
    }

    return { group, limits, overridden: userQuota !== null };
  }

  public async getUsage(userId: number, excludePackageId?: number): Promise<number> {
    const files = await this.storageRepository.getUserFiles(userId, excludePackageId);

    return files.reduce((total, file) => total + (file.size ?? 0), 0);
  }

  public async getMyStorage(user: StorageQuotaUser): Promise<MyStorageDTO> {
    const { group, limits, overridden } = await this.getLimitsFor(user);

    return {
      group,
      usedBytes: user.id ? await this.getUsage(user.id) : 0,
      quotaBytes: limits.userQuotaBytes,
      quotaOverridden: overridden,
      limits
    };
  }

  /**
   * Throws 413 when a package (new, or replacing `replacePackageId`) breaks a file,
   * package or user limit, and 507 when the bucket is full. `declaredFileSizes` holds
   * the sizes the client sent; files already in storage use their known size.
   */
  public async assertPackageFits(
    user: StorageQuotaUser & { id: number },
    content: PackageDTO,
    declaredFileSizes: ClientFileSizes | undefined,
    replacePackageId?: number,
    expiresIn = UPLOAD_PACKAGE_LINKS_EXPIRES_IN
  ): Promise<UploadPlan> {
    const fileKinds = PackageMediaLogic.collectFiles(content);
    if (fileKinds.size > MAX_PACKAGE_MEDIA_FILES) {
      throw new ClientError(ClientResponse.PACKAGE_MEDIA_FILE_LIMIT, HttpStatus.PAYLOAD_TOO_LARGE, {
        actual: fileKinds.size,
        max: MAX_PACKAGE_MEDIA_FILES
      });
    }

    // Use the storage-confirmed sizes in this upload's file/package checks too.
    await this.verifyUserFiles(user.id);

    const filenames = [...fileKinds.keys()];
    const knownSizes = await this.storageRepository.getSizeRecords(filenames);
    const sizes = new Map<string, number>();

    const declared = new Map<string, number>();
    for (const [name, bytes] of Object.entries(declaredFileSizes ?? {})) {
      const digest = mediaDigest(name);
      declared.set(digest, Math.max(declared.get(digest) ?? 0, bytes));
    }
    const requested = new Map<string, number>();
    for (const filename of filenames) {
      const known = knownSizes.get(filename);
      const incoming = declared.get(filename);
      if (known?.verified || incoming === undefined) {
        if (known) {
          sizes.set(filename, known.size);
        }
        continue;
      }
      const size = Math.max(known?.size ?? 0, incoming);
      sizes.set(filename, size);
      if (incoming > 0) {
        requested.set(filename, incoming);
      }
    }

    const budget = await this.assertSizesFit(user, fileKinds, sizes, replacePackageId);
    return this.uploadPlan(user.id, budget, requested, expiresIn);
  }

  /** The transactional reservation checks these limits again with outstanding links included. */
  private uploadPlan(
    userId: number,
    { group, limits }: EffectiveStorageLimits,
    sizes: Map<string, number>,
    expiresIn: number
  ): UploadPlan {
    const bucket = this.env.S3_BUCKET_QUOTA_BYTES;
    return {
      userId,
      sizes,
      accountLimit: limits.userQuotaBytes,
      bucketLimit:
        bucket && group !== StorageGroup.ADMIN ? Math.floor(bucket * BUCKET_HARD_SHARE) : null,
      expiresAt: new Date(Date.now() + expiresIn * 1000)
    };
  }

  public async planImageUpload(
    user: StorageQuotaUser & { id: number },
    filename: string,
    size: number,
    expiresIn: number
  ): Promise<UploadPlan> {
    const budget = await this.getLimitsFor(user);
    this.assertImageLimit(budget.limits, size);
    return this.uploadPlan(user.id, budget, new Map([[filename, size]]), expiresIn);
  }

  private assertImageLimit(limits: StorageLimits, size: number): void {
    if (limits.imageBytes !== null && size > limits.imageBytes) {
      throw new ClientError(ClientResponse.STORAGE_FILE_TOO_LARGE, HttpStatus.PAYLOAD_TOO_LARGE, {
        kind: "image",
        size: ByteUtils.format(size),
        limit: ByteUtils.format(limits.imageBytes)
      });
    }
  }

  public async planResume(
    user: StorageQuotaUser & { id: number },
    media: PackageFileDTO[],
    packageId: number,
    requested: Map<string, number>
  ): Promise<UploadPlan> {
    const kinds = PackageMediaLogic.fileKinds(media);
    const sizes = await this.storageRepository.getSizes([...kinds.keys()]);
    for (const [name, bytes] of requested) {
      if (!kinds.has(name)) {
        throw new ClientError(ClientResponse.INVALID_INPUT, HttpStatus.CONFLICT);
      }
      sizes.set(name, Math.max(sizes.get(name) ?? 0, bytes));
    }
    const budget = await this.assertSizesFit(user, kinds, sizes, packageId);
    return this.uploadPlan(user.id, budget, requested, UPLOAD_PACKAGE_LINKS_EXPIRES_IN);
  }

  /** Final acceptance uses only sizes confirmed by storage, never declarations. */
  public async assertStoredPackageFits(
    user: StorageQuotaUser & { id: number },
    media: PackageFileDTO[],
    packageId: number
  ): Promise<void> {
    const fileKinds = PackageMediaLogic.fileKinds(media);
    const sizes = await this.storageRepository.getSizes([...fileKinds.keys()], true);
    if (sizes.size !== fileKinds.size) {
      throw new ClientError(ClientResponse.PACKAGE_UPLOAD_UNFINISHED, HttpStatus.CONFLICT, {
        missing: fileKinds.size - sizes.size,
        total: fileKinds.size
      });
    }
    await this.assertSizesFit(user, fileKinds, sizes, packageId);
  }

  private async assertSizesFit(
    user: StorageQuotaUser & { id: number },
    fileKinds: Map<string, Set<PackageFileType>>,
    sizes: Map<string, number>,
    replacePackageId?: number
  ): Promise<EffectiveStorageLimits> {
    const budget = await this.getLimitsFor(user);
    const { limits } = budget;

    for (const [filename, kinds] of fileKinds) {
      const size = sizes.get(filename);
      for (const kind of kinds) {
        const limit = limits[`${kind}Bytes`];
        if (size !== undefined && limit !== null && size > limit) {
          throw new ClientError(
            ClientResponse.STORAGE_FILE_TOO_LARGE,
            HttpStatus.PAYLOAD_TOO_LARGE,
            {
              kind,
              size: ByteUtils.format(size),
              limit: ByteUtils.format(limit)
            }
          );
        }
      }
    }

    const packageBytes = [...sizes.values()].reduce((total, size) => total + size, 0);
    if (limits.packageBytes !== null && packageBytes > limits.packageBytes) {
      throw new ClientError(
        ClientResponse.STORAGE_PACKAGE_TOO_LARGE,
        HttpStatus.PAYLOAD_TOO_LARGE,
        {
          size: ByteUtils.format(packageBytes),
          limit: ByteUtils.format(limits.packageBytes)
        }
      );
    }

    if (limits.userQuotaBytes !== null) {
      const otherFiles = await this.storageRepository.getUserFiles(user.id, replacePackageId);
      const totalSizes = new Map(otherFiles.map((file) => [file.filename, file.size ?? 0]));

      for (const [filename, size] of sizes) {
        totalSizes.set(filename, Math.max(size, totalSizes.get(filename) ?? 0));
      }

      const used = [...totalSizes.values()].reduce((total, size) => total + size, 0);
      if (used > limits.userQuotaBytes) {
        throw new ClientError(ClientResponse.STORAGE_QUOTA_EXCEEDED, HttpStatus.PAYLOAD_TOO_LARGE, {
          size: ByteUtils.format(used),
          limit: ByteUtils.format(limits.userQuotaBytes)
        });
      }
    }

    await this.assertBucketHasRoom(budget.group, [...fileKinds.keys()], sizes);
    return budget;
  }

  /**
   * Avatars: the picture is already stored, so its real size is checked. The
   * avatar usage it replaces is left out; the same file still counts if one
   * of the user's packages references it.
   */
  public async assertAvatarFits(
    user: StorageQuotaUser & { id: number },
    filename: string,
    replacedFilename?: string
  ): Promise<void> {
    // A file row is allocated before the PUT. Only storage can confirm that bytes arrived.
    let size: number | null;
    try {
      size = await this.readStoredSize(filename, AbortSignal.timeout(5_000));
    } catch {
      throw new ClientError(
        ClientResponse.AVATAR_CHECK_UNAVAILABLE,
        HttpStatus.SERVICE_UNAVAILABLE
      );
    }
    if (size === null || !Number.isSafeInteger(size) || size <= 0) {
      throw new ClientError(ClientResponse.NO_AVATAR, HttpStatus.BAD_REQUEST);
    }
    const { limits } = await this.getLimitsFor(user);
    this.assertImageLimit(limits, size);
    if (limits.userQuotaBytes !== null) {
      const files = await this.storageRepository.getUserFiles(user.id, undefined, replacedFilename);
      const used =
        files
          .filter((file) => file.filename !== filename)
          .reduce((total, file) => total + (file.size ?? 0), 0) + size;
      if (used > limits.userQuotaBytes) {
        throw new ClientError(ClientResponse.STORAGE_QUOTA_EXCEEDED, HttpStatus.PAYLOAD_TOO_LARGE, {
          size: ByteUtils.format(used),
          limit: ByteUtils.format(limits.userQuotaBytes)
        });
      }
    }
    await this.storageRepository.setVerifiedSize(filename, size);
  }

  private async assertBucketHasRoom(
    group: StorageGroup,
    filenames: string[],
    sizes: Map<string, number>
  ): Promise<void> {
    const quota = this.env.S3_BUCKET_QUOTA_BYTES;
    if (!quota || group === StorageGroup.ADMIN) {
      return;
    }

    const counted = await this.storageRepository.getSizes(filenames);
    let incoming = 0;
    for (const [name, size] of sizes) {
      incoming += Math.max(0, size - (counted.get(name) ?? 0));
    }
    const { usedBytes } = await this.storageRepository.getBucketUsage();
    if (usedBytes + incoming > quota * BUCKET_HARD_SHARE) {
      this.logger.warn("Upload refused: storage bucket is full", {
        prefix: LogPrefix.S3,
        usedBytes,
        incoming,
        quota
      });

      throw new ClientError(ClientResponse.STORAGE_FULL, HttpStatus.INSUFFICIENT_STORAGE);
    }
  }

  /** Null means storage confirmed the object is absent. A failed check rejects. */
  public async readStoredSize(filename: string, signal?: AbortSignal): Promise<number | null> {
    const head = await this.objectStorage.headObject(
      this.s3Context.bucket,
      StorageUtils.parseFilePath(filename),
      signal
    );
    return head?.size ?? null;
  }

  private async verifyFile(filename: string): Promise<number | null> {
    const size = await this.readStoredSize(filename);
    if (size !== null) {
      await this.storageRepository.setVerifiedSize(filename, size);
    }

    return size;
  }

  /** Confirms a few of the user's declared sizes, so a false declaration is caught on the next upload. */
  private async verifyUserFiles(userId: number): Promise<void> {
    const pending = await this.storageRepository.getUnverifiedFilenames(VERIFY_ON_UPLOAD, userId);

    for (const filename of pending) {
      try {
        await this.verifyFile(filename);
      } catch (error) {
        this.logger.warn("Could not read a stored file's size", {
          prefix: LogPrefix.S3,
          filename,
          error: error instanceof Error ? error.message : String(error)
        });

        return;
      }
    }
  }

  public async getAdminStorage(): Promise<AdminStorageDTO> {
    const [bucket, rows, top] = await Promise.all([
      this.storageRepository.getBucketUsage(),
      this.storageRepository.getLimits(),
      this.storageRepository.getTopUsers(20)
    ]);
    const groups = Object.values(StorageGroup).map((group): StorageGroupLimits => {
      const row = rows.find((limit) => limit.group === group);

      return { group, ...(row ? this.toLimits(row) : NO_LIMITS) };
    });
    const topUsers = await Promise.all(
      top.map(async (user) => {
        const quota = await this.storageRepository.getUserQuota(user.id);
        const group = this.groupOf({
          is_guest: user.isGuest,
          permissions: user.permissions.map((name) => ({ name }))
        });
        const groupQuota = groups.find((limits) => limits.group === group)?.userQuotaBytes ?? null;

        return {
          id: user.id,
          username: user.username,
          usedBytes: user.usedBytes,
          group,
          quotaBytes: quota ?? groupQuota,
          quotaOverridden: quota !== null
        };
      })
    );

    return {
      bucket: { ...bucket, quotaBytes: this.env.S3_BUCKET_QUOTA_BYTES || null },
      groups,
      topUsers
    };
  }

  public async setGroupLimits(
    group: StorageGroup,
    limits: StorageLimits
  ): Promise<StorageGroupLimits> {
    const row = (await this.storageRepository.getLimit(group)) ?? new StorageLimit();
    row.group = group;
    row.user_quota_bytes = limits.userQuotaBytes;
    row.package_bytes = limits.packageBytes;
    row.image_bytes = limits.imageBytes;
    row.audio_bytes = limits.audioBytes;
    row.video_bytes = limits.videoBytes;
    const saved = await this.storageRepository.saveLimit(row);
    this.logger.audit("Storage limits changed", { prefix: LogPrefix.ADMIN, group, limits });

    return { group, ...this.toLimits(saved) };
  }

  public async setUserQuota(userId: number, quotaBytes: number | null): Promise<void> {
    await this.storageRepository.setUserQuota(userId, quotaBytes);
    this.logger.audit("User storage quota changed", {
      prefix: LogPrefix.ADMIN,
      userId,
      quotaBytes
    });
  }
  private toLimits(row: StorageLimit): StorageLimits {
    return {
      userQuotaBytes: row.user_quota_bytes,
      packageBytes: row.package_bytes,
      imageBytes: row.image_bytes,
      audioBytes: row.audio_bytes,
      videoBytes: row.video_bytes
    };
  }
}
