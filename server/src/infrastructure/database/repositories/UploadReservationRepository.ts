import { inject, singleton } from "tsyringe";
import { type EntityManager } from "typeorm";

import { DI_TOKENS } from "shared/di/tokens";
import { ClientError } from "domain/errors/ClientError";
import { ClientResponse } from "domain/enums/ClientResponse";
import { FileSource } from "domain/enums/file/FileSource";
import { HttpStatus } from "domain/enums/HttpStatus";
import { type UploadPlan } from "domain/types/storage/StorageTypes";
import { ByteUtils } from "domain/utils/ByteUtils";
import { Database } from "infrastructure/database/Database";
import { FileRepository } from "infrastructure/database/repositories/FileRepository";
import { StorageRepository } from "infrastructure/database/repositories/StorageRepository";
import { StorageUtils } from "infrastructure/utils/StorageUtils";

const MAX_STANDALONE_UPLOADS = 16;
const MAX_OUTSTANDING_UPLOADS = 2000;

/** Serialize the final quota decision across API replicas. No object storage calls under the lock. */
@singleton()
export class UploadReservationRepository {
  constructor(
    @inject(DI_TOKENS.Database) private readonly db: Database,
    private readonly files: FileRepository,
    private readonly storage: StorageRepository
  ) {}

  public async reserveStandalone(plan: UploadPlan): Promise<void> {
    await this.db.dataSource.transaction(async (manager) => {
      await this.files.ensureFiles(
        [...plan.sizes.keys()].map((filename) => ({
          filename,
          path: StorageUtils.getFilePath(filename),
          created_at: new Date(),
          source: FileSource.S3
        })),
        manager
      );
      // Serialize a renewed staging reference with the final cleanup check.
      await manager.query('SELECT id FROM "file" WHERE filename = ANY($1::text[]) FOR KEY SHARE', [
        [...plan.sizes.keys()]
      ]);
      await this.storage.setDeclaredSizes(plan.sizes, manager);
      await this.reserve(manager, plan, true);
    });
  }

  public async reservePackage(plan: UploadPlan, manager?: EntityManager): Promise<void> {
    // A package using already stored media still changes the owner's total.
    if (manager) {
      await this.storage.setDeclaredSizes(plan.sizes, manager);
      await this.reserve(manager, plan, false);
      return;
    }
    await this.db.dataSource.transaction((tx) => this.reserve(tx, plan, false));
  }

  private async reserve(
    manager: EntityManager,
    plan: UploadPlan,
    standalone: boolean
  ): Promise<void> {
    // A single bucket is shared by all accounts. READ COMMITTED makes the next
    // statement see all grants committed by the previous holder of this lock.
    await manager.query("SELECT pg_advisory_xact_lock(hashtext('openquester:upload-budget'))");
    await manager.query(
      `
      INSERT INTO upload_reservation AS r (user_id,filename,size,expires_at,standalone)
      SELECT $1, name, bytes, $4, $5 FROM unnest($2::text[], $3::bigint[]) AS files(name,bytes)
      ON CONFLICT (user_id,filename) DO UPDATE SET
        size = CASE WHEN r.expires_at <= now() THEN excluded.size ELSE GREATEST(r.size, excluded.size) END,
        expires_at = GREATEST(r.expires_at,excluded.expires_at),
        standalone = excluded.standalone OR (r.standalone AND r.expires_at > now())
    `,
      [plan.userId, [...plan.sizes.keys()], [...plan.sizes.values()], plan.expiresAt, standalone]
    );

    // A package, avatar and active link may all point to the same object.
    const [account] = await manager.query(
      `
      WITH active AS (
        SELECT filename,size,standalone FROM upload_reservation
        WHERE user_id=$1 AND expires_at > now()
      ), owned AS (
        SELECT f.filename,f.size FROM file_usage u
        JOIN "file" f ON f.id=u.file_id LEFT JOIN "package" p ON p.id=u.package_id
        WHERE (u.package_id IS NULL AND u.user_id=$1) OR p.author=$1
        UNION ALL SELECT f.filename,f.size FROM "user" a JOIN "file" f ON a.avatar=f.id WHERE a.id=$1
        UNION ALL SELECT filename,size FROM active
      )
      SELECT (SELECT count(*) FROM active) AS total,
             (SELECT count(*) FROM active WHERE standalone) AS staged,
             COALESCE(sum(bytes),0) AS bytes
      FROM (SELECT max(size) AS bytes FROM owned GROUP BY filename) AS distinct_files
    `,
      [plan.userId]
    );
    if (
      Number(account.total) > MAX_OUTSTANDING_UPLOADS ||
      Number(account.staged) > MAX_STANDALONE_UPLOADS
    ) {
      throw new ClientError(ClientResponse.UPLOADS_PENDING, HttpStatus.TOO_MANY_REQUESTS);
    }
    if (plan.accountLimit !== null && Number(account.bytes) > plan.accountLimit) {
      throw new ClientError(ClientResponse.STORAGE_QUOTA_EXCEEDED, HttpStatus.PAYLOAD_TOO_LARGE, {
        size: ByteUtils.format(Number(account.bytes)),
        limit: ByteUtils.format(plan.accountLimit)
      });
    }
    if (plan.bucketLimit !== null) {
      const [bucket] = await manager.query(`
        SELECT coalesce(sum(bytes),0) AS bytes FROM (
          SELECT max(size) AS bytes FROM (
            SELECT filename,size FROM "file"
            UNION ALL SELECT filename,size FROM upload_reservation
          ) AS objects GROUP BY filename
        ) AS distinct_objects
      `);
      if (Number(bucket.bytes) > plan.bucketLimit) {
        throw new ClientError(ClientResponse.STORAGE_FULL, HttpStatus.INSUFFICIENT_STORAGE);
      }
    }
  }

  /** Expired unclaimed files go through normal reference and running-game checks. */
  public async releaseExpired(): Promise<string[]> {
    const expired: { filename: string }[] = await this.db.dataSource.query(`
      WITH expired AS (
        DELETE FROM upload_reservation WHERE (user_id,filename) IN (
          SELECT user_id,filename FROM upload_reservation WHERE expires_at <= now()
          ORDER BY expires_at LIMIT 1000 FOR UPDATE SKIP LOCKED
        ) RETURNING filename
      )
      SELECT DISTINCT filename FROM expired e WHERE NOT EXISTS (
        SELECT 1 FROM upload_reservation live WHERE live.filename=e.filename AND live.expires_at>now()
      )
    `);
    return expired.map((row) => row.filename);
  }
}
