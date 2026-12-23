import { MAX_CONTENT_FILES_PER_STEP, MAX_CONTENT_STEPS } from "domain/constants/game";
import {
  MAX_PACKAGE_ENTRIES,
  MAX_PACKAGE_QUESTIONS,
  MAX_PACKAGE_TAGS
} from "domain/constants/package";
import { ClientResponse } from "domain/enums/ClientResponse";
import { HttpStatus } from "domain/enums/HttpStatus";
import { ClientError } from "domain/errors/ClientError";
import { authoredContentGroups } from "domain/logic/question/authoredContentGroups";
import type { PackageDTO } from "domain/types/dto/package/PackageDTO";

function checkCount(items: string, actual: number, max: number): void {
  if (actual > max) {
    throw new ClientError(ClientResponse.PACKAGE_STRUCTURE_LIMIT, HttpStatus.PAYLOAD_TOO_LARGE, {
      items,
      actual,
      max
    });
  }
}

/** Bound new rows before quota lookups or writes without blocking play of older packages. */
export function validatePackageUploadLimits(pack: PackageDTO): void {
  const tags = pack.tags?.length ?? 0;
  checkCount("tags", tags, MAX_PACKAGE_TAGS);
  let entries = tags + pack.rounds.length + (pack.logo ? 1 : 0);
  let questions = 0;
  for (const round of pack.rounds) {
    entries += round.themes.length;
    for (const theme of round.themes) {
      questions += theme.questions.length;
      for (const question of theme.questions) {
        entries +=
          (question.questionFiles?.length ?? 0) +
          (question.answerFiles?.length ?? 0) +
          (question.answers?.length ?? 0);
      }
    }
  }
  checkCount("questions", questions, MAX_PACKAGE_QUESTIONS);
  checkCount("entries", entries + questions, MAX_PACKAGE_ENTRIES);
  validatePackageContentLimits(pack);
}

/** Check both authored timelines before persisting a package or creating a game from it. */
export function validatePackageContentLimits(pack: Pick<PackageDTO, "rounds">): void {
  for (const round of pack.rounds) {
    for (const theme of round.themes) {
      for (const [index, question] of theme.questions.entries()) {
        const timelines = {
          question: authoredContentGroups({ ...question, files: question.questionFiles }),
          answer: authoredContentGroups({
            files: question.answerFiles,
            textItems: question.answerTextItems
          })
        };
        for (const [phase, groups] of Object.entries(timelines)) {
          const location = { round: round.name, theme: theme.name, question: index + 1, phase };
          if (groups.length > MAX_CONTENT_STEPS) {
            throw new ClientError(ClientResponse.PACKAGE_CONTENT_STEP_LIMIT, undefined, {
              ...location,
              actual: groups.length,
              max: MAX_CONTENT_STEPS
            });
          }
          for (const [step, group] of groups.entries()) {
            const files = group.filter((entry) => "media" in entry).length;
            if (files > MAX_CONTENT_FILES_PER_STEP) {
              throw new ClientError(ClientResponse.PACKAGE_CONTENT_FILE_LIMIT, undefined, {
                ...location,
                step: step + 1,
                actual: files,
                max: MAX_CONTENT_FILES_PER_STEP
              });
            }
          }
        }
      }
    }
  }
}
