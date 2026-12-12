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
  /** A fresh upload link per missing MD5. */
  uploadLinks: Record<string, string>;
}
