// Count occurrences even when multiple references share the same stored file.
export const MAX_PACKAGE_ENTRIES = 2_000;
export const MAX_PACKAGE_QUESTIONS = 1_000;
export const MAX_PACKAGE_TAGS = 100;

export type PackageSelectField =
  | "id"
  | "title"
  | "description"
  | "age_restriction"
  | "created_at"
  | "language"
  | "authors"
  | "sources"
  | "upload_status";

export const PACKAGE_SELECT_FIELDS: PackageSelectField[] = [
  "id",
  "title",
  "description",
  "age_restriction",
  "created_at",
  "language",
  "authors",
  "sources",
  "upload_status"
];

// Minimal relations for lightweight listings or shallow fetch (used in lists)
export const PACKAGE_SELECT_RELATIONS: string[] = ["logo", "author", "tags"];

// Full graph required for detailed package view / gameplay (rounds -> themes -> questions)
export const PACKAGE_DETAILED_RELATIONS: string[] = [
  "logo",
  "author",
  "tags",
  "rounds",
  "rounds.themes",
  "rounds.themes.questions",
  "rounds.themes.questions.questionFiles",
  "rounds.themes.questions.questionFiles.file",
  "rounds.themes.questions.answerFiles",
  "rounds.themes.questions.answerFiles.file",
  "rounds.themes.questions.answers",
  "rounds.themes.questions.answers.file"
];
