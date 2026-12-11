/**
 * Real-browser check that IMAdventist works, or says plainly what is blocked, in privacy browsers (#1445, rules T2 and P1).
 *
 * Drives Chromium, Firefox and WebKit (Playwright) through the key journeys with EasyList/EasyPrivacy-style request
 * blocking (`scripts/support/privacy-block-lists.ts`), in three modes: control (nothing blocked), shields (what Brave
 * Shields and Avast block) and strict (the same, plus third-party iframes and cookies refused and site storage
 * blocked). Journeys:
 *
 *  - sign-in with the emailed code (a club role without two-step sign-in);
 *  - club director pages, including the roster;
 *  - public registration with a promo code and card, ending on the card form (or its fallback message);
 *  - the same registration while the page's own price preview throws: the page says the total is calculated on submit,
 *    and the recorded total and the card amount are still the server's numbers (rule P1);
 *  - the calendar embed on another site, with no third-party cookies and no third-party storage;
 *  - the Cloudflare Security check blocked, on a second app that has Turnstile keys (optional).
 *
 * Every journey asserts the page works or shows its fallback message, and that no uncaught error reached the page.
 *
 * LOCAL USE ONLY. It writes synthetic rows (every id starts with "pbx") and mints a session that skips the second
 * factor, so it refuses to run with NODE_ENV=production, or with a database or URL that is not on this machine.
 *
 * Setup (the app must run with a fictitious Square sandbox config so the card form is offered, and with the embed host
 * allowed to frame the calendar; see .github/workflows/browser-privacy.yml and docs/PRIVACY-BROWSERS.md):
 *   npm i --no-save playwright@1.63.0 && npx playwright install --with-deps chromium firefox webkit
 *
 *   PRIVACY_BASE_URL=http://localhost:3001 npm run test:privacy-browsers
 *
 * Environment:
 *   PRIVACY_BASE_URL            default http://localhost:3000
 *   PRIVACY_TURNSTILE_BASE_URL  a second app with TURNSTILE_SITE_KEY and TURNSTILE_SECRET_KEY set; Security check journeys run only with it
 *   PRIVACY_BROWSERS            comma list, default chromium,firefox,webkit
 *   PRIVACY_MODES               comma list, default control,shields,strict
 *   PRIVACY_ONLY                run journeys whose name contains this text
 *   PRIVACY_EMBED_HOST_PORT     default 3999 (the app's EMBED_ALLOWED_ORIGINS must allow http://127.0.0.1:<port>)
 *   PRIVACY_KEEP                set to 1 to keep the synthetic rows
 */
import { serverCookieScope, serverCookieSecure } from "./support/server-session-cookie";
import { applySetCookieHeader, HOST_COOKIE_PREFIX, mergeCookieHeader } from "./support/webkit-session-cookies";
import { createServer, type Server } from "node:http";
import { randomBytes } from "node:crypto";
import { loadEnvConfig } from "@next/env";
import { PrismaClient } from "@prisma/client";
import { processingFeeForSubtotal } from "@/modules/forms/definition";
import { assertLocalDatabase, assertLocalUrl } from "./support/local-only-guard";
import { BLOCK_FILTERS, PREVIEW_FAILS_INIT_SCRIPT, STRICT_STORAGE_INIT_SCRIPT, blockedBy, type BlockMode } from "./support/privacy-block-lists";
import {
  cleanupPrivacyBrowsers,
  directorCookie,
  emails,
  eventSlug,
  expected,
  formSlug,
  ids,
  PASSWORD,
  planSignInCode,
  promoCode,
  seedPrivacyBrowsers,
} from "./support/privacy-browsers-seed";

/* eslint-disable @typescript-eslint/no-explicit-any */
loadEnvConfig(process.cwd());

// Structural stand-ins: playwright is installed on demand, not a dependency.
type Page = any;
type Context = any;
type Browser = any;

const baseUrl = (process.env.PRIVACY_BASE_URL ?? "http://localhost:3000").replace(/\/$/, "");
const turnstileUrl = process.env.PRIVACY_TURNSTILE_BASE_URL?.replace(/\/$/, "") ?? null;
const browserNames = (process.env.PRIVACY_BROWSERS ?? "chromium,firefox,webkit").split(",").map((value) => value.trim()).filter(Boolean);
const modes = (process.env.PRIVACY_MODES ?? "control,shields,strict").split(",").map((value) => value.trim()).filter(Boolean) as BlockMode[];
const only = process.env.PRIVACY_ONLY;
const embedHostPort = Number(process.env.PRIVACY_EMBED_HOST_PORT ?? 3999);
const timeout = 30_000;

