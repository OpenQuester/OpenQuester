import { Column, Entity, JoinColumn, ManyToOne, PrimaryGeneratedColumn } from "typeorm";

import { bigintNumber } from "infrastructure/database/models/StorageLimit";
import { File } from "infrastructure/database/models/File";
import { Package } from "infrastructure/database/models/package/Package";
import { User } from "infrastructure/database/models/User";

export interface FileUsageImportData {
  file: File;
  package: Package | undefined;
  user: User | undefined;
}

export interface FileUsageModel {
  id: number;
  file: File;
  package: Package | undefined;
  user: User | undefined;
}

@Entity("file_usage")
export class FileUsage implements FileUsageModel {
  @PrimaryGeneratedColumn()
  id!: number;

  @ManyToOne(() => File, (file) => file.id, {
    nullable: false,
    onDelete: "CASCADE"
  })
  @JoinColumn({ name: "file_id" })
  file!: File;

  @ManyToOne(() => Package, (pack) => pack.id, {
    nullable: true,
    onDelete: "SET NULL"
  })
  @JoinColumn({ name: "package_id" })
  package!: Package | undefined;

  @ManyToOne(() => User, (user) => user.id, {
    nullable: true,
    onDelete: "SET NULL"
  })
  @JoinColumn({ name: "user_id" })
  user!: User | undefined;

  /** Approved length for a future resume of this package version. */
  @Column({ type: "bigint", nullable: true, transformer: bigintNumber })
  upload_size!: number | null;

  public import(data: FileUsageImportData) {
    this.file = data.file;
    this.package = data.package;
    this.user = data.user;
  }
}
