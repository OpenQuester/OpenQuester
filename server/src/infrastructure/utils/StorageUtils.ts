import { ServerError } from "domain/errors/ServerError";
import { ValueUtils } from "domain/utils/ValueUtils";

export class StorageUtils {
  /** Legacy names may include an extension or uppercase hex digits. */
  public static getFileHash(filename: string): string {
    return ValueUtils.getRawFilename(filename.toLowerCase());
  }

  /**
   * Returns file path for bucket with raw filename, pattern:
   *
   * - "abcd.jpg" returns: "a/ab/abcd"
   *
   * - "abcd" returns: "a/ab/abcd"
   */
  public static parseFilePath(filename: string): string {
    filename = this.getFileHash(filename);
    const md5Regex = /^[a-f0-9]+$/;
    if (!md5Regex.test(filename)) {
      throw new ServerError(`${filename} is not a md5 hashed value`);
    }
    // Use first two characters from valid md5 string
    return `${filename[0]}/${filename[0] + filename[1]}/${filename}`;
  }

  public static getFilePath(filename: string): string {
    const fileWithPath = this.parseFilePath(filename);
    return fileWithPath.slice(0, fileWithPath.lastIndexOf("/") + 1);
  }
}
