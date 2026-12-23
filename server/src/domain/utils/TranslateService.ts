import fs from "node:fs";
import path from "node:path";

import { type Language, type Translation } from "domain/types/text/translation";
import { type ILogger } from "shared/logging/ILogger";
import { LogPrefix } from "shared/logging/LogPrefix";

const DEFAULT_LANGUAGE = "en";
// Only trusted catalog entries can supply filenames. Requests never build paths.
const SUPPORTED_LANGUAGES: readonly Language[] = [DEFAULT_LANGUAGE];

export class TranslateService {
  private static readonly translations = new Map<Language, Translation>();
  private static logger: ILogger;

  public static setLogger(logger: ILogger): void {
    this.logger = logger;
  }

  public static async initialize(): Promise<void> {
    for (const language of SUPPORTED_LANGUAGES) {
      if (this.translations.has(language)) {
        continue;
      }

      try {
        const filePath = path.join(process.cwd(), "storage/language", `${language}.json`);
        const data = await fs.promises.readFile(filePath, "utf8");
        this.translations.set(language, JSON.parse(data));
      } catch (error) {
        this.logger?.error("Failed to load translation catalog", {
          prefix: LogPrefix.TRANSLATE,
          language,
          error: String(error)
        });
      }
    }
  }

  public static async localize(
    translationKey: string,
    acceptLanguage?: string | string[]
  ): Promise<string> {
    return this.translate(translationKey, this.parseAcceptLanguage(acceptLanguage));
  }

  public static async translate(translationKey: string, language?: Language): Promise<string> {
    const selected = this.translations.get(language ?? DEFAULT_LANGUAGE);
    return (
      selected?.[translationKey] ??
      this.translations.get(DEFAULT_LANGUAGE)?.[translationKey] ??
      translationKey
    );
  }

  /** Prefer the highest quality supported language, preserving header order for ties. */
  public static parseAcceptLanguage(
    acceptLanguage?: string | string[],
    supported: readonly Language[] = SUPPORTED_LANGUAGES
  ): Language {
    const header = Array.isArray(acceptLanguage) ? acceptLanguage.join(",") : acceptLanguage;
    let selected = DEFAULT_LANGUAGE;
    let bestQuality = 0;
    for (const range of header?.split(",") ?? []) {
      const match =
        /^([a-z]{1,8})(?:-[a-z0-9]{1,8})*(?:\s*;\s*q=(0(?:\.\d{0,3})?|1(?:\.0{0,3})?))?$/i.exec(
          range.trim()
        );
      if (!match) {
        continue;
      }

      const language = match[1].toLowerCase();
      const quality = Number(match[2] ?? 1);
      if (quality > bestQuality && supported.includes(language)) {
        selected = language;
        bestQuality = quality;
      }
    }
    return selected;
  }
}
