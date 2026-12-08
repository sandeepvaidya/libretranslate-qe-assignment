import { env } from "./support/env";
import { expect, test } from "./support/fixtures";
import { errorSchema, expectJson, translationSchema } from "./support/schemas";

const request = { q: "Good morning", source: "en", target: "es" };

test.describe("API key enforcement", () => {
  test("rejects a request without an API key", async ({ lt }) => {
    const body = await expectJson(await lt.translate(request, { apiKey: null }), 400, errorSchema);
    expect(body.error).toMatch(/API key/i);
  });

  test("rejects an unknown API key with 403", async ({ lt }) => {
    const body = await expectJson(
      await lt.translate(request, { apiKey: "00000000-0000-0000-0000-000000000000" }),
      403,
      errorSchema,
    );
    expect(body.error).toMatch(/invalid api key/i);
  });

  test("protects /detect with the same key check", async ({ lt }) => {
    await expectJson(await lt.detect({ q: "Hello" }, { apiKey: "not-a-real-key" }), 403, errorSchema);
  });

  test("accepts a valid API key in a JSON body", async ({ lt }) => {
    await expectJson(await lt.translate(request), 200, translationSchema);
  });

  test("accepts a valid API key in a form-encoded body", async ({ lt }) => {
    await expectJson(await lt.translateForm(request), 200, translationSchema);
  });

  test("accepts a valid API key in the URL query string of a form request", async ({ lt }) => {
    const response = await lt.translateForm(request, { apiKey: null, params: { api_key: env.apiKey } });
    await expectJson(response, 200, translationSchema);
  });

  test("still requires a key when the client sends the exempt Origin header", async ({ lt }) => {
    test.fail(
      true,
      "GAP-1: LT_REQUIRE_API_KEY_ORIGIN exempts any request whose Origin header matches. " +
        "Non-browser clients can set Origin freely, so the key requirement is bypassable.",
    );
    const response = await lt.translate(request, {
      apiKey: null,
      headers: { Origin: "https://translate.internal.example" },
    });
    await expectJson(response, 400, errorSchema);
  });

  test("accepts the API key in an Authorization header", async ({ lt }) => {
    test.fail(
      true,
      "GAP-2: keys are only read from the request body or query string, never from a header, " +
        "so keys travel in payloads and URLs where proxies and logs capture them.",
    );
    const response = await lt.translate(request, {
      apiKey: null,
      headers: { Authorization: `Bearer ${env.apiKey}` },
    });
    await expectJson(response, 200, translationSchema);
  });
});
