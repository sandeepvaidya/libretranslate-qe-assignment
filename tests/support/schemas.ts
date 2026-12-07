import { type APIResponse, expect } from "@playwright/test";
import { z } from "zod";

const languageRef = z.strictObject({ code: z.string().min(2), name: z.string().min(1) });
const detectedLanguage = z.strictObject({
  confidence: z.number().min(0).max(100),
  language: z.string().min(2),
});

export const errorSchema = z.strictObject({ error: z.string().min(1) });

export const healthSchema = z.strictObject({ status: z.literal("ok") });

export const settingsSchema = z.strictObject({
  apiKeys: z.boolean(),
  keyRequired: z.boolean(),
  charLimit: z.number().int(),
  filesTranslation: z.boolean(),
  frontendTimeout: z.number().int(),
  suggestions: z.boolean(),
  supportedFilesFormat: z.array(z.string()),
  language: z.strictObject({ source: languageRef, target: languageRef }),
});

export const languagesSchema = z
  .array(
    z.strictObject({
      code: z.string().min(2),
      name: z.string().min(1),
      targets: z.array(z.string().min(2)),
    }),
  )
  .min(1);

export const translationSchema = z.strictObject({
  translatedText: z.string().min(1),
  detectedLanguage: detectedLanguage.optional(),
  alternatives: z.array(z.string()).optional(),
});

export const batchTranslationSchema = z.strictObject({
  translatedText: z.array(z.string()),
  detectedLanguage: z.array(detectedLanguage).optional(),
  alternatives: z.array(z.array(z.string())).optional(),
});

export const detectionSchema = z.array(detectedLanguage).min(1);

export async function expectJson<T extends z.ZodType>(
  response: APIResponse,
  status: number,
  schema: T,
): Promise<z.infer<T>> {
  expect(response.status(), `Unexpected status. Body: ${await response.text()}`).toBe(status);
  expect(response.headers()["content-type"]).toContain("application/json");
  const result = schema.safeParse(await response.json());
  expect(result.success, result.success ? "" : z.prettifyError(result.error)).toBe(true);
  return result.data as z.infer<T>;
}
