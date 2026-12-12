import { inject, singleton } from "tsyringe";

import { DI_TOKENS } from "shared/di/tokens";
import { PackageStorageService } from "application/services/package/PackageStorageService";
import {
  PackageUploadRefreshGate,
  UPLOAD_CHECK_BUDGET_MS
} from "application/services/package/PackageUploadRefreshGate";
import { StorageQuotaService } from "application/services/storage/StorageQuotaService";
import { PACKAGE_DETAILED_RELATIONS, PACKAGE_SELECT_FIELDS } from "domain/constants/package";
import { UPLOAD_PACKAGE_LINKS_EXPIRES_IN } from "domain/constants/storage";
import { ClientResponse } from "domain/enums/ClientResponse";
import { HttpStatus } from "domain/enums/HttpStatus";
import { PackageUploadStatus } from "domain/enums/package/PackageUploadStatus";
import { ClientError } from "domain/errors/ClientError";
import { PackageUploadCheckDeferredError } from "domain/errors/PackageUploadCheckDeferredError";
import { type PackageUploadStateDTO } from "domain/types/dto/package/PackageUploadStateDTO";
import { type StorageFilename } from "domain/types/file/FileLocation";
import { PackageRepository } from "infrastructure/database/repositories/PackageRepository";
import { StorageRepository } from "infrastructure/database/repositories/StorageRepository";
import type { Package } from "infrastructure/database/models/package/Package";
import { S3FileUrlBuilder } from "infrastructure/storage/S3FileUrlBuilder";
import { StorageUtils } from "infrastructure/utils/StorageUtils";
import { type ILogger } from "shared/logging/ILogger";
import { LogPrefix } from "shared/logging/LogPrefix";

const PARALLEL_CHECKS = 4;
type UploadVersion = Pick<Package, "id" | "upload_status" | "upload_started_at">;

/** Result of asking storage which media files of a package it holds. */
interface UploadCheck {
  status: PackageUploadStatus;
  totalFiles: number;
  pending: StorageFilename[];
  unchecked: string[];
}

function distinctHashes(files: StorageFilename[]): string[] {
  return [...new Set(files.map(({ filename }) => StorageUtils.getFileHash(filename)))];
}

/**
 * Tracks whether every media file of a package reached storage. Clients
 * upload straight to storage with presigned links, so the server learns
 * a file arrived only by asking storage (HEAD); a confirmed file keeps its
 * `size_verified_at`, so later checks can skip it.
 */
@singleton()
export class PackageUploadService {
  constructor(
    private readonly packageRepository: PackageRepository,
    private readonly storageRepository: StorageRepository,
    private readonly storageQuotaService: StorageQuotaService,
    private readonly packageStorageService: PackageStorageService,
    private readonly refreshGate: PackageUploadRefreshGate,
    private readonly fileUrlBuilder: S3FileUrlBuilder,
    @inject(DI_TOKENS.Logger) private readonly logger: ILogger
  ) {
    //
  }

  /** Recent unfinished uploads in ascending package ID order. */
  public async getUploadingSince(since: Date, limit: number, afterId: number): Promise<number[]> {
    return this.packageRepository.getUploadingSince(since, limit, afterId);
  }

  /**
   * After a package is created or replaced: ready when storage already holds
   * every file it uses (nothing new to upload), otherwise uploading.
   */
  public async markSaved(packageId: number): Promise<PackageUploadStatus> {
    return this.finalize(await this.getUploadPackage(packageId));
  }

  /** The background job needs only the status, without issuing upload links. */
  public async refresh(packageId: number): Promise<PackageUploadStatus> {
    const version = await this.getUploadVersion(packageId);
    if (version.upload_status === PackageUploadStatus.READY) {
      return PackageUploadStatus.READY;
    }
    return (await this.checkUpload(version)).status;
  }

  /** Reuse the version read during authorization and verify it again before returning links. */
  public async getState(version: UploadVersion): Promise<PackageUploadStateDTO> {
    const check = await this.checkUpload(version);
    const links = await this.packageStorageService.generateUploadLinks(
      check.pending,
      UPLOAD_PACKAGE_LINKS_EXPIRES_IN
    );
    await this.assertUploadVersion(version.id, version.upload_started_at?.getTime() ?? null);

    return {
      id: version.id,
      status: check.status,
      totalFiles: check.totalFiles,
      uploadedFiles: check.totalFiles - check.pending.length,
      missing: Object.keys(links),
      ...(check.unchecked.length > 0 && { unchecked: check.unchecked }),
      uploadLinks: links
    };
  }

  /** Games only use packages whose upload has been confirmed already. */
  public async assertPlayable(packageId: number): Promise<void> {
    const pack = await this.packageRepository.get(packageId, ["id", "upload_status"], []);
    if (!pack || pack.upload_status !== PackageUploadStatus.UPLOADING) {
      return;
    }

    const files = await this.storageRepository.getPackageFileStates(packageId);
    throw new ClientError(ClientResponse.PACKAGE_UPLOAD_UNFINISHED, HttpStatus.CONFLICT, {
      missing: distinctHashes(files.filter((file) => !file.verified)).length,
      total: distinctHashes(files).length
    });
  }

