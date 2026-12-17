import { singleton } from "tsyringe";

import { type File } from "infrastructure/database/models/File";
import { type Package } from "infrastructure/database/models/package/Package";
import { type User } from "infrastructure/database/models/User";
import { FileUsageRepository } from "infrastructure/database/repositories/FileUsageRepository";

/**
 * Service for tracking file usage across users and packages.
 */
@singleton()
export class FileUsageService {
  constructor(private readonly fileUsageRepository: FileUsageRepository) {
    //
  }

  public async getRemovalContext(file: File, actorId: User["id"]) {
    return this.fileUsageRepository.getRemovalContext(file, actorId);
  }

  /**
   * Get usage records for multiple files by their filenames - optimized bulk operation
   */
  public async getBulkUsageByFilenames(filenames: string[]) {
    return this.fileUsageRepository.getBulkUsageByFilenames(filenames);
  }

  public async writeUsage(file: File, user?: User, pack?: Package) {
    return this.fileUsageRepository.writeUsage(file, user, pack);
  }

  public async deleteUsage(file: File, user?: User, pack?: Package) {
    return this.fileUsageRepository.deleteUsage(file, user, pack);
  }
}
