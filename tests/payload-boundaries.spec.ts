import { expect, test } from "./support/fixtures";
import { batchTranslationSchema, errorSchema, expectJson, translationSchema } from "./support/schemas";

const EMOJI = "\u{1F600}";

function textOfLength(length: number) {
  return "The cat sat on the mat. ".repeat(Math.ceil(length / 24)).slice(0, length);
}

test.describe("Payload boundaries", () => {
  test("accepts text exactly at the character limit", async ({ lt }) => {
    const { charLimit } = await lt.limits();
    await expectJson(
      await lt.translate({ q: textOfLength(charLimit), source: "en", target: "es" }),
      200,
      translationSchema,
    );
  });

  test("rejects text one character over the limit", async ({ lt }) => {
    const { charLimit } = await lt.limits();
    const body = await expectJson(
      await lt.translate({ q: textOfLength(charLimit + 1), source: "en", target: "es" }),
      400,
      errorSchema,
    );
    expect(body.error).toContain(`exceeds text limit (${charLimit})`);
  });

  test("counts Unicode code points, not UTF-16 units, against the limit", async ({ lt }) => {
    const { charLimit } = await lt.limits();
    const atLimit = EMOJI.repeat(charLimit);
    expect(atLimit.length).toBe(charLimit * 2);
    await expectJson(await lt.translate({ q: atLimit, source: "en", target: "es" }), 200, translationSchema);
    await expectJson(
      await lt.translate({ q: EMOJI.repeat(charLimit + 1), source: "en", target: "es" }),
      400,
      errorSchema,
    );
  });

  test("accepts a batch at the batch limit and returns one result per item", async ({ lt }) => {
    const { batchLimit } = await lt.limits();
    const q = Array.from({ length: batchLimit }, (_, index) => `Item number ${index + 1}`);
    const body = await expectJson(
      await lt.translate({ q, source: "en", target: "es" }),
      200,
      batchTranslationSchema,
    );
    expect(body.translatedText).toHaveLength(batchLimit);
  });

  test("rejects a batch one item over the batch limit", async ({ lt }) => {
    const { batchLimit } = await lt.limits();
    const q = Array.from({ length: batchLimit + 1 }, () => "Hello");
    await expectJson(await lt.translate({ q, source: "en", target: "es" }), 400, errorSchema);
  });

  test("applies the character limit per batch item, not per request", async ({ lt }) => {
    const { charLimit, batchLimit } = await lt.limits();
    const q = Array.from({ length: batchLimit }, () => EMOJI.repeat(charLimit));
    const body = await expectJson(
      await lt.translate({ q, source: "en", target: "es" }),
      200,
      batchTranslationSchema,
    );
    expect(body.translatedText).toHaveLength(batchLimit);
  });

  for (const field of ["q", "source", "target"] as const) {
    test(`rejects a request missing the ${field} parameter`, async ({ lt }) => {
      const request: Record<string, string> = { q: "Hello", source: "en", target: "es" };
      delete request[field];
      const body = await expectJson(await lt.translate(request), 400, errorSchema);
      expect(body.error).toContain(`missing ${field} parameter`);
    });
  }

  test("rejects an unsupported target language", async ({ lt }) => {
    const body = await expectJson(
      await lt.translate({ q: "Hello", source: "en", target: "xx" }),
      400,
      errorSchema,
    );
    expect(body.error).toContain("not supported");
  });

  test("rejects an unsupported text format", async ({ lt }) => {
    await expectJson(
      await lt.translate({ q: "Hello", source: "en", target: "es", format: "markdown" }),
      400,
      errorSchema,
    );
  });

  test("rejects malformed JSON with a JSON error body", async ({ lt }) => {
    await expectJson(await lt.postRawJson("/translate", '{"q": "Hello", '), 400, errorSchema);
  });

  test("rejects a JSON body that is not an object", async ({ lt }) => {
    const body = await expectJson(await lt.postRawJson("/translate", '["Hello"]'), 400, errorSchema);
    expect(body.error).toContain("Invalid JSON format");
  });

  test("rejects a non-numeric alternatives value with 400", async ({ lt }) => {
    test.fail(true, "DEFECT-1: int() on the JSON alternatives value is unguarded, so the server returns 500.");
    await expectJson(
      await lt.translate({ q: "Hello", source: "en", target: "es", alternatives: "abc" }),
      400,
      errorSchema,
    );
  });

  test("rejects a non-string q value with 400", async ({ lt }) => {
    test.fail(true, "DEFECT-2: q is not type-checked, so a number reaches len() and the server returns 500.");
    await expectJson(await lt.translate({ q: 12345, source: "en", target: "es" }), 400, errorSchema);
  });
});