const prisma = new PrismaClient();

const dollars = (cents: number) => `$${(cents / 100).toFixed(2)}`;
/** What a registration with the seeded form costs on the server: $50.00 ticket + 2 shirts at $15.00, 10% off (`expected`). */
const SERVER_RECORDED_TOTAL = dollars(expected.totalPayLaterCents);
/** That subtotal plus the card fee the form's own rate makes of it (2.9% + 30 cents, passed to the registrant), by the shared fee function. */
const SERVER_CARD_CHARGE = dollars(expected.totalPayLaterCents + processingFeeForSubtotal(
  { enabled: true, currency: "USD", paymentMethodFieldKey: "payment_method", cardOptionValue: "Credit / debit card", percentageBasisPoints: 290, fixedFeeCents: 30, passFeeToRegistrant: true },
  expected.totalPayLaterCents,
));

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

type Tracker = { pageErrors: string[]; blocked: Set<string>; blockedUrls: string[]; thirdPartyFramesBlocked: number };

function hostOf(url: string) {
  try {
    return new URL(url).host;
  } catch {
    return "";
  }
}

/**
 * WebKit (Playwright's build) refuses Secure and `__Host-` cookies on http://localhost, which is how this check runs the
 * production build, and production reads only the `__Host-` names. So for WebKit the app's session cookies stay out of
 * the browser's cookie jar: each context keeps them in a Map (name to value), filled from the `Set-Cookie` headers of
 * the app's responses (an empty value or Max-Age=0 removes one) and from the cookies a journey adds through
 * `addSessionCookies`. A route handler then adds the Map to the `Cookie` header of every request to the app's origin
 * and hands the request on with `route.fallback`, so the request blocking routes still apply. Other browsers use their
 * own cookie jar as before. A real WebKit on https keeps the cookie as written.
 */
function trackWebkitCookies(context: Context) {
  const jar = new Map<string, string>();
  context.on("response", async (response: any) => {
    try {
      if (!response.url().startsWith(baseUrl)) return;
      applySetCookieHeader(jar, (await response.allHeaders())["set-cookie"]);
    } catch {
      // The context closed while a response was still arriving.
    }
  });
  const route = async (route: any) => {
    try {
      const request = route.request();
      const headers = { ...request.headers() };
      if (request.url().startsWith(baseUrl) && jar.size > 0) headers.cookie = mergeCookieHeader(headers.cookie, jar);
      await route.fallback({ headers });
    } catch {
      await route.abort().catch(() => undefined);
    }
  };
  return { jar, route };
}

/** Adds cookies the journey minted. For WebKit the `__Host-` ones go to the context's Map (see `trackWebkitCookies`), everything else to the cookie jar. */
async function addSessionCookies(context: Context, cookies: Array<{ name: string; value: string; expires?: number }>) {
  const jar: Map<string, string> | undefined = context.__webkitCookieJar;
  const rest = [];
  for (const cookie of cookies) {
    if (jar && cookie.name.startsWith(HOST_COOKIE_PREFIX)) jar.set(cookie.name, cookie.value);
    else rest.push({ name: cookie.name, value: cookie.value, ...serverCookieScope(baseUrl), httpOnly: true, secure: serverCookieSecure(), expires: cookie.expires });
  }
  if (rest.length > 0) await context.addCookies(rest);
}

async function newContext(browser: Browser, mode: BlockMode, tracker: Tracker, browserName: string, options: { allowFrameFrom?: string[] } = {}): Promise<Context> {
  const context = await browser.newContext({ viewport: { width: 1100, height: 900 }, locale: "en-US" });
  context.setDefaultTimeout(timeout);
  if (mode === "strict") await context.addInitScript(STRICT_STORAGE_INIT_SCRIPT);
  if (mode !== "control") {
    await context.route("**/*", async (route: any) => {
      try {
        await handleRoute(route);
      } catch {
        // The page or context went away while this request was in flight (a journey ended): nothing left to answer.
        await route.abort().catch(() => undefined);
      }
    });
  }
  if (browserName === "webkit") {
    // Registered last, so it runs first and falls back to the blocking route above.
    const webkit = trackWebkitCookies(context);
    context.__webkitCookieJar = webkit.jar;
    await context.route("**/*", webkit.route);
  }
  return context;

  async function handleRoute(route: any) {
    {
      const request = route.request();
      const url: string = request.url();
      const filter = blockedBy(url);
      if (filter) {
        tracker.blocked.add(filter.name);
        tracker.blockedUrls.push(url);
        return route.abort("blockedbyclient");
      }
      if (mode === "strict") {
        const topUrl: string = request.frame()?.page().mainFrame().url() ?? "";
        const thirdParty = topUrl !== "" && topUrl !== "about:blank" && hostOf(topUrl) !== hostOf(url);
        if (request.resourceType() === "document" && request.frame()?.parentFrame() && thirdParty && !(options.allowFrameFrom ?? []).includes(hostOf(url))) {
          tracker.thirdPartyFramesBlocked += 1;
          return route.abort("blockedbyclient");
        }
        if (thirdParty) {
          // Third-party cookies: none go out and none come back.
          const headers = { ...request.headers() };
          delete headers.cookie;
          const response = await route.fetch({ headers });
          const responseHeaders = { ...response.headers() };
          delete responseHeaders["set-cookie"];
          return route.fulfill({ response, headers: responseHeaders });
        }
      }
      return route.continue();
    }
  }
}

