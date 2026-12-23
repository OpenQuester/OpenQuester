import "reflect-metadata";
import { DataSource } from "typeorm";
import { SnakeNamingStrategy } from "typeorm-naming-strategies";

import { ServerResponse } from "domain/enums/ServerResponse";
import { Environment } from "shared/config/Environment";
import { type LogLevel, type PerformanceLog } from "shared/logging/LoggerTypes";
import { type ILogger } from "shared/logging/ILogger";

// Models
import { File } from "infrastructure/database/models/File";
import { FileUsage } from "infrastructure/database/models/FileUsage";
import { Package } from "infrastructure/database/models/package/Package";
import { PackageAnswerFile } from "infrastructure/database/models/package/PackageAnswerFile";
import { PackageQuestion } from "infrastructure/database/models/package/PackageQuestion";
import { PackageQuestionChoiceAnswer } from "infrastructure/database/models/package/PackageQuestionChoiceAnswer";
import { PackageQuestionFile } from "infrastructure/database/models/package/PackageQuestionFile";
import { PackageRound } from "infrastructure/database/models/package/PackageRound";
import { PackageTag } from "infrastructure/database/models/package/PackageTag";
import { PackageTheme } from "infrastructure/database/models/package/PackageTheme";
import { Permission } from "infrastructure/database/models/Permission";
import { GameStatistics } from "infrastructure/database/models/statistics/GameStatistics";
import { PlayerGameStats } from "infrastructure/database/models/statistics/PlayerGameStats";
import { User } from "infrastructure/database/models/User";
import { LogPrefix } from "shared/logging/LogPrefix";
import { PinoLogger } from "infrastructure/logger/PinoLogger";
import { type LogMeta } from "shared/logging/LogMeta";
import { type LogType } from "shared/logging/LogType";
import { TypeOrmLoggerAdapter } from "infrastructure/database/TypeOrmLoggerAdapter";

