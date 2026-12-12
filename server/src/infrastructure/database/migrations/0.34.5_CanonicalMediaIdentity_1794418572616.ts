import { type MigrationInterface, type QueryRunner } from "typeorm";

/** File identity follows the object key. Keep the most recently verified measurement. */
export class CanonicalMediaIdentity_0_34_5_1794418572616 implements MigrationInterface {
  public async up(runner: QueryRunner): Promise<void> {
    // Pause writes to every referencing table until all FKs point at their keeper.
    await runner.query(`LOCK TABLE "file", "user", "package", "package_question_file",
      "package_answer_file", "package_question_choice_answer", "file_usage"
      IN SHARE ROW EXCLUSIVE MODE`);

    // Production migrations did not require unique avatars, but synchronized schemas did.
    const users = await runner.getTable("user");
    for (const unique of users?.uniques ?? []) {
      if (unique.columnNames.length === 1 && unique.columnNames[0] === "avatar") {
        await runner.dropUniqueConstraint("user", unique);
      }
    }
    await runner.query(`
      CREATE TEMP TABLE media_identity ON COMMIT DROP AS
      SELECT id, digest,
             FIRST_VALUE(id) OVER (
               PARTITION BY digest
               ORDER BY size_verified_at DESC NULLS LAST, size DESC NULLS LAST, id
             ) AS keeper,
             MAX(created_at) OVER (PARTITION BY digest) AS newest
      FROM (
        SELECT id, created_at, size, size_verified_at, LOWER(LEFT(filename, 32)) AS digest
        FROM "file"
        WHERE filename ~ '^[0-9A-Fa-f]{32}([.][^.]*)?$'
      ) AS names
    `);
    for (const [table, column] of [
      ["user", "avatar"],
      ["package", "logo_file"],
      ["package_question_file", "file"],
      ["package_answer_file", "file"],
      ["package_question_choice_answer", "file"],
      ["file_usage", "file_id"]
    ]) {
      await runner.query(`
        UPDATE "${table}" AS ref SET "${column}" = m.keeper
        FROM media_identity AS m
        WHERE ref."${column}" = m.id AND m.id <> m.keeper
      `);
    }
    await runner.query(`
      DELETE FROM "file" f USING media_identity m WHERE f.id = m.id AND m.id <> m.keeper
    `);
    await runner.query(`
      UPDATE "file" AS f SET filename = m.digest, created_at = m.newest,
        path = LEFT(m.digest, 1) || '/' || LEFT(m.digest, 2) || '/'
      FROM media_identity m WHERE f.id = m.keeper AND m.id = m.keeper
    `);
    // Leave malformed historical keys untouched and reject noncanonical new names.
    await runner.query(`ALTER TABLE "file" ADD CONSTRAINT "CHK_file_digest"
      CHECK (filename ~ '^[0-9a-f]{32}$') NOT VALID`);
    await runner.query(`CREATE UNIQUE INDEX "IDX_file_digest" ON "file" (filename)
      WHERE filename ~ '^[0-9a-f]{32}$'`);
  }

  public async down(runner: QueryRunner): Promise<void> {
    // Aliases and their IDs cannot be reconstructed from a canonical digest.
    await runner.query('DROP INDEX "IDX_file_digest"');
    await runner.query('ALTER TABLE "file" DROP CONSTRAINT "CHK_file_digest"');
  }
}
