import { type FullConfig, request } from "@playwright/test";
import { env } from "./env";

const POLL_INTERVAL_MS = 5_000;

async function waitFor(label: string, deadline: number, check: () => Promise<boolean>) {
  let lastProblem = "";
  while (Date.now() < deadline) {
    try {
      if (await check()) {
        return;
      }
    } catch (error) {
      if (error instanceof FatalSetupError) {
        throw error;
      }
      lastProblem = String(error);
    }
    await new Promise((resolve) => setTimeout(resolve, POLL_INTERVAL_MS));
  }
  throw new Error(`Timed out waiting for ${label}. Last problem: ${lastProblem || "none"}`);
}

class FatalSetupError extends Error {}

export default async function globalSetup(config: FullConfig) {
  const baseURL = config.projects[0].use.baseURL;
  const context = await request.newContext({ baseURL });
  const started = Date.now();
  const deadline = started + env.startupTimeoutMs;

  await waitFor(`${baseURL}/health`, deadline, async () => {
    const response = await context.get("/health", { timeout: 10_000 });
    return response.ok();
  });

  await waitFor("the first translation (model warm-up)", deadline, async () => {
    const response = await context.post("/translate", {
      data: { q: "Warm-up request", source: "en", target: "es", api_key: env.apiKey },
      timeout: Math.max(deadline - Date.now(), 1_000),
    });
    if (response.status() === 400 || response.status() === 403) {
      throw new FatalSetupError(`Warm-up was rejected with ${response.status()}: ${await response.text()}`);
    }
    return response.ok();
  });

  await context.dispose();
  console.log(`LibreTranslate at ${baseURL} is ready (${((Date.now() - started) / 1000).toFixed(1)}s).`);
}
