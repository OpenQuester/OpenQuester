import { PackageUploadStatus } from "domain/enums/package/PackageUploadStatus";

/** Where a package's media upload stands, for its author to resume it. */
export interface PackageUploadStateDTO {
  id: number;
  status: PackageUploadStatus;
  /** Distinct media files the package uses. */
  totalFiles: number;
  /** Of those, how many have been confirmed in storage. */
  uploadedFiles: number;
  /** Files still unconfirmed, including files the bounded check could not reach. */
  missing: string[];
  /** Subset of missing whose presence is unknown due to a timeout or storage failure. */
  unchecked?: string[];
  /** A length-bound link for each missing MD5 with an approved size. */
  uploadLinks: Record<string, string>;
}