// Migrations imports
import { UpdateUserModelFields_0_1_11_1723107959823 as updateUserModelFields } from "infrastructure/database/migrations/0.1.11_UpdateUserModelFields";
import { CreateUserAndFileTables_0_1_1_1722683756069 as createUserAndFileTables } from "infrastructure/database/migrations/0.1.1_CreateUserAndFileTables";
import { UpdateUserRequiredFields_0_1_21_1723204474011 as updateUserRequiredFields } from "infrastructure/database/migrations/0.1.21_UpdateUserRequiredFields";
import { CreatePermissionTable_0_1_2_1723128633623 as createPermissionTable } from "infrastructure/database/migrations/0.1.2_CreatePermissionTable";
import { AddOrderColumn_1745439282807 as AddOrderColumn } from "infrastructure/database/migrations/0.11.4_AddOrderColumn";
import { AddTypeToPackageRound_1747924851733 as AddTypeToPackageRound } from "infrastructure/database/migrations/0.14.2_AddTypeToPackageRound";
import { MakePackageQuestionPriceNullable_1747925123456 as MakePackageQuestionPriceNullable } from "infrastructure/database/migrations/0.15.2_MakePackageQuestionPriceNullable";
import { MakeAnswerAndQuestionDisplayTimeNullable_1747925123456 as MakeDisplayTimeNullable } from "infrastructure/database/migrations/0.15.2_Part2MakeDisplayTimeNullable";
import { AddSearchIndexes_0_15_3_1752686138751 as AddSearchIndexes } from "infrastructure/database/migrations/0.15.3_AddSearchIndexes";
import { ExtendGameStatisticsTable_0_17_0_2_1754379301456 as ExtendGameStatistics } from "infrastructure/database/migrations/0.17.0-2_ExtendGameStatisticsTable";
import { AddPlayerGameStatsTable_0_17_0_3_1754379351456 as AddPlayerGameStats } from "infrastructure/database/migrations/0.17.0-3_AddPlayerGameStatsTable";
import { AddGameStatisticsTable_0_17_0_1754379291456 as AddGameStatistics } from "infrastructure/database/migrations/0.17.0_AddGameStatisticsTable";
import { AddAdminPermissions_0_18_0_1754499351456 as AddAdminPermissions } from "infrastructure/database/migrations/0.18.0_AddAdminPermissions";
import { AddUserBannedField_0_18_1_1754817772725 as AddUserBannedField } from "infrastructure/database/migrations/0.18.1_AddUserBannedField_1754817772725";
import { WriteMoreInfoToDB_0_2_9_1725692779638 as writeMoreToDB } from "infrastructure/database/migrations/0.2.9_WriteMoreInfoToDB";
import { ChangePermissionValidation_0_3_0_1729181792142 as changePermissionValidation } from "infrastructure/database/migrations/0.3.0_ChangePermissionValidation";
import { AddDeleteFilePermission_0_3_9_1730832569761 as addDeletePermission } from "infrastructure/database/migrations/0.3.9_AddDeleteFilePermission";
import { AddFileUsageTable_1731771003354 as addFileUsageTable } from "infrastructure/database/migrations/0.3.9_Part2AddFileUsageTable";
import { RenameAuthorAndAvatarId_1734207358779 as renameAuthorAndAvatarId } from "infrastructure/database/migrations/0.3.9_Part3RenameAuthorId";
import { UpdateUserAndFileAndAddDiscordId_0_8_2_1738571232826 as updateUserAndFileAndAddDiscordId } from "infrastructure/database/migrations/0.8.2_UpdateUserAndFileAndAddDiscordId";
import { ChangePackageModel_0_9_7_1739806266677 as changePackageModel } from "infrastructure/database/migrations/0.9.7_ChangePackageModel";
import { MakeAuthorNullable_1742725198044 as MakeAuthorNullable } from "infrastructure/database/migrations/0.9.7_Part2MakeAuthorNullable";
import { UpdatePackageTypesAndFields_1742727260372 as UpdatePackageTypesAndFields } from "infrastructure/database/migrations/0.9.7_Part3UpdatePackageTypesAndFields";
import { AddPackageLogoFileForeignKey_1743338225856 as AddPackageLogoFK } from "infrastructure/database/migrations/0.9.7_Part4AddPackageLogoFileFK";
import { AddTypeColumnForChoiceFile_1743660505666 as AddTypeColumnForChoiceFile } from "infrastructure/database/migrations/0.9.7_Part5AddTypeColumnForChoiceFile";
import { AddIsGuestAndNameField_1755120048973 as AddGuestAndNameField } from "./migrations/0.19.0_AddIsGuestAndNameField_1755120048973";
import { AddPackageManagementPermissions_0_20_1_1756640611182 as AddPackageManagementPermissions } from "./migrations/0.20.1_AddPackageManagementPermissions_1756640611182";
import { AddMutePlayerPermission_0_21_0_1767095975972 as AddMutePlayerPermission } from "./migrations/0.21.0_AddMutePlayerPermission_1767095975972";
import { AddMutedUntilToUser_0_21_0_1767095976000 as AddMutedUntilToUser } from "./migrations/0.21.0_Part2AddMutedUntilToUser_1767095976000";
import { AddShowAnswerDurationToPackageQuestion_0_22_0_1766934959798 as AddShowAnswerDuration } from "./migrations/0.22.0_AddShowAnswerDurationToPackageQuestion_1766934959798";
import { AddViewSystemLogsPermission_0_23_0_1767264810999 as AddViewLogsPerm } from "./migrations/0.23.0_AddViewSystemLogsPermission_1767264810999";
import { AddContentSequencingFields_0_24_0_1792000000000 as AddContentSequencingFields } from "./migrations/0.24.0_AddContentSequencingFields_1792000000000";
import { AddManageGamesPermission_0_25_0_1792100000000 as AddManageGamesPermission } from "./migrations/0.25.0_AddManageGamesPermission_1792100000000";
import { AddStorageLimits_0_26_0_1792200000000 as AddStorageLimits } from "./migrations/0.26.0_AddStorageLimits_1792200000000";
import { AddPackageCreditsAndAnswers_0_27_0_1792300000000 as AddPackageCreditsAndAnswers } from "./migrations/0.27.0_AddPackageCreditsAndAnswers_1792300000000";
import { AddAnswerTypes_0_28_0_1792400000000 as AddAnswerTypes } from "./migrations/0.28.0_AddAnswerTypes_1792400000000";
import { AddQuestionReports_0_29_0_1792500000000 as AddQuestionReports } from "./migrations/0.29.0_AddQuestionReports_1792500000000";
import { AddPackageUploadStatus_0_30_0_1792600000000 as AddPackageUploadStatus } from "./migrations/0.30.0_AddPackageUploadStatus_1792600000000";
import { AddCorrectChoiceOrder_0_31_0_1792700000000 as AddCorrectChoiceOrder } from "./migrations/0.31.0_AddCorrectChoiceOrder_1792700000000";
import { AddQuestionContentFields_0_32_0_1793200000000 as AddQuestionContentFields } from "./migrations/0.32.0_AddQuestionContentFields_1793200000000";
import { AddMediaPlaybackSetting_0_33_0_1793300000000 as AddMediaPlaybackSetting } from "./migrations/0.33.0_AddMediaPlaybackSetting_1793300000000";
import { AccountSessions_0_34_7_1794418572618 as AccountSessions } from "infrastructure/database/migrations/0.34.7_AccountSessions_1794418572618";
import { AddQuestionRealPrice_0_34_0_1794418572611 as AddQuestionRealPrice } from "infrastructure/database/migrations/0.34.0_AddQuestionRealPrice_1794418572611";
import { AddSecretRules_0_34_1_1794418572612 as AddSecretRules } from "infrastructure/database/migrations/0.34.1_AddSecretRules_1794418572612";
import { AddOptionSourceLabel_0_34_2_1794418572613 as AddOptionSourceLabel } from "infrastructure/database/migrations/0.34.2_AddOptionSourceLabel_1794418572613";
import { AddQuestionAuthoredContent_0_34_3_1794418572614 as AddQuestionAuthoredContent } from "infrastructure/database/migrations/0.34.3_AddQuestionAuthoredContent_1794418572614";
import { AddQuestionScript_0_34_4_1794418572615 as AddQuestionScript } from "infrastructure/database/migrations/0.34.4_AddQuestionScript_1794418572615";
import { CanonicalMediaIdentity_0_34_5_1794418572616 as CanonicalMediaIdentity } from "infrastructure/database/migrations/0.34.5_CanonicalMediaIdentity_1794418572616";
import { QuestionReport } from "infrastructure/database/models/report/QuestionReport";
import { UploadReservations_0_34_6_1794418572617 as UploadReservations } from "./migrations/0.34.6_UploadReservations_1794418572617";
import { UploadReservation } from "infrastructure/database/models/UploadReservation";
import { StorageLimit } from "infrastructure/database/models/StorageLimit";