/** Stops the routes first: a handler that is still fetching when the context closes would reject with nobody to catch it. */
async function closeContext(context: Context) {
  await context.unrouteAll({ behavior: "ignoreErrors" }).catch(() => undefined);
  await context.close().catch(() => undefined);
}

function watch(page: Page, tracker: Tracker) {
  page.on("pageerror", (error: Error) => tracker.pageErrors.push(error.message));
}

/**
 * Errors that are not ours to fix and that a check must not fail on: Square's own script refuses the fictitious
 * application id this check configures ("initializing the payment method"), and a price preview that is made to throw
 * on the client alone makes React note a hydration difference against the server's HTML (the real failure, a script
 * that breaks on the visitor's side, is exactly that).
 */
const TOLERATED_ERRORS = [
  /initializing the payment method/i,
  // WebKit reports a Next prefetch that was cancelled because the page moved on as an unhandled rejection.
  /_rsc=.*due to access control checks/i,
];

function noUncaughtErrors(tracker: Tracker, tolerated: RegExp[] = []) {
  const unexpected = tracker.pageErrors.filter((message) => ![...TOLERATED_ERRORS, ...tolerated].some((pattern) => pattern.test(message)));
  assert(unexpected.length === 0, `An uncaught error reached the page: ${unexpected.join(" | ")}`);
}

async function noErrorScreen(page: Page) {
  const shown = await page.getByText("Something went wrong", { exact: false }).count();
  assert(shown === 0, `The page showed its "Something went wrong" error screen at ${page.url()}.`);
}

/** Only the limits these journeys hit (sign-in and its code, registration, promo quotes, password reset), not every bucket. */
const RATE_LIMIT_POLICIES = ["attendee.sign-in", "attendee.sign-in-code", "attendee.password-reset", "public.registration.", "public.promo-quote.", "registration.code-access"];

async function clearRateLimits() {
  await prisma.rateLimitBucket.deleteMany({ where: { OR: RATE_LIMIT_POLICIES.map((policy) => ({ policy: { startsWith: policy } })) } });
}

// ---- Journeys ---------------------------------------------------------------------------------------------------

type Journey = {
  name: string;
  /** Needs the second app with Turnstile keys. */
  turnstile?: boolean;
  run: (ctx: { browser: Browser; mode: BlockMode; tracker: Tracker; browserName: string }) => Promise<void>;
};

async function signInWithEmailCode({ browser, mode, tracker, browserName }: Parameters<Journey["run"]>[0]) {
  await clearRateLimits();
  const context = await newContext(browser, mode, tracker, browserName);
  try {
    const page: Page = await context.newPage();
    watch(page, tracker);
    await page.goto(`${baseUrl}/sign-in`);
    // A click before React has attached the form's submit handler does nothing (a slow WebKit run timed out here): wait
    // until the form itself has hydrated, then sign in.
    await page.waitForFunction(() => {
      const form = document.getElementById("sign-in-password")?.closest("form");
      return Boolean(form) && Object.keys(form as object).some((key) => key.startsWith("__reactProps$"));
    }, undefined, { timeout: 20_000 });
    await page.getByLabel("Email address").fill(emails.code);
    await page.getByLabel("Password", { exact: true }).fill(PASSWORD);
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
    await page.waitForURL(/\/account\/sign-in\/code/);
    await page.getByRole("heading", { name: "Check your email" }).waitFor();
    // The real code is minted when the email is delivered, which this check never does: make one known instead.
    const code = await planSignInCode(prisma, ids.codeAccount);
    await page.getByLabel("Sign-in code").fill(code);
    // A whole code submits itself; if this browser did not, submit the form.
    const left = (url: URL) => !url.pathname.startsWith("/account/sign-in");
    await page.waitForURL(left, { timeout: 4000 }).catch(async () => {
      await page.getByLabel("Sign-in code").press("Enter");
      await page.waitForURL(left);
    });
    await noErrorScreen(page);
    assert(page.url().startsWith(`${baseUrl}/account`), `After the code, expected the account area, got ${page.url()}`);
    noUncaughtErrors(tracker);
  } finally {
    await closeContext(context);
  }
}

