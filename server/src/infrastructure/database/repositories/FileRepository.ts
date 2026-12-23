import { inject, singleton } from "tsyringe";
import { type EntityManager, In, type Repository } from "typeorm";

import { DI_TOKENS } from "shared/di/tokens";
import { FileSource } from "domain/enums/file/FileSource";
import { type FileDTO } from "domain/types/dto/file/FileDTO";
import { mediaDigest } from "domain/utils/mediaDigest";
import { File } from "infrastructure/database/models/File";

/**
 * Repository for File entity operations.
 */
@singleton()
export class FileRepository {
  constructor(
    @inject(DI_TOKENS.TypeORMFileRepository)
    private readonly repository: Repository<File>
  ) {
    //
  }

  public async writeFile(path: string, name: string, source: FileSource): Promise<File> {
    const filename = mediaDigest(name);
    const files = await this.ensureFiles([{ filename, path, source, created_at: new Date() }]);
    return files.get(filename)!;
  }

  /** One database row per object. A concurrent uploader may already own the insert. */
  public async ensureFiles(
    files: FileDTO[],
    manager: EntityManager = this.repository.manager
  ): Promise<Map<string, File>> {
    if (files.length === 0) {
      return new Map();
    }
    const repository = manager.getRepository(File);
    await repository.createQueryBuilder().insert().values(files).orIgnore().execute();
    const stored = await repository.findBy({ filename: In(files.map((file) => file.filename)) });
    const byName = new Map(stored.map((file) => [file.filename, file]));
    if (byName.size !== files.length) {
      throw new Error("Media identity changed during storage allocation");
    }
    return byName;
  }

  public async getFileByFilename(filename: string): Promise<File | null> {
    return this.repository.findOneBy({ filename: mediaDigest(filename) });
  }

  /**
   * Remove file record from DB if it exists
   */
  public async removeFile(filename: string) {
    const file = await this.getFileByFilename(filename);
    if (file?.id && file.id > 0) {
      return this.repository.delete({ id: file.id });
    }
  }
  /**
   * Check which filenames exist in the database
   * Returns only the filenames that were found in DB
   * Optimized for batch checking during cleanup operations
   */
  public async getExistingFilenames(filenames: string[]): Promise<string[]> {
    if (filenames.length === 0) {
      return [];
    }

    const result = await this.repository
      .createQueryBuilder("file")
      .select("file.filename")
      .where("file.filename IN (:...filenames)", { filenames })
      .getMany();

    return result.map((file) => file.filename);
  }
}