  private async checkUpload(version: UploadVersion): Promise<UploadCheck> {
    const packageId = version.id;
    if (version.upload_status === PackageUploadStatus.READY) {
      const files = await this.storageRepository.getPackageFilenames(packageId);
      return {
        status: PackageUploadStatus.READY,
        totalFiles: new Set(files.map(StorageUtils.getFileHash)).size,
        pending: [],
        unchecked: []
      };
    }

    // Start the budget before acquiring the lease so a delayed Redis reply cannot extend it.
    const startedAt = version.upload_started_at?.getTime() ?? null;
    const deadline = performance.now() + UPLOAD_CHECK_BUDGET_MS;
    const release = await this.refreshGate.acquire(packageId, startedAt);
    let status = PackageUploadStatus.UPLOADING;
    try {
      const files = await this.storageRepository.getPackageFileStates(packageId);
      await this.assertUploadVersion(packageId, startedAt);
      const { pending, unchecked } = await this.checkFiles(
        packageId,
        files.filter((file) => !file.verified),
        deadline
      );

      if (pending.length === 0) {
        const pack = await this.getUploadPackage(packageId);
        this.assertSameVersion(pack, startedAt);
        status = await this.finalize(pack);
        if (status === PackageUploadStatus.READY) {
          this.logger.info("Package upload is ready", { prefix: LogPrefix.S3, packageId });
        }
      }
      return { status, totalFiles: distinctHashes(files).length, pending, unchecked };
    } catch (error) {
      // A replacement invalidates any quota error measured against the old content.
      if (error instanceof ClientError && !(error instanceof PackageUploadCheckDeferredError)) {
        await this.assertUploadVersion(packageId, startedAt);
      }
      throw error;
    } finally {
      await release(status !== PackageUploadStatus.READY);
    }
  }

  private async checkFiles(
    packageId: number,
    files: StorageFilename[],
    deadline: number
  ): Promise<Pick<UploadCheck, "pending" | "unchecked">> {
    const hashes = distinctHashes(files);
    const sizeByHash = new Map<string, number>();
    const unchecked = new Set(hashes);
    let firstFailure: string | undefined;
    const signal = AbortSignal.timeout(Math.max(0, Math.ceil(deadline - performance.now())));
    for (let i = 0; i < hashes.length; i += PARALLEL_CHECKS) {
      if (signal.aborted || performance.now() >= deadline) {
        break;
      }
      const chunk = hashes.slice(i, i + PARALLEL_CHECKS);

      await Promise.all(
        chunk.map(async (hash) => {
          try {
            const size = await this.storageQuotaService.readStoredSize(hash, signal);
            unchecked.delete(hash);
            if (size !== null) {
              sizeByHash.set(hash, size);
            }
          } catch (error) {
            firstFailure ??= error instanceof Error ? error.message : String(error);
          }
        })
      );
    }

    if (unchecked.size > 0) {
      this.logger.warn("Package media check incomplete", {
        prefix: LogPrefix.S3,
        packageId,
        unchecked: unchecked.size,
        error: firstFailure ?? "Storage check deadline reached"
      });
    }
    // A single storage object can have several original names in the database.
    const sizes = new Map<string, number>();
    for (const { filename } of files) {
      const size = sizeByHash.get(StorageUtils.getFileHash(filename));
      if (size !== undefined) {
        sizes.set(filename, size);
      }
    }
    await this.storageRepository.setVerifiedSizes(sizes);
    return {
      pending: hashes.filter((hash) => !sizeByHash.has(hash)).map((filename) => ({ filename })),
      unchecked: [...unchecked]
    };
  }

  private async getUploadVersion(packageId: number): Promise<UploadVersion> {
    const pack = await this.packageRepository.get(
      packageId,
      ["id", "upload_status", "upload_started_at"],
      []
    );
    if (!pack) {
      throw new ClientError(ClientResponse.PACKAGE_NOT_FOUND, HttpStatus.NOT_FOUND);
    }
    return pack;
  }

  private async assertUploadVersion(packageId: number, startedAt: number | null): Promise<void> {
    this.assertSameVersion(await this.getUploadVersion(packageId), startedAt);
  }

  private assertSameVersion(pack: UploadVersion, startedAt: number | null): void {
    if ((pack.upload_started_at?.getTime() ?? null) !== startedAt) {
      throw new PackageUploadCheckDeferredError("busy");
    }
  }

  private async getUploadPackage(packageId: number): Promise<Package> {
    const pack = await this.packageRepository.get(
      packageId,
      [...PACKAGE_SELECT_FIELDS, "upload_started_at"],
      PACKAGE_DETAILED_RELATIONS
    );
    if (!pack) {
      throw new ClientError(ClientResponse.PACKAGE_NOT_FOUND, HttpStatus.NOT_FOUND);
    }
    return pack;
  }

  private async finalize(pack: Package): Promise<PackageUploadStatus> {
    if (pack.upload_status === PackageUploadStatus.READY) {
      return PackageUploadStatus.READY;
    }
    const files = await this.storageRepository.getPackageFileStates(pack.id);
    if (files.some((file) => !file.verified) || !pack.author) {
      return PackageUploadStatus.UPLOADING;
    }
    await this.storageQuotaService.assertStoredPackageFits(
      pack.author,
      {
        logo: pack.logoDTO(this.fileUrlBuilder),
        rounds: pack.rounds.map((round) => ({
          themes: round.themes.map((theme) => ({
            questions: theme.questions.map((question) =>
              question.toDTO(this.fileUrlBuilder, { fetchIds: false })
            )
          }))
        }))
      },
      pack.id
    );
    // A concurrent replacement must be checked using its own content and limits.
    return (await this.packageRepository.markUploadReady(pack.id, pack.upload_started_at))
      ? PackageUploadStatus.READY
      : PackageUploadStatus.UPLOADING;
  }
}