async function clubDirectorPages({ browser, mode, tracker, browserName }: Parameters<Journey["run"]>[0]) {
  const context = await newContext(browser, mode, tracker, browserName);
  try {
    const cookie = await directorCookie();
    await addSessionCookies(context, [cookie]);
    const page: Page = await context.newPage();
    watch(page, tracker);
    await page.goto(`${baseUrl}/account/clubs`);
    await page.getByText("Pbx Eagles Club").first().waitFor();
    await page.goto(`${baseUrl}/account/clubs/${ids.club}/roster`);
    // The Members section starts closed; opening it writes the choice to localStorage, which strict mode refuses.
    // The section must still open.
    await page.getByRole("button", { name: /^Members/ }).or(page.locator("summary", { hasText: /^Members/ })).first().click();
    for (const name of ["Pathy0", "Pathy1", "Pathy2"]) {
      await page.getByText(name).first().waitFor();
    }
    await noErrorScreen(page);
    await page.goto(`${baseUrl}/account/clubs/${ids.club}`);
    await noErrorScreen(page);
    noUncaughtErrors(tracker);
  } finally {
    await closeContext(context);
  }
}

async function fillRegistration(page: Page, email: string, options: { expectPreview: boolean }) {
  await page.goto(`${baseUrl}/register/${eventSlug}/${formSlug}`);
  // Hydration must finish before anything is typed, or React starts the form over under the typing.
  await page.waitForLoadState("networkidle");
  await page.getByLabel("First name").fill("Test");
  await page.getByLabel("Last name").fill("Person");
  await page.getByLabel("Email").fill(email);
  await page.getByRole("button", { name: "Continue" }).click();
  await page.getByLabel("Standard").check();
  await page.getByLabel("Shirts").fill("2");
  await page.getByLabel("Promo code").fill(promoCode.toLowerCase());
  await page.getByLabel("Credit / debit card").check();
  await page.getByRole("button", { name: "Apply" }).click();
  const summary = page.locator(".public-registration-summary");
  if (options.expectPreview) {
    // The preview comes from the shared function: with a promo code and card it shows the discount and fee.
    await summary.getByText("Discounted subtotal").waitFor();
    assert((await summary.innerText()).includes("$72.00"), "The preview did not show the discounted subtotal.");
  } else {
    // The preview threw: the page must say so, and never show a made-up total.
    await summary.getByTestId("preview-unavailable").waitFor();
    const text = await summary.innerText();
    assert(/calculated when you submit/i.test(text), `The page did not say the total is calculated on submit: ${text}`);
    assert(!/Total\s*\$/.test(text), `A total was shown although the preview failed: ${text}`);
  }
}

async function registerAndCheckServerNumbers(page: Page, email: string) {
  await page.getByRole("button", { name: "Submit registration" }).first().click();
  await page.getByText("Registration received").first().waitFor();
  const body = await page.locator("main, body").first().innerText();
  const recorded = /Total recorded\s*\n?\s*(\$[\d,.]+)/.exec(body)?.[1];
  assert(recorded === SERVER_RECORDED_TOTAL, `The confirmation showed ${recorded ?? "no total"}, expected the server's ${SERVER_RECORDED_TOTAL}.`);
  // The stored amount, read from the database: the server's number, not anything the page computed.
  const registration = await prisma.registration.findFirst({
    where: { eventId: ids.event, contactSnapshot: { path: ["email"], equals: email } },
    select: { id: true, totalAmount: true },
  });
  assert(registration, "The registration was not stored.");
  assert(Math.round(Number(registration.totalAmount) * 100) === expected.totalPayLaterCents, `Stored total was ${registration.totalAmount}, expected 72.00.`);
  const attempts = await prisma.paymentAttempt.count({ where: { registrationId: registration.id } });
  assert(attempts === 0, "A payment attempt exists although no card was submitted.");
  return page.getByRole("link", { name: "Continue to secure card payment" });
}