function createBootstrapDataSourceLogger(): ILogger {
  const performanceLog: PerformanceLog = {
    finish: () => {
      //
    }
  };

  return {
    info: (_msg: string, _meta: LogMeta): void => {
      //
    },
    debug: (_msg: string, _meta: LogMeta): void => {
      //
    },
    trace: (_msg: string, _meta: LogMeta): void => {
      //
    },
    warn: (_msg: string, _meta: LogMeta): void => {
      //
    },
    error: (_msg: string, _meta: LogMeta): void => {
      //
    },
    audit: (_msg: string, _meta: LogMeta): void => {
      //
    },
    performance: (_msg: string, _meta: LogMeta): PerformanceLog => performanceLog,
    migration: (_msg: string, _meta: LogMeta): void => {
      //
    },
    log: (_type: LogType, _msg: string, _meta: LogMeta): void => {
      //
    },
    checkAccess: (_logLevel: LogLevel, _requiredLogLevel: LogLevel): boolean => false
  };
}

const isTestEnv = process.env.NODE_ENV === "test" || process.env.ENV === "test";
const serverEntryPath = (process.argv[1] ?? "").replace(/\\/g, "/");
const isServerRuntime =
  serverEntryPath === "dist/index.js" ||
  serverEntryPath === "src/index.js" ||
  serverEntryPath === "src/index.ts" ||
  serverEntryPath.endsWith("/dist/index.js") ||
  serverEntryPath.endsWith("/src/index.js") ||
  serverEntryPath.endsWith("/src/index.ts");

