import fs from "node:fs";
import { afterEach, beforeAll, describe, expect, it, jest } from "@jest/globals";

import { TranslateService } from "domain/utils/TranslateService";

describe("Server translation catalog", () => {
  beforeAll(() => TranslateService.initialize());
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it("resolves regional, weighted and unsupported headers to installed languages", () => {
    for (const header of [undefined, [], "en-GB", "EN", "de-DE, en;q=0.7", ["fr", "en"], "*"]) {
      expect(TranslateService.parseAcceptLanguage(header)).toBe("en");
    }
  });

  it("honors weights, regional variants and header order across supported languages", () => {
    const choose = (header: string) => TranslateService.parseAcceptLanguage(header, ["en", "uk"]);
    expect(choose("fr, en;q=0.3, UK-UA;q=0.8")).toBe("uk");
    expect(choose("uk;q=0.5, en;q=0.5")).toBe("uk");
    expect(choose("uk;q=0, en")).toBe("en");
    expect(choose("./uk, uk/UA, en;q=0.1")).toBe("en");
  });

  it("keeps aliases and unsupported values out of file lookups, including direct translations", async () => {
    const reads = jest
      .spyOn(fs.promises, "readFile")
      .mockRejectedValue(new Error("unexpected read"));
    const probes = jest
      .spyOn(fs.promises, "access")
      .mockRejectedValue(new Error("unexpected probe"));
    for (const value of ["../language/en", "en.json", ".\\en", "xx", "constructor"]) {
      expect(await TranslateService.translate("access_denied", value)).toBe("Access denied");
    }
    const resolved = new Set<string>();
    for (let i = 0; i < 2000; i++) {
      resolved.add(TranslateService.parseAcceptLanguage(`unknown${i}/en`));
    }
    expect(resolved.size).toBe(1);
    expect(resolved.has("en")).toBe(true);
    expect(reads).not.toHaveBeenCalled();
    expect(probes).not.toHaveBeenCalled();
    expect(await TranslateService.localize("missing_key", "en")).toBe("missing_key");
  });
});