async function paymentStep(page: Page, link: any, mode: BlockMode) {
  await link.click();
  // The charge is the server's: the balance plus the card fee from the form's own rate.
  await page.getByText(`Pay ${SERVER_CARD_CHARGE} securely with Square`).waitFor();
  const failure = page.getByTestId("square-load-failed");
  const cardFrame = page.locator(".public-square-card-frame iframe");
  if (mode === "control") {
    // Unblocked, the card form loads; with no route to Square (or fictitious ids) it must show the fallback instead of nothing.
    await Promise.race([failure.waitFor({ timeout: 25_000 }), cardFrame.first().waitFor({ timeout: 25_000 })]);
    return;
  }
  try {
    await failure.waitFor({ timeout: 15_000 });
  } catch (error) {
    if (process.env.PRIVACY_DEBUG) console.log((await page.locator("body").innerText()).slice(-900));
    throw error;
  }
  const text = await failure.innerText();
  assert(/could not load/i.test(text) && /Try again/.test(text), `The card-form fallback message was unclear: ${text}`);
  assert(/Pay later|contact the event team/i.test(text), `The fallback did not name another way to pay: ${text}`);
  await failure.getByRole("button", { name: "Try again" }).click();
  await failure.waitFor();
}

async function publicRegistration({ browser, mode, tracker, browserName }: Parameters<Journey["run"]>[0]) {
  await clearRateLimits();
  const context = await newContext(browser, mode, tracker, browserName);
  try {
    const page: Page = await context.newPage();
    watch(page, tracker);
    const email = `pbx.reg.${randomBytes(4).toString("hex")}@example.test`;
    await fillRegistration(page, email, { expectPreview: true });
    const link = await registerAndCheckServerNumbers(page, email);
    await paymentStep(page, link, mode);
    await noErrorScreen(page);
    noUncaughtErrors(tracker);
  } finally {
    await closeContext(context);
  }
}

