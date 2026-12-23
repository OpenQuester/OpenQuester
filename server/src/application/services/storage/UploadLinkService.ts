import { inject, singleton } from "tsyringe";
import { DI_TOKENS } from "shared/di/tokens";
import { type S3Context } from "domain/types/file/S3Context";
import { type UploadPlan } from "domain/types/storage/StorageTypes";
import { type ObjectStorage } from "shared/storage/ObjectStorage";
import { StorageUtils } from "infrastructure/utils/StorageUtils";
import { ClientError } from "domain/errors/ClientError";
import { ClientResponse } from "domain/enums/ClientResponse";
import { HttpStatus } from "domain/enums/HttpStatus";

@singleton()
export class UploadLinkService {
  constructor(
    @inject(DI_TOKENS.S3Context) private readonly context: S3Context,
    @inject(DI_TOKENS.ObjectStorage) private readonly storage: ObjectStorage
  ) {}

  /** Only sign exact lengths admitted by a committed reservation. */
  public async sign(plan: UploadPlan): Promise<Record<string, string>> {
    const links: Record<string, string> = {};
    for (const [filename, contentLength] of plan.sizes) {
      const expiresInSeconds = Math.floor((plan.expiresAt.getTime() - Date.now()) / 1000);
      if (expiresInSeconds < 1 || !Number.isSafeInteger(contentLength) || contentLength <= 0) {
        throw new ClientError(ClientResponse.INVALID_INPUT, HttpStatus.BAD_REQUEST);
      }
      links[filename] = await this.storage.generatePresignedUrl({
        operation: "PUT",
        bucket: this.context.bucket,
        key: StorageUtils.parseFilePath(filename),
        expiresInSeconds,
        contentMd5Hex: filename,
        contentLength
      });
    }
    return links;
  }
}
