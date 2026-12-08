import { type APIRequestContext, test as base } from "@playwright/test";
import { env } from "./env";
import { expectJson, settingsSchema } from "./schemas";

type Body = Record<string, unknown>;
type RequestOptions = {
  apiKey?: string | null;
  headers?: Record<string, string>;
  params?: Record<string, string>;
};

export function libreTranslateClient(request: APIRequestContext) {
  const withKey = (body: Body, apiKey: string | null | undefined) =>
    apiKey === null ? body : { api_key: apiKey ?? env.apiKey, ...body };

  return {
    health: () => request.get("/health"),
    settings: () => request.get("/frontend/settings"),
    languages: () => request.get("/languages"),
    translate: (body: Body, { apiKey, headers }: RequestOptions = {}) =>
      request.post("/translate", { data: withKey(body, apiKey), headers }),
    translateForm: (form: Record<string, string>, { apiKey, params }: RequestOptions = {}) =>
      request.post("/translate", { form: withKey(form, apiKey) as Record<string, string>, params }),
    detect: (body: Body, { apiKey, headers }: RequestOptions = {}) =>
      request.post("/detect", { data: withKey(body, apiKey), headers }),
    postRawJson: (path: string, rawBody: string) =>
      request.post(path, { data: rawBody, headers: { "Content-Type": "application/json" } }),
    async limits() {
      const settings = await expectJson(await request.get("/frontend/settings"), 200, settingsSchema);
      return { charLimit: settings.charLimit, batchLimit: env.batchLimit };
    },
  };
}

export type LibreTranslateClient = ReturnType<typeof libreTranslateClient>;

export const test = base.extend<{ lt: LibreTranslateClient }>({
  lt: async ({ request }, use) => {
    await use(libreTranslateClient(request));
  },
});

export { expect } from "@playwright/test";