async function publicRegistrationPreviewFails({ browser, mode, tracker, browserName }: Parameters<Journey["run"]>[0]) {
  await clearRateLimits();
  const context = await newContext(browser, mode, tracker, browserName);
  try {
    await context.addInitScript(PREVIEW_FAILS_INIT_SCRIPT);
    const page: Page = await context.newPage();
    // The injected failure is caught by the page (that is the point), so it is not an uncaught error; any other one is.
    watch(page, tracker);
    const email = `pbx.preview.${randomBytes(4).toString("hex")}@example.test`;
    await fillRegistration(page, email, { expectPreview: false });
    assert(await page.evaluate(() => (window as unknown as { __previewThrew?: boolean }).__previewThrew === true), "The injected failure never reached the page's price preview.");
    const link = await registerAndCheckServerNumbers(page, email);
    await paymentStep(page, link, mode);
    await noErrorScreen(page);
    noUncaughtErrors(tracker, [/Minified React error #(418|423|425)/, /hydrat/i]);
  } finally {
    await closeContext(context);
  }
}

/** Amount-like keys a tampering browser might add. The page itself sends none of them. */
const TAMPERED_AMOUNT_KEYS = ["total", "totalAmount", "totalCents", "subtotalCents", "amount", "amountCents", "price", "priceCents", "fee", "processingFeeCents", "discount", "discountAmountCents", "balanceCents"];

/**
 * Rule P1: with the page's price preview failing, the submit request is rewritten on the way out. The page sends only
 * `versionId`, `idempotencyKey`, `responses`, `website` (and `attendees`, `responsibleAdults`, `lodging` where used), never
 * a total. Request 1 carries amount keys at the top of the body: the server refuses it (400). Request 2 (the page's retry)
 * carries them inside `responses`: refused too (422, not a field on the form). Neither stores anything. Request 3 goes
 * out as the page built it. The recorded total, the stored total and the card amount must be the server's.
 */
/** After a refused submit: the page shows its error and offers the submit again (it also starts the next try on a new key). */
async function readyToRetry(page: Page) {
  await page.locator(".public-registration-error-summary").first().waitFor();
  const submit = page.getByRole("button", { name: "Submit registration" }).first();
  await submit.waitFor();
  for (let i = 0; i < 100 && !(await submit.isEnabled()); i += 1) await page.waitForTimeout(100);
  assert(await submit.isEnabled(), "The page did not offer the submit again after the refusal.");
}

async function publicRegistrationTamperedTotal({ browser, mode, tracker, browserName }: Parameters<Journey["run"]>[0]) {
  await clearRateLimits();
  const context = await newContext(browser, mode, tracker, browserName);
  try {
    await context.addInitScript(PREVIEW_FAILS_INIT_SCRIPT);
    const page: Page = await context.newPage();
    watch(page, tracker);
    const email = `pbx.tamper.${randomBytes(4).toString("hex")}@example.test`;
    // Plainly wrong values: a total of one cent, a negative discount.
    const fake = Object.fromEntries(TAMPERED_AMOUNT_KEYS.map((key) => [key, key.toLowerCase().includes("discount") ? -500 : key.toLowerCase().includes("cents") ? 1 : 0.01]));
    const sent: { status: number; keys: string[] }[] = [];
    await page.route(/\/api\/public\/events\/[^/]+\/forms\/[^/]+\/registrations$/, async (route: any) => {
      const request = route.request();
      if (request.method() !== "POST") return route.continue();
      const body = JSON.parse(request.postData() ?? "{}");
      const attempt = sent.length;
      const tampered = attempt === 0
        ? { ...body, ...fake }
        : attempt === 1 ? { ...body, responses: { ...body.responses, ...fake } } : body;
      const response = await route.fetch({ postData: JSON.stringify(tampered) });
      sent.push({ status: response.status(), keys: Object.keys(body) });
      return route.fulfill({ response });
    });
    await fillRegistration(page, email, { expectPreview: false });
    assert(await page.evaluate(() => (window as unknown as { __previewThrew?: boolean }).__previewThrew === true), "The injected failure never reached the page's price preview.");
    const stored = () => prisma.registration.count({ where: { eventId: ids.event, contactSnapshot: { path: ["email"], equals: email } } });

    await page.getByRole("button", { name: "Submit registration" }).first().click();
    for (let i = 0; i < 100 && sent.length < 1; i += 1) await page.waitForTimeout(100);
    assert(sent.length === 1, "The submit request was never sent.");
    assert(!sent[0].keys.some((key) => TAMPERED_AMOUNT_KEYS.includes(key)), `The page itself sent an amount key: ${sent[0].keys.join(", ")}`);
    assert(sent[0].status === 400, `A body with a total at the top was answered ${sent[0].status}, expected the refusal 400.`);
    assert((await stored()) === 0, "A registration was stored from a body carrying a tampered total.");
    await readyToRetry(page);

    // The page offers the submit again; the retry carries the amount keys inside the answers.
    await page.getByRole("button", { name: "Submit registration" }).first().click();
    for (let i = 0; i < 100 && sent.length < 2; i += 1) await page.waitForTimeout(100);
    const second = sent[1] as { status: number } | undefined;
    assert(second && second.status === 422, `Amount keys inside the answers were answered ${second?.status}, expected the refusal 422.`);
    assert((await stored()) === 0, "A registration was stored from answers carrying a tampered total.");
    await readyToRetry(page);

    // The third request is the page's own, sent unchanged: the server's numbers.
    await page.getByRole("button", { name: "Submit registration" }).first().click();
    try {
      await page.getByText("Registration received").first().waitFor({ timeout: 10_000 });
    } catch (error) {
      if (process.env.PRIVACY_DEBUG) console.log(JSON.stringify(sent), (await page.locator("body").innerText()).slice(-1200));
      throw error;
    }
    const text = await page.locator("main, body").first().innerText();
    const recorded = /Total recorded\s*\n?\s*(\$[\d,.]+)/.exec(text)?.[1];
    assert(recorded === SERVER_RECORDED_TOTAL, `With a tampered total the confirmation showed ${recorded ?? "no total"}, expected the server's ${SERVER_RECORDED_TOTAL}.`);
    const registration = await prisma.registration.findFirst({
      where: { eventId: ids.event, contactSnapshot: { path: ["email"], equals: email } },
      select: { totalAmount: true },
    });
    assert(registration, "The registration was not stored.");
    assert(Math.round(Number(registration.totalAmount) * 100) === expected.totalPayLaterCents, `Stored total was ${registration.totalAmount}, expected 72.00 although the request said otherwise.`);
    await paymentStep(page, page.getByRole("link", { name: "Continue to secure card payment" }), mode);
    await noErrorScreen(page);
    noUncaughtErrors(tracker, [/Minified React error #(418|423|425)/, /hydrat/i]);
  } finally {
    await closeContext(context);
  }
}

let embedServer: Server | null = null;
async function startEmbedHost() {
  if (embedServer) return;
  const embed = [
    '<iframe class="imsda-embed"',
    `        src="${baseUrl}/embed/calendar"`,
    '        title="Iowa-Missouri Conference upcoming events"',
    '        width="100%" height="480" style="border:0;display:block"></iframe>',
    `<script src="${baseUrl}/embed/embed-host.js" async></script>`,
  ].join("\n");
  embedServer = createServer((_request, response) => {
    response.setHeader("Content-Type", "text/html; charset=utf-8");
    response.end(`<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Host site</title></head><body><h1>Another website</h1>${embed}</body></html>`);
  });
  await new Promise<void>((resolve, reject) => {
    embedServer!.once("error", reject);
    embedServer!.listen(embedHostPort, "127.0.0.1", resolve);
  });
}

async function calendarEmbed({ browser, mode, tracker, browserName }: Parameters<Journey["run"]>[0]) {
  await startEmbedHost();
  const context = await newContext(browser, mode, tracker, browserName, { allowFrameFrom: [hostOf(baseUrl)] });
  try {
    const page: Page = await context.newPage();
    watch(page, tracker);
    await page.goto(`http://127.0.0.1:${embedHostPort}/`);
    const frame = page.frameLocator("iframe.imsda-embed");
    try {
      await frame.getByRole("heading", { name: "Upcoming events" }).waitFor();
    } catch (error) {
      throw new Error(`The calendar embed did not render. Start the app with EMBED_ALLOWED_ORIGINS="'self' http://127.0.0.1:${embedHostPort}" so this host may frame it. ${(error as Error).message}`);
    }
    noUncaughtErrors(tracker);
  } finally {
    await closeContext(context);
  }
}

async function eventPageWithoutAnalytics({ browser, mode, tracker, browserName }: Parameters<Journey["run"]>[0]) {
  const context = await newContext(browser, mode, tracker, browserName);
  try {
    const page: Page = await context.newPage();
    watch(page, tracker);
    await page.goto(`${baseUrl}/events/${eventSlug}`);
    await page.getByRole("heading", { name: "Pbx Privacy Weekend" }).first().waitFor();
    // Give the web-vitals beacon time to fire (and be blocked); nothing visible may change.
    await page.waitForTimeout(1500);
    await noErrorScreen(page);
    noUncaughtErrors(tracker);
  } finally {
    await closeContext(context);
  }
}

async function securityCheckBlocked(path: string, { browser, mode, tracker, browserName }: Parameters<Journey["run"]>[0]) {
  assert(turnstileUrl, "PRIVACY_TURNSTILE_BASE_URL is not set.");
  await clearRateLimits();
  const context = await newContext(browser, mode, tracker, browserName);
  try {
    const page: Page = await context.newPage();
    watch(page, tracker);
    const signInPosts: string[] = [];
    page.on("request", (request: any) => {
      if (request.method() === "POST" && /\/api\/(attendee\/)?(sign-in|password-reset)/.test(request.url())) signInPosts.push(request.url());
    });
    await page.goto(`${turnstileUrl}${path}`);
    const group = page.getByTestId("security-check");
    await group.waitFor();
    if (mode === "control") {
      // Unblocked: the box loads (Cloudflare's test keys answer with a dummy token), or, with no route to Cloudflare, the
      // same plain message appears. Never an empty gap.
      await Promise.race([
        group.locator('input[name="cf-turnstile-response"]').waitFor({ state: "attached", timeout: 25_000 }),
        group.getByTestId("security-check-retry").waitFor({ timeout: 25_000 }),
      ]);
      noUncaughtErrors(tracker);
      return;
    }
    const retry = group.getByTestId("security-check-retry");
    await retry.waitFor();
    const text = await group.innerText();
    assert(/could not load/i.test(text) && /Try again/.test(text), `The Security check message was unclear: ${text}`);
    // #1480: the office contact and, on sign-in and reset, the emailed-code fallback are offered beside the message.
    assert(/Need help\?/.test(text) && /Email me a code instead/.test(text), `The Security check fallback was not offered: ${text}`);
    // Try again asks for the script again; blocked again, the message comes back. Nothing is skipped.
    await retry.click();
    await retry.waitFor();
    // No way around the check: Submit without a token sends nothing and says to finish the check.
    const email = page.getByLabel(/Email/).first();
    await email.fill(emails.code);
    const password = page.getByLabel("Password", { exact: true });
    if (await password.count()) await password.fill(PASSWORD);
    await page.getByRole("button", { name: /^(Sign in|Send|Email|Reset|Continue)/ }).last().click();
    // Blocked, Submit keeps the blocked message and Try again (never a dead end) and sends nothing.
    await retry.waitFor();
    assert(/could not load/i.test(await group.innerText()), "Submit replaced the blocked message.");
    assert(signInPosts.length === 0, `A request was sent without the Security check: ${signInPosts.join(", ")}`);
    noUncaughtErrors(tracker);
  } finally {
    await closeContext(context);
  }
}

const journeys: Journey[] = [
  { name: "sign-in with the emailed code", run: signInWithEmailCode },
  { name: "club director pages and roster", run: clubDirectorPages },
  { name: "event page, analytics blocked", run: eventPageWithoutAnalytics },
  { name: "public registration, promo code and card", run: publicRegistration },
  { name: "public registration, price preview throws", run: publicRegistrationPreviewFails },
  { name: "public registration, tampered total with price preview throwing", run: publicRegistrationTamperedTotal },
  { name: "calendar embed on another site", run: calendarEmbed },
  { name: "Security check blocked on sign-in", turnstile: true, run: (ctx) => securityCheckBlocked("/sign-in", ctx) },
  { name: "Security check blocked on password reset", turnstile: true, run: (ctx) => securityCheckBlocked("/account/forgot-password", ctx) },
];

// ---- Runner -----------------------------------------------------------------------------------------------------

type Result = { browser: string; mode: string; journey: string; ok: boolean; detail: string; blocked: string[] };

async function main() {
  assertLocalDatabase(process.env, "run the privacy-browser check");
  assertLocalUrl(baseUrl, "PRIVACY_BASE_URL");
  if (turnstileUrl) assertLocalUrl(turnstileUrl, "PRIVACY_TURNSTILE_BASE_URL");

  let playwright: any;
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    playwright = require("playwright");
  } catch {
    console.error("Missing playwright. Run: npm i --no-save playwright@1.63.0 && npx playwright install --with-deps chromium firefox webkit");
    process.exit(2);
  }

  console.log(`Filters in the list: ${BLOCK_FILTERS.length}. Modes: ${modes.join(", ")}. Browsers: ${browserNames.join(", ")}.`);
  await seedPrivacyBrowsers(prisma);
  const results: Result[] = [];
  try {
    for (const browserName of browserNames) {
      const browser: Browser = await playwright[browserName].launch();
      try {
        for (const mode of modes) {
          for (const journey of journeys) {
            if (only && !journey.name.includes(only)) continue;
            if (journey.turnstile && !turnstileUrl) continue;
            const tracker: Tracker = { pageErrors: [], blocked: new Set(), blockedUrls: [], thirdPartyFramesBlocked: 0 };
            const started = Date.now();
            try {
              await journey.run({ browser, mode, tracker, browserName });
              results.push({ browser: browserName, mode, journey: journey.name, ok: true, detail: `${Math.round((Date.now() - started) / 100) / 10}s`, blocked: [...tracker.blocked] });
            } catch (error) {
              results.push({ browser: browserName, mode, journey: journey.name, ok: false, detail: `${(error as Error).message.split("\n").slice(0, 3).join(" ")}${process.env.PRIVACY_DEBUG ? ` [blocked: ${tracker.blockedUrls.join(", ")}]` : ""}`, blocked: [...tracker.blocked] });
            }
            const last = results[results.length - 1];
            console.log(`${last.ok ? "PASS" : "FAIL"}  ${browserName.padEnd(8)} ${mode.padEnd(8)} ${journey.name}  ${last.detail}`);
          }
        }
      } finally {
        await browser.close();
      }
    }
  } finally {
    embedServer?.close();
    if (process.env.PRIVACY_KEEP !== "1") await cleanupPrivacyBrowsers(prisma);
    await prisma.$disconnect();
  }

  const failures = results.filter((result) => !result.ok);
  const blockedNames = new Set(results.flatMap((result) => result.blocked));
  console.log(`\n${results.length - failures.length} of ${results.length} journeys passed. Filters that blocked something: ${[...blockedNames].join("; ") || "none"}.`);
  if (failures.length > 0) {
    console.error("\nFAILED:");
    for (const failure of failures) console.error(`- ${failure.browser} / ${failure.mode} / ${failure.journey}: ${failure.detail}`);
    process.exit(1);
  }
}

process.on("unhandledRejection", async (error) => {
  console.error("Unhandled rejection:", error);
  try {
    if (process.env.PRIVACY_KEEP !== "1") await cleanupPrivacyBrowsers(prisma);
    await prisma.$disconnect();
  } finally {
    process.exit(1);
  }
});

main().catch(async (error) => {
  console.error(error);
  await prisma.$disconnect();
  process.exit(1);
});
