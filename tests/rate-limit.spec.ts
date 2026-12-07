import { type APIResponse, request as playwrightRequest } from "@playwright/test";
import { env } from "./support/env";
import { expect, test } from "./support/fixtures";
import { errorSchema, expectJson, translationSchema } from "./support/schemas";

const BURST_SIZE = 30;

type BurstResult = { statuses: number[]; throttled?: { body: unknown; headers: Record<string, string> } };

async function burst(baseURL: string): Promise<BurstResult> {
  const context = await playwrightRequest.newContext({ baseURL });
  const statuses: number[] = [];
  let throttled: BurstResult["throttled"];
  for (let index = 0; index < BURST_SIZE; index++) {
    const response: APIResponse = await context.post("/translate", {
      data: { q: "Hi", source: "en", target: "es", api_key: env.rateLimitedApiKey },
    });
    statuses.push(response.status());
    if (response.status() === 429 && !throttled) {
      throttled = { body: await response.json(), headers: response.headers() };
    }
  }
  await context.dispose();
  return { statuses, throttled };
}

test.describe("Per-tenant rate limiting", () => {
  test.describe.configure({ mode: "serial" });

  let result: BurstResult;

  test.beforeAll(async ({}, testInfo) => {
    result = await burst(testInfo.project.use.baseURL as string);
  });

  test("throttles a tenant that exceeds its per-minute limit with 429", async () => {
    expect(result.statuses.every((status) => status === 200 || status === 429)).toBe(true);
    expect(result.statuses).toContain(429);
    expect(result.throttled).toBeDefined();
    const parsed = errorSchema.parse(result.throttled?.body);
    expect(parsed.error).toMatch(/^Slowdown:/);
  });

  test("does not throttle another tenant when one tenant is limited", async ({ lt }) => {
    await expectJson(await lt.translate({ q: "Hi", source: "en", target: "es" }), 200, translationSchema);
  });

  test("never allows more successful requests than the tenant's limit", async () => {
    test.fail(
      true,
      "GAP-3: limiter state is in-process memory (memory://) and gunicorn runs several workers, " +
        "so each worker counts separately and a tenant gets roughly workers x limit requests.",
    );
    test.skip(result.statuses[0] === 429, "The previous run's one-minute window is still active.");
    const succeeded = result.statuses.filter((status) => status === 200).length;
    const observed = `${succeeded}/${BURST_SIZE} succeeded with a limit of ${env.rateLimitedKeyLimit}: ${result.statuses.join(" ")}`;
    test.info().annotations.push({ type: "observed", description: observed });
    console.log(`Rate-limit burst: ${observed}`);
    expect(succeeded).toBeLessThanOrEqual(env.rateLimitedKeyLimit);
  });

  test("tells throttled clients when to retry", async () => {
    test.fail(true, "GAP-4: 429 responses carry no Retry-After or RateLimit-* headers.");
    expect(result.throttled?.headers["retry-after"]).toBeDefined();
  });
});
