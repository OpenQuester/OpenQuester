import { inject, singleton } from "tsyringe";
import { In, type Repository } from "typeorm";

import { DI_TOKENS } from "shared/di/tokens";
import { type File } from "infrastructure/database/models/File";
import { UploadReservation } from "infrastructure/database/models/UploadReservation";
import { FileUsage } from "infrastructure/database/models/FileUsage";
import { type Package } from "infrastructure/database/models/package/Package";
import { User } from "infrastructure/database/models/User";

/**
 * Repository for FileUsage entity operations.
 */
@singleton()
export class FileUsageRepository {
  constructor(
    @inject(DI_TOKENS.TypeORMFileUsageRepository)
    private readonly repository: Repository<FileUsage>
  ) {
    //
  }

  /** The avatar FK is authoritative even for old users without usage records. */
  public async getRemovalContext(file: File, actorId: User["id"]) {
    // Always prefer the caller. A second row makes a moderator's target ambiguous.
    const owners = await this.repository.manager
      .getRepository(User)
      .createQueryBuilder("owner")
      .select("owner.id")
      .where("owner.avatar = :fileId", { fileId: file.id })
      .orderBy("CASE WHEN owner.id = :actorId THEN 0 ELSE 1 END")
      .setParameter("actorId", actorId)
      .limit(2)
      .getMany();

    const packages: string[] = [];
    if (!owners.length) {
      const uses = await this.repository
        .createQueryBuilder("usage")
        .innerJoin("usage.package", "pack")
        .select("pack.title", "title")
        .where("usage.file = :fileId", { fileId: file.id })
        .limit(5)
        .getRawMany<{ title: string }>();
      for (const use of uses) {
        packages.push(use.title);
      }
    }
    return { fileId: file.id, owners: owners.map((owner) => owner.id), packages };
  }

  /**
   * Get usage records for multiple files by their filenames - optimized with IN clause
   */
  public async getBulkUsageByFilenames(filenames: string[]): Promise<FileUsage[]> {
    if (filenames.length === 0) {
      return [];
    }

    return this.repository.find({
      where: {
        file: {
          filename: In(filenames)
        }
      },
      relations: ["file", "user", "user.avatar", "package", "package.author"]
    });
  }

  public async writeUsage(file: File, user?: User, pack?: Package) {
    const usage = new FileUsage();
    usage.import({
      file,
      user,
      package: pack
    });

    const saved = await this.repository.save(usage);
    if (user && !pack) {
      // The avatar reference now protects this object. Release its staging slot.
      await this.repository.manager.update(
        UploadReservation,
        { user_id: user.id, filename: file.filename, standalone: true },
        { standalone: false }
      );
    }
    return saved;
  }

  public async writeBulkUsage(filesData: { files: File[]; user?: User; pack?: Package }) {
    const fileUsages = filesData.files.map((f) => {
      const usage = new FileUsage();
      usage.import({
        file: f,
        package: filesData.pack,
        user: filesData.user
      });
      return usage;
    });

    return this.repository.insert(fileUsages);
  }

  public async deleteUsage(file: File, user?: User, pack?: Package) {
    const opts: { [key: string]: any } = { file: { id: file.id } };

    if (user?.id) {
      opts.user = { id: user.id };
    }

    if (pack?.id) {
      opts.package = { id: pack.id };
    }

    return this.repository.delete(opts);
  }
}
