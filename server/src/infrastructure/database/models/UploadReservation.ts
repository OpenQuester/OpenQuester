import { Column, Entity, Index, JoinColumn, ManyToOne, PrimaryColumn } from "typeorm";
import { User } from "infrastructure/database/models/User";
import { bigintNumber } from "infrastructure/database/models/StorageLimit";

/** A signed PUT remains valid even if a package is deleted before it expires. */
@Entity("upload_reservation")
export class UploadReservation {
  @PrimaryColumn({ type: "integer" })
  user_id!: number;

  @ManyToOne(() => User, { nullable: false, onDelete: "CASCADE" })
  @JoinColumn({ name: "user_id" })
  user!: User;

  @PrimaryColumn({ type: "varchar", length: 32 })
  filename!: string;

  @Column({ type: "bigint", transformer: bigintNumber })
  size!: number;

  @Column()
  standalone!: boolean;

  @Index("IDX_upload_reservation_expiry")
  @Column({ type: "timestamptz" })
  expires_at!: Date;
}
