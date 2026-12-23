import {
  Column,
  CreateDateColumn,
  Entity,
  JoinColumn,
  JoinTable,
  ManyToMany,
  OneToMany,
  ManyToOne,
  PrimaryGeneratedColumn,
  Unique,
  UpdateDateColumn
} from "typeorm";

import { type UserDTO } from "domain/types/dto/user/UserDTO";
import { type userId } from "domain/types/ids";
import { type IFileUrlBuilder } from "domain/types/storage/IFileUrlBuilder";
import { File } from "infrastructure/database/models/File";
import { bigintNumber } from "infrastructure/database/models/StorageLimit";
import { Package } from "infrastructure/database/models/package/Package";
import { Permission } from "infrastructure/database/models/Permission";
import { BaseModel } from "domain/types/BaseModel";

/** All possible user fields */
export interface UserModel extends BaseModel {
  id?: userId;
  username: string;
  name?: string | null;
  email?: string | null;
  discord_id?: string | null;
  birthday?: Date | null;
  avatar?: File | null;
  permissions?: Permission[];
  is_banned?: boolean;
  is_guest?: boolean;
  muted_until?: Date | null;
}

@Entity("user")
@Unique(["email", "username", "discord_id"])
export class User implements UserModel {
  constructor() {
    //
  }

  @PrimaryGeneratedColumn()
  id!: userId;

  @Column({ type: "varchar", unique: true, nullable: false })
  username!: string;

  @Column({ type: "varchar", nullable: true })
  name?: string | null;

  @Column({ type: "varchar", unique: true, nullable: true })
  email?: string | null;

  @Column({ type: "varchar", unique: true, nullable: true })
  discord_id?: string | null;

  @Column({ type: "date", nullable: true })
  birthday?: Date | null;

  @ManyToOne(() => File, { nullable: true })
  @JoinColumn({ name: "avatar" })
  avatar?: File | null;

  @CreateDateColumn()
  created_at!: Date;

  @UpdateDateColumn()
  updated_at!: Date;

  @Column()
  is_deleted!: boolean;

  @Column({ default: false })
  is_banned!: boolean;

  @Column({ type: "integer", default: 0, select: false })
  session_version!: number;

  @Column({ default: false })
  is_guest!: boolean;

  @Column({ type: "timestamp with time zone", nullable: true })
  muted_until?: Date | null;

  /** Per-user storage quota set by an admin; null uses the group's. */
  @Column({ type: "bigint", nullable: true, transformer: bigintNumber })
  storage_quota_bytes?: number | null;

  /** Last authenticated request, at most hourly; guest cleanup reads it. */
  @Column({ type: "timestamp with time zone", nullable: true })
  last_seen_at?: Date | null;

  @OneToMany(() => Package, (packageEntity) => packageEntity.author)
  packages!: Package[];

  @ManyToMany(() => Permission, (permission) => permission.users)
  @JoinTable({
    name: "user_permissions",
    joinColumn: { name: "user_id", referencedColumnName: "id" },
    inverseJoinColumn: { name: "permission_id", referencedColumnName: "id" }
  })
  permissions!: Permission[];

  public import(data: UserModel) {
    if (data.id) {
      this.id = data.id;
    }

    this.username = data.username;
    this.name = data.name;
    this.email = data.email;
    this.discord_id = data.discord_id ?? null;
    this.birthday = data.birthday;
    this.avatar = data.avatar;
    this.created_at = data.created_at;
    this.updated_at = data.updated_at;
    this.is_deleted = data.is_deleted;
    this.is_banned = data.is_banned ?? this.is_banned ?? false;
    this.is_guest = data.is_guest ?? this.is_guest ?? false;
    this.muted_until = data.muted_until ?? this.muted_until ?? null;
    this.permissions = data.permissions ?? this.permissions ?? [];
  }

  public toDTO(fileUrlBuilder: IFileUrlBuilder): UserDTO {
    const avatarLink = this.avatar ? fileUrlBuilder.getUrl(this.avatar.filename) : null;

    return {
      id: this.id,
      username: this.username,
      name: this.name,
      email: this.email,
      birthday: this.birthday,
      discordId: this.discord_id,
      avatar: avatarLink,
      permissions: this.permissions,
      createdAt: this.created_at,
      updatedAt: this.updated_at,
      isDeleted: this.is_deleted,
      isBanned: this.is_banned,
      isGuest: this.is_guest,
      mutedUntil: this.muted_until
    };
  }

  public get isMuted(): boolean {
    return (this.muted_until ?? false) && new Date() < new Date(this.muted_until!);
  }
}
