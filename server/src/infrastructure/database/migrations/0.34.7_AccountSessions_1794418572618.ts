import type { MigrationInterface, QueryRunner } from "typeorm";

export class AccountSessions_0_34_7_1794418572618 implements MigrationInterface {
  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('ALTER TABLE "user" ADD "session_version" integer NOT NULL DEFAULT 0');
    // Legacy cookies have version zero, including those held by already banned accounts.
    await queryRunner.query(
      'UPDATE "user" SET "session_version" = 1 WHERE "is_banned" OR "is_deleted"'
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('ALTER TABLE "user" DROP COLUMN "session_version"');
  }
}
