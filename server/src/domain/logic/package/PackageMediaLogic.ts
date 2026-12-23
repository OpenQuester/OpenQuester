import { PackageFileType } from "domain/enums/package/PackageFileType";
import { mediaDigest } from "domain/utils/mediaDigest";
import { type PackageDTO } from "domain/types/dto/package/PackageDTO";
import { type PackageFileDTO } from "domain/types/dto/package/PackageFileDTO";
import { type PackageQuestionDTO } from "domain/types/dto/package/PackageQuestionDTO";

/** Media traversal does not require a playable (nonempty) question tree. */
export type PackageMediaContent = Pick<PackageDTO, "logo"> & {
  rounds: {
    themes: {
      questions: Pick<PackageQuestionDTO, "questionFiles" | "answerFiles" | "answers">[];
    }[];
  }[];
};

/** Reads which media files a package uses. */
export class PackageMediaLogic {
  /**
   * Every file the package content references, keyed by digest, with its media kind: the logo, the
   * question and answer files of every question, and choice answer images.
   */
  public static collectFiles(content: PackageMediaContent): Map<string, Set<PackageFileType>> {
    return this.fileKinds(this.media(content));
  }

  public static fileKinds(
    media: Iterable<PackageFileDTO | null | undefined>
  ): Map<string, Set<PackageFileType>> {
    const files = new Map<string, Set<PackageFileType>>();
    for (const file of media) {
      if (!file?.md5) {
        continue;
      }

      const kind =
        file.type === PackageFileType.AUDIO || file.type === PackageFileType.VIDEO
          ? file.type
          : PackageFileType.IMAGE;
      const digest = mediaDigest(file.md5);
      const kinds = files.get(digest) ?? new Set<PackageFileType>();
      kinds.add(kind);
      files.set(digest, kinds);
    }
    return files;
  }

  public static *media(content: PackageMediaContent) {
    yield content.logo?.file;

    for (const round of content.rounds ?? []) {
      for (const theme of round.themes ?? []) {
        for (const question of theme.questions ?? []) {
          for (const questionFile of question.questionFiles ?? []) {
            yield questionFile.file;
          }

          for (const answerFile of question.answerFiles ?? []) {
            yield answerFile.file;
          }

          // Choice questions: an answer option can be a picture
          for (const answer of question.answers ?? []) {
            yield answer.file;
          }
        }
      }
    }
  }
}
