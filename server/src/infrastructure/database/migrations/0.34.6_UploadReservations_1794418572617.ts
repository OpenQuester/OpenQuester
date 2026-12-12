import { type MigrationInterface, type QueryRunner } from "typeorm";

export class UploadReservations_0_34_6_1794418572617 implements MigrationInterface {
  public async up(runner: QueryRunner): Promise<void> {
    await runner.query('ALTER TABLE "file_usage" ADD COLUMN "upload_size" bigint');
    // Old clients stored pending lengths on the file, before per-package declarations.
    await runner.query(`UPDATE "file_usage" u SET "upload_size" = f.size FROM "file" f
      WHERE u.file_id = f.id AND u.package_id IS NOT NULL
        AND f.size_verified_at IS NULL AND f.size > 0`);
    await runner.query(`CREATE TABLE "upload_reservation" (
      "user_id" integer NOT NULL REFERENCES "user" ("id") ON DELETE CASCADE,
      "filename" varchar(32) NOT NULL,
      "size" bigint NOT NULL CHECK ("size" > 0),
      "standalone" boolean NOT NULL,
      "expires_at" timestamptz NOT NULL,
      PRIMARY KEY ("user_id", "filename")
    )`);
    await runner.query(
      'CREATE INDEX "IDX_upload_reservation_expiry" ON "upload_reservation" ("expires_at")'
    );
  }

  public async down(runner: QueryRunner): Promise<void> {
    await runner.query('DROP TABLE "upload_reservation"');
    await runner.query('ALTER TABLE "file_usage" DROP COLUMN "upload_size"');
  }
}
