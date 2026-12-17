import { mediaDigest } from "domain/utils/mediaDigest";

export class StorageUtils {
  /** Legacy names may include an extension or uppercase hex digits. */
  public static getFileHash(filename: string): string {
    return mediaDigest(filename);
  }

  /**
   * Returns file path for bucket with raw filename, pattern:
   *
   * <first hex digit>/<first two hex digits>/<digest>
   */
  public static parseFilePath(filename: string): string {
    return this.pathForHex(this.getFileHash(filename));
  }

  /** Read-only compatibility for legacy hex names outside the migration. */
  public static storedFileHash(filename: string): string {
    const hex = /^([a-f0-9]+)(?:\.[^.]*)?$/i.exec(filename)?.[1];
    return hex ? hex.toLowerCase() : mediaDigest(filename);
  }

  public static storedFilePath(filename: string): string {
    return this.pathForHex(this.storedFileHash(filename));
  }

  private static pathForHex(filename: string): string {
    return `${filename[0]}/${filename[0] + filename[1]}/${filename}`;
  }

  public static getFilePath(filename: string): string {
    const fileWithPath = this.parseFilePath(filename);
    return fileWithPath.slice(0, fileWithPath.lastIndexOf("/") + 1);
  }
}
