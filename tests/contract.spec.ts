import { expect, test } from "./support/fixtures";
import {
  detectionSchema,
  expectJson,
  healthSchema,
  languagesSchema,
  settingsSchema,
  translationSchema,
} from "./support/schemas";

test.describe("API contract", { tag: "@smoke" }, () => {
  test("GET /health reports ok", async ({ lt }) => {
    await expectJson(await lt.health(), 200, healthSchema);
  });

  test("GET /frontend/settings shows API keys are enforced and text is limited", async ({ lt }) => {
    const settings = await expectJson(await lt.settings(), 200, settingsSchema);
    expect(settings.apiKeys).toBe(true);
    expect(settings.keyRequired).toBe(true);
    expect(settings.charLimit).toBeGreaterThan(0);
  });

  test("GET /languages offers the en to es pair", async ({ lt }) => {
    const languages = await expectJson(await lt.languages(), 200, languagesSchema);
    const english = languages.find((language) => language.code === "en");
    expect(english?.targets).toContain("es");
  });

  test("POST /translate returns translated text", async ({ lt }) => {
    const q = "The report is ready for review.";
    const body = await expectJson(
      await lt.translate({ q, source: "en", target: "es" }),
      200,
      translationSchema,
    );
    expect(body.translatedText).not.toBe(q);
    expect(body.detectedLanguage).toBeUndefined();
  });

  test("POST /translate with source=auto reports the detected language", async ({ lt }) => {
    const body = await expectJson(
      await lt.translate({ q: "The weather is lovely today.", source: "auto", target: "es" }),
      200,
      translationSchema,
    );
    expect(body.detectedLanguage).toBeDefined();
  });

  test("POST /detect returns language candidates with confidence", async ({ lt }) => {
    await expectJson(await lt.detect({ q: "Hola, ¿cómo estás?" }), 200, detectionSchema);
  });
});
