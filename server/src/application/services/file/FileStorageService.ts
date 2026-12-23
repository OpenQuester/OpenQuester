import { singleton } from "tsyringe";

import { UploadLinkService } from "application/services/storage/UploadLinkService";
import { UserSessionService } from "application/services/user/UserSessionService";
import { StorageQuotaService } from "application/services/storage/StorageQuotaService";
import { UploadReservationRepository } from "infrastructure/database/repositories/UploadReservationRepository";
import { UPLOAD_FILE_LINK_EXPIRES_IN } from "domain/constants/storage";
import { S3StorageService } from "application/services/storage/S3StorageService";

/**
 * Application service for file storage workflows exposed through REST.
 */
@singleton()
export class FileStorageService {
  constructor(
    private readonly storage: S3StorageService,
    private readonly sessions: UserSessionService,
    private readonly quota: StorageQuotaService,
    private readonly reservations: UploadReservationRepository,
    private readonly links: UploadLinkService
  ) {
    //
  }

  public getUrl(filename: string): string {
    return this.storage.getUrl(filename);
  }

  public async getContent(filename: string) {
    return this.storage.getContent(filename);
  }

  public async upload(filename: string, size: number, sessionUserId: number): Promise<string> {
    const user = await this.sessions.getValidatedSessionUser({ sessionUserId });
    const plan = await this.quota.planImageUpload(
      user,
      filename,
      size,
      UPLOAD_FILE_LINK_EXPIRES_IN
    );
    await this.reservations.reserveStandalone(plan);
    return (await this.links.sign(plan))[filename];
  }

  public async delete(filename: string, sessionUserId: number | undefined): Promise<void> {
    await this.storage.delete(filename, sessionUserId);
  }
}