// Init env synchronously only for one-off TypeORM CLI/migration contexts. Server
// runs install the async logger adapter in index.ts before the datasource opens.
const logger =
  isTestEnv || isServerRuntime
    ? createBootstrapDataSourceLogger()
    : // eslint-disable-next-line node/no-sync
      PinoLogger.initSync({ pretty: true });
const env = Environment.getInstance(logger);

try {
  env.load(false);
} catch (err: unknown) {
  let message = "unknown error";
  if (err instanceof Error) {
    message = err.message;
  }

  logger.error(ServerResponse.FAILED_TO_LOAD_ENV, {
    prefix: LogPrefix.SERVER
  });
  logger.error(`Error message: ${message}`, {
    prefix: LogPrefix.SERVER,
    message
  });
  // Propagate invalid startup configuration to the server or migration runner.
  throw err;
}

/** TypeORM's data source. Used for all DB operations */
export const AppDataSource = new DataSource({
  type: "postgres",
  host: env.DB_HOST,
  port: Number(env.DB_PORT),
  username: env.DB_USER,
  password: env.DB_PASS,
  database: env.DB_NAME,
  synchronize: false,
  logging: env.DB_LOGGER,
  logger: new TypeOrmLoggerAdapter(logger),
  entities: [
    User,
    File,
    Permission,
    Package,
    FileUsage,
    PackageAnswerFile,
    PackageQuestion,
    PackageQuestionFile,
    PackageRound,
    PackageTag,
    PackageTheme,
    PackageQuestionChoiceAnswer,
    GameStatistics,
    PlayerGameStats,
    StorageLimit,
    UploadReservation,
    QuestionReport
  ],
  migrations: [
    createUserAndFileTables,
    updateUserModelFields,
    createPermissionTable,
    updateUserRequiredFields,
    writeMoreToDB,
    changePermissionValidation,
    addDeletePermission,
    addFileUsageTable,
    renameAuthorAndAvatarId,
    updateUserAndFileAndAddDiscordId,
    changePackageModel,
    MakeAuthorNullable,
    UpdatePackageTypesAndFields,
    AddPackageLogoFK,
    AddTypeColumnForChoiceFile,
    AddOrderColumn,
    AddTypeToPackageRound,
    MakePackageQuestionPriceNullable,
    MakeDisplayTimeNullable,
    AddSearchIndexes,
    AddGameStatistics,
    ExtendGameStatistics,
    AddPlayerGameStats,
    AddAdminPermissions,
    AddUserBannedField,
    AddGuestAndNameField,
    AddPackageManagementPermissions,
    AddShowAnswerDuration,
    AddMutePlayerPermission,
    AddMutedUntilToUser,
    AddViewLogsPerm,
    AddContentSequencingFields,
    AddManageGamesPermission,
    AddStorageLimits,
    AddPackageCreditsAndAnswers,
    AddAnswerTypes,
    AddQuestionReports,
    AddPackageUploadStatus,
    AddCorrectChoiceOrder,
    AddQuestionContentFields,
    AddMediaPlaybackSetting,
    AccountSessions,
    AddQuestionRealPrice,
    AddSecretRules,
    AddOptionSourceLabel,
    AddQuestionAuthoredContent,
    AddQuestionScript,
    CanonicalMediaIdentity,
    UploadReservations
  ],
  poolSize: env.DB_POOL_SIZE,
  migrationsRun: true,
  subscribers: [],
  namingStrategy: new SnakeNamingStrategy()
});
