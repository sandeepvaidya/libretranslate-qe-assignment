# LibreTranslate QE take-home: black-box gateway tests

Black-box HTTP tests for LibreTranslate deployed as an internal, multi-tenant translation
gateway, plus an architectural brief for running it in production.

**Result:** 33 tests run against a live instance in about 7 seconds and all pass (see
[Execution proof](#execution-proof)). Six of them are marked as **known gaps**: they assert the
behaviour an enterprise gateway needs, are expected to fail today, and turn red the day the
behaviour changes. The most serious gaps are:

| ID | Severity | Finding (verified against a live v1.10.0 instance) |
|---|---|---|
| GAP-3 | High | A tenant limited to 3 requests/min got **9 of 30** through. Limiter counters live in each gunicorn worker's memory (`memory://`), so a pod allows roughly workers × limit, and a cluster allows workers × replicas × limit. Fixed by configuration: with `LT_REQ_LIMIT_STORAGE=redis://…` exactly 3 of 30 succeeded. |
| GAP-1 | High | `LT_REQUIRE_API_KEY_ORIGIN` exempts any request whose `Origin` header matches the regex. A `curl` call that sends that header gets translations **without an API key**. |
| DEFECT-1 / DEFECT-2 | Medium | Invalid input returns **HTTP 500** instead of 400: `alternatives: "abc"` hits an unguarded `int()`, and `q: 12345` reaches `len()`. Any tenant can create 5xx noise and error-budget burn at will. |
| GAP-2 | Medium | API keys are only accepted in the request body or, for non-JSON requests, the URL query string, never in a header such as `Authorization`. Keys end up in access logs, proxy logs and APM payload captures. |
| GAP-4 | Low | `429` responses carry no `Retry-After` or `RateLimit-*` headers, so well-behaved clients cannot back off correctly. |

Other observations that are not marked as gaps, because the current behaviour is arguably
acceptable:

- A missing key returns `400` rather than `401`.
- An oversized batch returns the misleading error `request (6) exceeds text limit (5)`.
- The image's Docker health check reports **healthy while models are still downloading**, so it
  is not a readiness signal.

---

## Phase 1: Environment

### Decision: Docker Compose, pinned and production-like

`docker-compose.yml` runs the official image **pinned by version and digest**
(`libretranslate/libretranslate:v1.10.0@sha256:6cf7…`), so the tests always run against the same
binary. It is configured the way an internal gateway would be, rather than with the open
defaults:

| Setting | Value | Why |
|---|---|---|
| `LT_API_KEYS` | `true` | Keys come from a SQLite DB with per-key request limits, which makes the instance multi-tenant. |
| `LT_REQUIRE_API_KEY_ORIGIN` | `^https://translate\.internal\.example$` | Makes the key mandatory for programmatic clients, and also exposes GAP-1. |
| `LT_CHAR_LIMIT` / `LT_BATCH_LIMIT` / `LT_REQ_LIMIT` | `500` / `5` / `30` | Explicit payload and rate boundaries to test against. |
| `LT_LOAD_ONLY` | `en,es` | Only one language pair is needed, which keeps model download and RAM small. |
| `LT_DISABLE_WEB_UI`, `LT_DISABLE_FILES_TRANSLATION` | `true` | Reduces the attack surface to the JSON API. |
| Named volumes | `lt_models`, `lt_db` | Models and API keys survive container restarts, so model download is a one-time cost locally. |

### Prerequisites

| Tool | Version used | Notes |
|---|---|---|
| Docker Engine or Docker Desktop with Compose v2 | Docker Desktop 29.10 on Windows 11 (WSL2) | About 2 GB of free RAM for the en/es models |
| Node.js | 24.x (22 or later required) | Uses the built-in `process.loadEnvFile` |
| pnpm | 10.x | `corepack enable` provides it |

### Steps

```bash
pnpm install
pnpm lt:up        # docker compose up -d --wait
pnpm lt:keys      # creates two throwaway API keys inside the container and writes them to .env
pnpm test         # Playwright API tests, list output plus an HTML report in playwright-report/
pnpm typecheck    # optional: tsc --noEmit
pnpm lt:down      # stop; add -v to docker compose down to also delete models and keys
```

`pnpm lt:keys` creates a **tenant key** (1000 requests/min) and a **rate-limited key**
(3 requests/min) with `ltmanage keys add`, and writes them to `.env`, which is git-ignored.
No credential is committed. `.env.example` documents every variable.

To test **another running instance**, skip `lt:up`/`lt:keys` and set the variables instead:

```bash
LT_BASE_URL=https://translate.staging.internal LT_API_KEY=... LT_RATE_LIMITED_API_KEY=... \
LT_RATE_LIMITED_KEY_LIMIT=3 LT_BATCH_LIMIT=5 pnpm test
```

### Accounting for model initialisation

On first start the container downloads and loads models before gunicorn accepts requests, and
the image's health check passes during that time (`scripts/healthcheck.py` exits `0` while
`/tmp/booting.flag` exists). The suite therefore does not trust `--wait` or `/health` alone.
`tests/support/global-setup.ts` runs once before any test:

1. It polls `GET /health` every 5 s.
2. It then polls a real warm-up `POST /translate` until it returns `200`, so the first test
   never pays the model-load cost or times out.
3. It fails fast on `400`/`403` (a wrong or missing key will not fix itself by waiting) and
   otherwise waits up to `LT_STARTUP_TIMEOUT_MS` (default 15 minutes).

Measured on this machine from an empty model cache: the stock image served its first
translation after **39 s** (en/es only), and the pre-baked CI image after **6 s** (see
[CI/CD](#3-cicd-removing-the-model-download-from-pr-builds)).

---

## Phase 2: Test script

### Design decisions

- **Black box, decoupled.** The tests only speak HTTP to `LT_BASE_URL`. They import nothing
  from LibreTranslate and make no assumptions about where it runs: the same suite targets a
  laptop container, a CI service or a staging cluster.
- **Playwright Test in API-only mode** (no browser). It provides fixtures, parallel workers,
  retries, tagging, `test.fail` for known gaps, and list plus HTML reporters, without writing a
  test runner. `APIRequestContext` gives a clean HTTP client with a configured base URL.
- **Assert on contracts, not text.** Every response is checked for status, `Content-Type:
  application/json` and a **strict zod schema** (`z.strictObject`), so an added, removed or
  re-typed field fails the test. Translations are only checked for being non-empty and
  different from the input; the model's wording is never asserted.
- **Boundaries are read from the server, not hard-coded.** `charLimit` comes from
  `GET /frontend/settings`, so the suite still works if an operator changes the limit. The batch
  limit is not exposed by the API, so it is configured with `LT_BATCH_LIMIT`.
- **Known gaps are encoded, not ignored.** A test that describes required behaviour the product
  does not have yet is marked `test.fail(true, "GAP-n: …")`. The run stays green, the gap is
  visible in every report, and when someone fixes it Playwright reports *"Expected to fail, but
  passed"*. That forces the marker to be removed, and the test becomes a regression guard.
- **Re-runnable rate-limit tests.** The limiter keeps state between runs, so the rate-limit
  spec:
  - uses its own key, so it never throttles the other tests;
  - fires one burst of 30 requests in `beforeAll` and shares the result;
  - only asserts the set `{200, 429}`, rather than an exact sequence that depends on worker
    scheduling;
  - skips the "never exceeds the limit" check if the previous run's one-minute window is still
    open.

### Layout

```
docker-compose.yml                 LibreTranslate v1.10.0, pinned, production-like config
docker-compose.shared-limits.yml   Override: Redis-backed limiter (demonstrates the GAP-3 fix)
docker/Dockerfile.ci               Image with models pre-baked, for CI
.github/workflows/ci.yml           PR pipeline using the pre-baked image
scripts/create-api-keys.mjs        Creates throwaway tenant keys and writes .env
playwright.config.ts
tests/
  support/env.ts                   Typed access to environment variables
  support/schemas.ts               zod contracts + expectJson(response, status, schema)
  support/fixtures.ts              `lt` fixture: a small typed client for the API
  support/global-setup.ts          Readiness and model warm-up gate
  contract.spec.ts                 @smoke: health, settings, languages, translate, detect
  api-keys.spec.ts                 Key enforcement: missing, invalid, valid, Origin bypass, header
  payload-boundaries.spec.ts       Char limit, code points, batch limit, required fields, bad types
  rate-limit.spec.ts               Per-tenant throttling, tenant isolation, limit leak, Retry-After
```

### Coverage

| Area | What is asserted |
|---|---|
| Contract (`@smoke`) | `/health` is `{"status":"ok"}`; `/frontend/settings` shows keys are required and a positive char limit; `/languages` offers en→es; `/translate` and `/detect` responses match their schemas; `source=auto` adds `detectedLanguage`. |
| API keys | Missing key → `400`; unknown key → `403 Invalid API key`; `/detect` is protected the same way; a valid key works with JSON and with form-encoded bodies, and in the URL query string of a form request (on a JSON request the server ignores a key in the URL). Known gaps: GAP-1 (Origin bypass) and GAP-2 (no header-based key). |
| Payload boundaries | Exactly `charLimit` → `200` and `charLimit + 1` → `400`, also with 4-byte emoji, which proves code points are counted rather than UTF-16 units; batch at limit → `200` with one result per item; batch over limit → `400`; the char limit applies per batch item; missing `q`/`source`/`target`, unsupported language, unsupported format, malformed JSON and non-object JSON → `400` with a JSON error body. Known defects: DEFECT-1 and DEFECT-2 (`500` on bad types). |
| Rate limits | A tenant over its limit gets `429` with a `Slowdown:` JSON error; another tenant is not affected. Known gaps: GAP-3 (more successes than the limit) and GAP-4 (no `Retry-After`). |

Deliberately out of scope for the time box: file translation (disabled), the web UI, suggestion
endpoints, and translation quality.

---

## Architectural brief

### 1. Production deployment: Kubernetes, multiple replicas behind a load balancer

LibreTranslate was built as a single-node service. Running N replicas behind a load balancer
breaks several of its in-process assumptions.

| Concern | Risk / failure mode | Safeguard |
|---|---|---|
| **Rate-limit state** | Counters are per gunicorn worker (`memory://`). Each pod runs 4 workers, so a "3/min" tenant gets about 12/min per pod and ×N across replicas. Workers restart after 250 requests (`--max-requests 250`), which silently resets their counters. Measured locally: 9–12 successes for a limit of 3. | Set `LT_REQ_LIMIT_STORAGE=redis://…` (HA Redis or Memorystore/ElastiCache) so every worker and pod shares one moving window. Verified here with `docker-compose.shared-limits.yml`: **3 of 30** succeeded. Also enforce a coarse per-tenant limit at the ingress/API gateway, as defence in depth and so traffic is shed before it reaches CPU-heavy pods. |
| **Other shared state** | Flood/ban counters, key-secret rotation and the scheduler also live in process memory, and every replica runs its own scheduler. | Set `LT_SHARED_STORAGE=redis://…`; run exactly one primary and mark the other replicas `--secondary` so background jobs do not run N times. |
| **API-key enforcement** | The key DB is a **SQLite file per pod**. Keys added on one pod do not exist on the others, so tenants see random `403`s depending on routing, and a shared RWX volume with SQLite risks lock contention and corruption. The Origin exemption (GAP-1) is a bypass for any non-browser client. | Use one source of truth: `LT_API_KEYS_REMOTE` pointing at a key service, or a read-only key DB baked or synced as a ConfigMap/Secret with a controlled rollout. Do not use `LT_REQUIRE_API_KEY_ORIGIN` for an internal gateway; terminate authentication at the gateway (OIDC/mTLS) and pass a tenant identity downstream. Keep keys out of bodies and URLs (GAP-2) and scrub `api_key` in log and APM pipelines. |
| **Model initialisation** | A cold pod downloads models at start-up (GBs for all languages): slow scale-out, egress dependency on the model index, and a health check that reports healthy while booting, so the LB sends traffic to pods that cannot translate. | Bake models into a versioned image (as in `docker/Dockerfile.ci`) or mount a pre-populated read-only PVC. Gate traffic with a **readiness probe that performs a real translation**, and give slow starts a `startupProbe` rather than a long liveness delay. Pin `LT_LOAD_ONLY` to the languages each deployment serves. |
| **Request routing** | Behind a load balancer every anonymous client has the LB's IP, so IP-based limits throttle everyone together. With `LT_TRUST_FORWARDED_FOR`, a client can spoof `X-Forwarded-For` to dodge limits unless only the ingress can set it. Long translations exceed LB idle timeouts while gunicorn's own `--timeout 2400` (40 min) keeps the worker busy. | Require a key on every request, so limits are keyed by tenant rather than IP. Enable `LT_TRUST_FORWARDED_FOR` only when the ingress overwrites the header. Align timeouts (client < LB < gunicorn) and cap request cost with `LT_CHAR_LIMIT`, `LT_BATCH_LIMIT` and `LT_REQ_TIME_COST`. Use least-connections routing, because request cost varies widely. |
| **Resource contention** | Every worker loads its own copy of the models (about 120 MB each for one pair here; far more with many languages), so memory grows with workers × languages, and OOM kills show up as 502s and 500s. Inference is CPU-bound, so a noisy tenant with large batches starves the others. A worker restart after 250 requests reloads models, causing latency spikes. | Set requests equal to limits (Guaranteed QoS) sized from load tests. Tune `LT_THREADS` to the CPU limit. Use an HPA on CPU or in-flight requests with `minReplicas` ≥ 2, a PodDisruptionBudget, and anti-affinity across nodes. Run per-tenant quotas at the gateway, and consider separate deployments (bulkheads) for batch-heavy tenants. |

### 2. Testability: the one app-code change

**Add a pluggable translation backend, with a deterministic fake selected by configuration**
(for example `LT_TRANSLATION_BACKEND=fake`), behind the interface the HTTP layer already calls
into Argos Translate.

- **Speed.** PR builds and local runs no longer need models, so start-up drops from minutes to
  under a second, with no egress and a much smaller image.
- **Determinism.** The fake returns predictable output (for example `"[es] Hello"`), so tests
  can assert batch ordering, alternatives and auto-detection exactly, which is impossible with a
  neural model.
- **Fault injection.** The fake can sleep, raise or exhaust memory on demand (for example when
  `q` contains a marker). That makes it possible to test the paths behind production 500s
  (backend exceptions, timeouts, worker death) and to check that the API returns a clean error
  envelope instead of a stack trace.

The black-box suite does not change. It runs against the fake in PR builds and against real
models nightly and before release. (Runner-up: exposing the effective batch, request and
storage limits in `/frontend/settings`, so tests and operators can discover them rather than
configure them twice.)

### 3. CI/CD: removing the model download from PR builds

1. **Pre-bake the models into an image** (implemented): `docker/Dockerfile.ci` extends the
   pinned base image and runs `install_models.py --load_only_lang_codes en,es` at build time.
   The tag encodes its inputs (`en-es-v1.10.0`), so it is rebuilt only when the LibreTranslate
   version or language set changes, or nightly to pick up model updates. Everything else just
   pulls it.
   - Measured: the build takes 55 s once. Cold start goes from **39 s to 6 s** for en/es, and
     the saving grows to several minutes for a full language set.
   - Replaying the workflow steps locally against a fresh container from this image: **32 passed
     in 4.3 s**.
2. `.github/workflows/ci.yml` shows the pipeline:
   - Job 1 builds and pushes the image to GHCR only if that tag is missing (or on the nightly
     schedule).
   - Job 2 starts it with `docker run`, creates throwaway keys with `ltmanage` (masked in logs),
     runs `pnpm typecheck` and `pnpm test`, dumps `docker logs` on failure and uploads the HTML
     report.
3. Keep the readiness gate (global setup) as a safety net, so a missing model shows up as a
   clear setup error rather than 30 timeouts.
4. Combined with the testability change, PRs run against the fake backend and need no models
   at all; real models run nightly.
5. Fallback without a registry: cache the models directory with `actions/cache`, keyed on the
   version plus the language list. This is less reliable, because of the 10 GB cache limit,
   eviction and restore time.

### 4. Production troubleshooting: intermittent 500s while CI is green

A green CI means the code is correct for the inputs and the environment that CI uses. Intermittent
500s in production usually come from **input, load or environment differences**. Check in this
order:

1. **Where the 500 is generated.** In ingress or LB logs, a 502/503/504 or an upstream reset
   means a pod or worker died or timed out. A 500 with a JSON `{"error": …}` body is generated
   by the app. This one distinction halves the search space.
2. **Which pods, and when.** Break the 5xx rate down by pod, node and app version. A single pod
   suggests a bad node, a bad volume or config drift (for example a different key DB, missing
   models, or a pod on the old version during a rollout).
3. **Pod health events.** `kubectl get events` and `describe pod`: OOMKilled, restarts, liveness
   failures, CPU throttling (`container_cpu_cfs_throttled_periods_total`) and memory against its
   limit. Model memory scales with workers × languages, so OOM is the most likely cause.
4. **Application logs and traces around the errors.** Gunicorn `WORKER TIMEOUT` or
   `Booting worker` lines show worker recycling (`--max-requests 250`) and the model reloads
   that follow. Python tracebacks show the failing code. Correlate by request ID (add one at the
   gateway if there is none).
5. **The request shape of failing calls.** Which tenant, language pair, payload size, batch
   size, and field types. Known 500 triggers from this suite are a non-numeric `alternatives`
   and a non-string `q` (DEFECT-1 and DEFECT-2): one tenant's buggy client can produce
   "intermittent" 500s. Log `api_key` hashes, never the keys.
6. **Dependencies and saturation.** Redis latency or errors (if the limiter uses it), key-DB
   locks or remote key-service errors, in-flight requests per worker, and p99 latency.
   `LT_METRICS=true` exposes Prometheus metrics on `/metrics` (protect it with
   `LT_METRICS_AUTH_TOKEN`).

Then close the loop: add the failing request shape as a test in this suite (as DEFECT-1 and
DEFECT-2 were), and add a load or soak test (for example k6 with large batches across several
tenants) that CI currently does not run.

---

## Execution proof

Final run against the local instance from `docker-compose.yml` (Windows 11, Docker Desktop,
Node 24, `pnpm test`). `x` marks a known gap that failed as expected; `ok` marks a test that
passed.

```text
> libretranslate-qe-assignment@1.0.0 typecheck C:\Users\sandeep.vaidya\libretranslate-qe-assignment
> tsc --noEmit

> libretranslate-qe-assignment@1.0.0 test C:\Users\sandeep.vaidya\libretranslate-qe-assignment
> playwright test

LibreTranslate at http://localhost:5000 is ready (0.1s).

Running 33 tests using 2 workers

  ok  1 tests\contract.spec.ts:12:3 › API contract › GET /health reports ok @smoke (42ms)
  ok  3 tests\contract.spec.ts:16:3 › API contract › GET /frontend/settings shows API keys are enforced and text is limited @smoke (25ms)
  ok  4 tests\contract.spec.ts:23:3 › API contract › GET /languages offers the en to es pair @smoke (14ms)
  ok  2 tests\api-keys.spec.ts:8:3 › API key enforcement › rejects a request without an API key (81ms)
  ok  5 tests\contract.spec.ts:29:3 › API contract › POST /translate returns translated text @smoke (457ms)
  ok  6 tests\api-keys.spec.ts:13:3 › API key enforcement › rejects an unknown API key with 403 (457ms)
  ok  8 tests\api-keys.spec.ts:22:3 › API key enforcement › protects /detect with the same key check (16ms)
  ok  9 tests\api-keys.spec.ts:26:3 › API key enforcement › accepts a valid API key in a JSON body (45ms)
  ok 10 tests\api-keys.spec.ts:30:3 › API key enforcement › accepts a valid API key in a form-encoded body (18ms)
  ok 11 tests\api-keys.spec.ts:34:3 › API key enforcement › accepts a valid API key in the URL query string of a form request (14ms)
  x  12 tests\api-keys.spec.ts:39:3 › API key enforcement › still requires a key when the client sends the exempt Origin header (14ms)
  x  13 tests\api-keys.spec.ts:52:3 › API key enforcement › accepts the API key in an Authorization header (12ms)
  ok 14 tests\payload-boundaries.spec.ts:11:3 › Payload boundaries › accepts text exactly at the character limit (981ms)
  ok 15 tests\payload-boundaries.spec.ts:20:3 › Payload boundaries › rejects text one character over the limit (33ms)
  ok 16 tests\payload-boundaries.spec.ts:30:3 › Payload boundaries › counts Unicode code points, not UTF-16 units, against the limit (40ms)
  ok 17 tests\payload-boundaries.spec.ts:42:3 › Payload boundaries › accepts a batch at the batch limit and returns one result per item (152ms)
  ok 18 tests\payload-boundaries.spec.ts:53:3 › Payload boundaries › rejects a batch one item over the batch limit (34ms)
  ok 19 tests\payload-boundaries.spec.ts:59:3 › Payload boundaries › applies the character limit per batch item, not per request (21ms)
  ok 20 tests\payload-boundaries.spec.ts:71:5 › Payload boundaries › rejects a request missing the q parameter (14ms)
  ok 21 tests\payload-boundaries.spec.ts:71:5 › Payload boundaries › rejects a request missing the source parameter (12ms)
  ok 22 tests\payload-boundaries.spec.ts:71:5 › Payload boundaries › rejects a request missing the target parameter (153ms)
  ok 23 tests\payload-boundaries.spec.ts:79:3 › Payload boundaries › rejects an unsupported target language (239ms)
  ok 24 tests\payload-boundaries.spec.ts:88:3 › Payload boundaries › rejects an unsupported text format (12ms)
  ok 25 tests\payload-boundaries.spec.ts:96:3 › Payload boundaries › rejects malformed JSON with a JSON error body (10ms)
  ok 26 tests\payload-boundaries.spec.ts:100:3 › Payload boundaries › rejects a JSON body that is not an object (14ms)
  x  27 tests\payload-boundaries.spec.ts:105:3 › Payload boundaries › rejects a non-numeric alternatives value with 400 (22ms)
  x  28 tests\payload-boundaries.spec.ts:114:3 › Payload boundaries › rejects a non-string q value with 400 (12ms)
  ok  7 tests\contract.spec.ts:40:3 › API contract › POST /translate with source=auto reports the detected language @smoke (2.8s)
  ok 30 tests\contract.spec.ts:49:3 › API contract › POST /detect returns language candidates with confidence @smoke (1.1s)
  ok 29 tests\rate-limit.spec.ts:36:3 › Per-tenant rate limiting › throttles a tenant that exceeds its per-minute limit with 429 (2ms)
  ok 31 tests\rate-limit.spec.ts:44:3 › Per-tenant rate limiting › does not throttle another tenant when one tenant is limited (14ms)
Rate-limit burst: 12/30 succeeded with a limit of 3: 200 200 200 429 429 429 200 200 200 429 429 429 429 200 200 429 200 200 200 200 429 429 429 429 429 429 429 429 429 429
  x  32 tests\rate-limit.spec.ts:48:3 › Per-tenant rate limiting › never allows more successful requests than the tenant's limit (1ms)
  x  33 tests\rate-limit.spec.ts:62:3 › Per-tenant rate limiting › tells throttled clients when to retry (0ms)

  33 passed (7.0s)
```

GAP-3 fix check, using the Redis-backed limiter
(`docker compose -f docker-compose.yml -f docker-compose.shared-limits.yml up -d --wait`, then
`pnpm test tests/rate-limit.spec.ts`). The known-gap marker reports that the gap is closed:

```text
Rate-limit burst: 3/30 succeeded with a limit of 3: 200 200 200 429 429 429 429 429 429 429 429 429 429 429 429 429 429 429 429 429 429 429 429 429 429 429 429 429 429 429
  ok 3 tests\rate-limit.spec.ts:48:3 › Per-tenant rate limiting › never allows more successful requests than the tenant's limit (2ms)
    Expected to fail, but passed.
```

---

## Use of AI

An AI coding assistant (Cursor agent) was used to read the LibreTranslate source, scaffold the
project and draft the brief. Every assertion was first confirmed with manual `curl` probes
against the running container, and every number in this README (timings, burst results, memory
per worker) comes from commands run on this machine. The chat session is linked in the
submission email.
