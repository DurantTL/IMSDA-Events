/**
 * Proves the Pay Later -> balance reminder -> Pay Now journey (#140) end to end against a real PostgreSQL database,
 * with a fake Square at the HTTP boundary and a local stand-in for the email provider (no network, no credentials,
 * no money):
 *
 * - registrants submit the published form (Pay later, or "Pay a deposit now" with nothing paid yet);
 * - staff edit the price and card fee and republish, so those registrants are on an old, archived form version (#330);
 * - staff send balance reminders (the batch, and one selected registration); the delivered email carries the private
 *   link with `?pay=balance` (#415), the amount owed and no unresolved token;
 * - the private link's token drives the real manage payment routes: the quote is the whole balance plus the card
 *   processing fee of the version the person submitted (#317), on the outstanding amount after a mailed check, and no
 *   fee where the event absorbs it;
 * - paying by the embedded card form, or by a Pay on Square link confirmed by a signed webhook, adds the fee to the
 *   total once, records one payment and one receipt, and a replay changes nothing;
 * - afterwards the link shows no balance, a new reminder leaves those people out, and a new registrant gets the new
 *   version's price and fee.
 *
 * Uses fictitious rows it creates and removes itself.
 *
 *   npm run test:pay-later-journey
 */
import { configureSyntheticEmailEnvironment, setSyntheticCentralSender, clearSyntheticCentralSender } from "./support/central-email";
import { loadEnvConfig } from "@next/env";
import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { PrismaClient } from "@prisma/client";
import { createFakeSquare } from "./support/fake-square";
import { assertLocalDatabase } from "./support/local-only-guard";
import { fillBlankSyntheticEnv } from "./support/synthetic-env";
import type { RegistrationFormDefinition } from "../modules/forms/definition";

loadEnvConfig(process.cwd());
// Local-only, before any Prisma client or connection exists.
assertLocalDatabase(process.env, "run this verification");
configureSyntheticEmailEnvironment();
fillBlankSyntheticEnv("SECRET_ENCRYPTION_KEY", "verify-pay-later-journey-synthetic-key-not-a-secret");
fillBlankSyntheticEnv("MANAGE_LINK_DERIVATION_SECRET", "verify-pay-later-journey-synthetic-derivation-secret-01");
fillBlankSyntheticEnv("ATTENDEE_PASS_SIGNING_SECRET", "verify-pay-later-journey-synthetic-pass-signing-secret-01");
delete process.env.ALERT_WEBHOOK_URL;
const APP = "https://events.example.test";
const webhookKey = "synthetic-signature-key";
const webhookUrl = `${APP}/api/webhooks/square`;
Object.assign(process.env, {
  APP_BASE_URL: APP,
  SQUARE_ENVIRONMENT: "sandbox",
  SQUARE_APPLICATION_ID: "sandbox-sq0idb-synthetic",
  SQUARE_LOCATION_ID: "PLJ-LOCATION",
  SQUARE_ACCESS_TOKEN: "synthetic-access-token",
  SQUARE_WEBHOOK_SIGNATURE_KEY: webhookKey,
  SQUARE_WEBHOOK_NOTIFICATION_URL: webhookUrl,
});
delete process.env.SQUARE_API_URL;

const prisma = new PrismaClient();
const P = "plj";
const userId = `${P}_admin`;
const eventIds = { fee: `${P}_event_fee`, absorb: `${P}_event_absorb` };
const email = (name: string) => `${P}.${name}@example.test`;
const depositOption = "Pay a deposit now by card";
const cardOption = "Credit / debit card";

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(`FAILED: ${message}`);
}

const fakeSquare = createFakeSquare(P.toUpperCase(), { passthrough: (url) => url.startsWith("http://127.0.0.1:") });
const square = fakeSquare.state;
globalThis.fetch = fakeSquare.fetch;

type Sent = { to: string[]; subject: string; text: string; html?: string };

function startProviderStub() {
  const received: Sent[] = [];
  const server: Server = createServer((request: IncomingMessage, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      if (request.url === "/emails" && request.method === "POST") received.push(JSON.parse(Buffer.concat(chunks).toString("utf8")) as Sent);
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({ id: `stub_email_${randomUUID()}` }));
    });
  });
  return new Promise<{ url: string; received: Sent[]; close: () => Promise<void> }>((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address() as AddressInfo;
      resolve({ url: `http://127.0.0.1:${port}`, received, close: () => new Promise((done) => { server.close(() => done()); }) });
    });
  });
}

function definition(input: { priceCents: number; feeBasisPoints: number; passFee: boolean; deposit: boolean }) {
  const field = (key: string, label: string, type: string, extra: Record<string, unknown> = {}) => ({
    id: key.replace(/_/g, "-"), key, label, helpText: "", type, scope: "REGISTRATION", required: true, options: [], ...extra,
  });
  return {
    title: "Pay later journey",
    description: "",
    confirmationMessage: "Received.",
    payment: {
      enabled: true,
      currency: "USD",
      paymentMethodFieldKey: "payment_method",
      cardOptionValue: cardOption,
      percentageBasisPoints: input.feeBasisPoints,
      fixedFeeCents: 30,
      passFeeToRegistrant: input.passFee,
      ...(input.deposit ? { deposit: { enabled: true, amountCents: 4_000, optionValue: depositOption } } : {}),
    },
    sections: [{
      id: "main",
      title: "Registration",
      description: "",
      fields: [
        field("first_name", "First name", "TEXT"),
        field("last_name", "Last name", "TEXT"),
        field("email", "Email", "EMAIL"),
        field("ticket", "Ticket", "RADIO", { options: ["Standard", "Patron"], choicePricesCents: { Standard: input.priceCents, Patron: input.priceCents * 2 } }),
        field("payment_method", "Payment method", "RADIO", {
          options: ["Pay later", ...(input.deposit ? [depositOption] : []), cardOption],
        }),
      ],
    }],
  } as unknown as RegistrationFormDefinition;
}

async function cleanup() {
  await clearSyntheticCentralSender(prisma);
  const ids = Object.values(eventIds);
  await prisma.auditLog.deleteMany({ where: { OR: [{ eventId: { in: ids } }, { actorUserId: userId }] } });
  await prisma.messageOutbox.deleteMany({ where: { OR: [{ eventId: { in: ids } }, { recipientEmail: { startsWith: `${P}.` } }] } });
  await prisma.event.deleteMany({ where: { id: { in: ids } } });
  await prisma.person.deleteMany({ where: { normalizedEmail: { startsWith: `${P}.` } } });
  await prisma.squareWebhookEvent.deleteMany({ where: { providerEventId: { startsWith: `${P}_` } } });
  await prisma.user.deleteMany({ where: { id: userId } });
  // Payment requests are rate limited per client, and every local request is the same client: start and end empty.
  await prisma.rateLimitBucket.deleteMany({ where: { policy: { startsWith: "public.payment." } } });
}

async function main() {
  const stub = await startProviderStub();
  process.env.RESEND_API_KEY = "re_synthetic_stub_key";
  process.env.RESEND_API_URL = stub.url;
  try {
    await runChecks(stub);
  } finally {
    await stub.close();
  }
}

async function runChecks(stub: Awaited<ReturnType<typeof startProviderStub>>) {
  const forms = await import("@/modules/forms/repository");
  const { submitPublicRegistration } = await import("@/modules/forms/public-repository");
  const messaging = await import("@/modules/communications/messaging-repository");
  const { processExternalEmailQueue } = await import("@/modules/communications/email-delivery");
  const { recordManualPayment } = await import("@/modules/payments/repository");
  const paymentRoute = await import("../app/api/public/manage/[token]/payment/route");
  const linkRoute = await import("../app/api/public/manage/[token]/payment-link/route");
  const webhookRoute = await import("../app/api/webhooks/square/route");

  await cleanup();
  await prisma.user.create({ data: { id: userId, email: email("admin"), displayName: "Pay Later Journey Admin", globalRole: "SYSTEM_ADMIN" } });

  // ---- Two published events: one passes the card fee on, one absorbs it. ----
  async function setUpEvent(eventId: string, options: { passFee: boolean; deposit: boolean }) {
    const slug = eventId.replace(/_/g, "-");
    await prisma.event.create({
      data: {
        id: eventId, slug, name: `Pay Later Journey ${slug}`, timezone: "America/Chicago", location: "Synthetic Camp",
        startsAt: new Date("2028-10-13T15:00:00Z"), endsAt: new Date("2028-10-15T18:00:00Z"), isPublished: true,
        hostedPaymentLinkEnabled: true, billingMode: "ATTENDEE_PAY",
      },
    });
    const created = await forms.createRegistrationForm(eventId, userId, (await import("@/modules/forms/definition")).formTemplates[0]!.key);
    const formId = created.id;
    const draft = await forms.updateRegistrationForm(eventId, formId, userId, {
      definition: definition({ priceCents: 10_000, feeBasisPoints: 290, ...options }),
      expectedUpdatedAt: created.activeVersion.updatedAt,
    });
    await prisma.formTestSubmission.create({
      data: { eventId, formVersionId: draft.activeVersion.id, submittedByUserId: userId, responses: {}, validation: { isValid: true, issues: [] }, isValid: true },
    });
    await forms.publishRegistrationForm(eventId, formId, userId);
    await messaging.ensureEventMessagingDefaults(eventId);
    await prisma.eventMessageSettings.update({ where: { eventId }, data: { deliveryPaused: false, senderName: "Synthetic Events" } });
    return { eventId, slug, formId, formSlug: draft.slug, versionId: draft.activeVersion.id };
  }
  await setSyntheticCentralSender(prisma);
  const fee = await setUpEvent(eventIds.fee, { passFee: true, deposit: true });
  const absorb = await setUpEvent(eventIds.absorb, { passFee: false, deposit: false });

  type Form = Awaited<ReturnType<typeof setUpEvent>>;
  async function register(form: Form, name: string, method: string, versionId = form.versionId) {
    await submitPublicRegistration(form.slug, form.formSlug, {
      versionId,
      idempotencyKey: randomUUID(),
      responses: { first_name: "Synthetic", last_name: name, email: email(name), ticket: "Standard", payment_method: method },
      website: "",
    } as never);
    const registration = await prisma.registration.findFirstOrThrow({
      where: { eventId: form.eventId, accountHolderPerson: { normalizedEmail: email(name) } },
      select: { id: true },
    });
    return { id: registration.id, name, eventId: form.eventId };
  }
  type Reg = Awaited<ReturnType<typeof register>>;

  const embedded = await register(fee, "embedded", "Pay later");
  const hosted = await register(fee, "hosted", "Pay later");
  const check = await register(fee, "check", "Pay later");
  const deposit = await register(fee, "deposit", depositOption);
  const absorbed = await register(absorb, "absorbed", "Pay later");

  const money = async (reg: Reg) => {
    const row = await prisma.registration.findUniqueOrThrow({
      where: { id: reg.id },
      select: { totalAmount: true, payments: { where: { status: "SUCCEEDED" }, select: { amount: true, method: true } } },
    });
    const total = Math.round(Number(row.totalAmount) * 100);
    const paid = row.payments.reduce((sum, payment) => sum + Math.round(Number(payment.amount) * 100), 0);
    return { total, balance: total - paid, cards: row.payments.filter((payment) => payment.method === "CARD_REFERENCE").length };
  };
  for (const reg of [embedded, hosted, check, deposit, absorbed]) {
    assert((await money(reg)).total === 10_000 && (await money(reg)).balance === 10_000, `${reg.name} owes the price, with no card fee added`);
  }

  // A mailed check for half.
  await recordManualPayment(fee.eventId, check.id, userId, { amountCents: 5_000, method: "CHECK", reference: "SYNTH-1" });

  // ---- Staff change the price and the card fee and republish: everyone above is now on an archived version (#330). ----
  async function republish(form: Form, options: { passFee: boolean; deposit: boolean }) {
    const live = (await forms.getRegistrationForm(form.eventId, form.formId))!;
    const draft = await forms.updateRegistrationForm(form.eventId, form.formId, userId, {
      definition: definition({ priceCents: 15_000, feeBasisPoints: 500, ...options }),
      expectedUpdatedAt: live.activeVersion.updatedAt,
    });
    await forms.publishRegistrationForm(form.eventId, form.formId, userId);
    const old = await prisma.registrationFormVersion.findUniqueOrThrow({ where: { id: form.versionId } });
    assert(old.status === "ARCHIVED" && draft.activeVersion.id !== form.versionId, "the version they submitted is archived");
    return draft.activeVersion.id;
  }
  const newVersionId = await republish(fee, { passFee: true, deposit: true });
  await republish(absorb, { passFee: false, deposit: false });

  // ---- Reminders. ----
  const linkPattern = new RegExp(`${APP.replace(/\./g, "\\.")}/manage/([A-Za-z0-9_.~-]+)\\?pay=balance`);
  async function sendBatch(eventId: string) {
    const preview = await messaging.getBalanceReminderPreview(eventId);
    const before = stub.received.length;
    const batch = preview.includedCount
      ? await messaging.enqueueBalanceReminderBatch(eventId, { previewFingerprint: preview.fingerprint, batchId: randomUUID() }, userId)
      : null;
    if (batch) await processExternalEmailQueue(eventId, { messageIds: batch.messageIds });
    return { preview, sent: stub.received.slice(before) };
  }
  function readReminder(sent: Sent[], reg: Reg, amount: string) {
    const mail = sent.filter((message) => message.to[0] === email(reg.name));
    assert(mail.length === 1, `${reg.name} got one reminder, got ${mail.length}`);
    const { text, html, subject } = mail[0]!;
    assert(!/\{\{|\[\[|__[A-Z_]{6,}__/.test(`${subject}${text}${html ?? ""}`), `${reg.name}'s reminder has no unresolved token`);
    assert(text.includes(amount), `${reg.name}'s reminder names ${amount}: ${text}`);
    const link = text.match(linkPattern);
    assert(link, `${reg.name}'s text reminder links to the private page with ?pay=balance: ${text}`);
    assert(html?.includes(link[0]), `${reg.name}'s formatted reminder carries the same link`);
    return link[1]!;
  }

  const first = await sendBatch(fee.eventId);
  assert(first.preview.includedCount === 4 && first.sent.length === 4, `the four fee-event balances are reminded: ${first.preview.includedCount}`);
  const tokens = {
    embedded: readReminder(first.sent, embedded, "$100.00"),
    hosted: readReminder(first.sent, hosted, "$100.00"),
    check: readReminder(first.sent, check, "$50.00"),
    deposit: readReminder(first.sent, deposit, "$100.00"),
    absorbed: "",
  };
  // The selected-registration send (#316) is the other way staff send this reminder.
  {
    const preview = await messaging.getSelectedAudiencePreview(absorb.eventId, "BALANCE_REMINDER", [absorbed.id]);
    assert(preview.includedCount === 1, "the selected registration can be reminded");
    const before = stub.received.length;
    const batch = await messaging.enqueueSelectedAudienceBatch(absorb.eventId, {
      templateKey: "BALANCE_REMINDER", registrationIds: [absorbed.id], previewFingerprint: preview.fingerprint, batchId: randomUUID(),
    } as never, userId);
    await processExternalEmailQueue(absorb.eventId, { messageIds: batch.messageIds });
    tokens.absorbed = readReminder(stub.received.slice(before), absorbed, "$100.00");
  }

  // ---- The private page's payment routes, reached with the token from the email. ----
  const context = (token: string) => ({ params: Promise.resolve({ token }) });
  const manageBase = (token: string) => `${APP}/api/public/manage/${token}`;
  async function quote(token: string, kind?: "BALANCE") {
    const response = await paymentRoute.GET(new Request(`${manageBase(token)}/payment${kind ? `?kind=${kind}` : ""}`), context(token));
    assert(response.status === 200, `the payment quote loads (${response.status})`);
    return (await response.json() as { checkout: { state: string; amountCents: number; balanceCents: number; surchargeCents: number; paymentKind: string; hostedLink: boolean } }).checkout;
  }
  const post = (url: string, body: unknown) => new Request(url, {
    method: "POST", headers: { "content-type": "application/json", origin: APP }, body: JSON.stringify(body),
  });
  async function expectQuote(token: string, expected: { balance: number; surcharge: number }, label: string) {
    const checkout = await quote(token, "BALANCE");
    assert(
      checkout.state === "READY" && checkout.paymentKind === "BALANCE" && checkout.balanceCents === expected.balance
      && checkout.surchargeCents === expected.surcharge && checkout.amountCents === expected.balance + expected.surcharge,
      `${label}: ${JSON.stringify(checkout)}`,
    );
  }
  // 2.9% + 30c of the version each person submitted, grossed up on what is still owed; never the new 5%.
  await expectQuote(tokens.embedded, { balance: 10_000, surcharge: 330 }, "pay later on an archived version");
  await expectQuote(tokens.check, { balance: 5_000, surcharge: 181 }, "the fee is on the outstanding balance after a check");
  await expectQuote(tokens.absorbed, { balance: 10_000, surcharge: 0 }, "an event that absorbs the fee");
  await expectQuote(tokens.deposit, { balance: 10_000, surcharge: 330 }, "the balance payment quotes the whole balance");
  const unprompted = await quote(tokens.deposit);
  assert(unprompted.paymentKind === "DEPOSIT" && unprompted.amountCents === 4_151, `without ?pay=balance a deposit chooser is quoted the deposit: ${JSON.stringify(unprompted)}`);

  // ---- Pay Now with the card form. ----
  async function payNow(token: string, reg: Reg, expected: { charged: number; total: number }) {
    const key = randomUUID();
    const body = { sourceId: "cnon:synthetic-card-nonce", idempotencyKey: key, kind: "BALANCE" };
    const response = await paymentRoute.POST(post(`${manageBase(token)}/payment`, body), context(token));
    const result = await response.json() as { payment?: { status: string }; message?: string };
    assert(response.status === 200 && result.payment?.status === "SUCCEEDED", `${reg.name} pays: ${response.status} ${JSON.stringify(result)}`);
    assert(square.embeddedPayments.at(-1)!.amount === expected.charged, `${reg.name} is charged ${expected.charged}`);
    const calls = square.embeddedCounter;
    const replay = await paymentRoute.POST(post(`${manageBase(token)}/payment`, body), context(token));
    assert(replay.status === 200 && square.embeddedCounter === calls, `${reg.name}: repeating the same request charges nothing more`);
    const after = await money(reg);
    assert(after.total === expected.total && after.balance === 0 && after.cards === 1, `${reg.name}: fee added once, balance paid: ${JSON.stringify(after)}`);
    assert((await quote(token, "BALANCE")).state === "NO_BALANCE", `${reg.name}'s link then shows no balance`);
  }
  await payNow(tokens.embedded, embedded, { charged: 10_330, total: 10_330 });
  await payNow(tokens.check, check, { charged: 5_181, total: 10_181 });
  await payNow(tokens.deposit, deposit, { charged: 10_330, total: 10_330 });
  await payNow(tokens.absorbed, absorbed, { charged: 10_000, total: 10_000 });

  // ---- Pay Now with "Pay on Square", confirmed only by a signed webhook. ----
  {
    const token = tokens.hosted;
    assert((await quote(token, "BALANCE")).hostedLink, "the private page offers Pay on Square");
    const response = await linkRoute.POST(
      post(`${manageBase(token)}/payment-link`, { idempotencyKey: randomUUID(), returnId: randomBytes(32).toString("base64url"), kind: "BALANCE" }),
      context(token),
    );
    const result = await response.json() as { link?: { amountCents: number; surchargeCents: number }; message?: string };
    assert(response.status === 200 && result.link?.amountCents === 10_330 && result.link.surchargeCents === 330, `the link matches the card form: ${response.status} ${JSON.stringify(result)}`);
    assert((await money(hosted)).total === 10_000, "creating the link adds no fee");
    const link = await prisma.squareHostedCheckout.findFirstOrThrow({ where: { registrationId: hosted.id } });
    const at = new Date().toISOString();
    const rawBody = JSON.stringify({
      event_id: `${P}_evt_${randomUUID()}`, type: "payment.updated", created_at: at,
      data: { type: "payment", id: `${P}-PAY-HOSTED`, object: { payment: {
        id: `${P}-PAY-HOSTED`, status: "COMPLETED", order_id: link.providerOrderId, location_id: "PLJ-LOCATION",
        amount_money: { amount: 10_330, currency: "USD" }, created_at: at, updated_at: at,
      } } },
    });
    const signature = createHmac("sha256", webhookKey).update(webhookUrl + rawBody).digest("base64");
    const deliver = () => webhookRoute.POST(new Request(webhookUrl, { method: "POST", headers: { "x-square-hmacsha256-signature": signature }, body: rawBody }));
    for (let delivery = 0; delivery < 2; delivery += 1) {
      const answered = await deliver();
      assert(answered.status === 200, `webhook delivery ${delivery + 1}: ${answered.status}`);
    }
    const after = await money(hosted);
    assert(after.total === 10_330 && after.balance === 0 && after.cards === 1, `one payment, fee once: ${JSON.stringify(after)}`);
    assert((await quote(token, "BALANCE")).state === "NO_BALANCE", "the link then shows no balance");
  }

  // ---- Receipts, later reminders, and the new version's own terms. ----
  for (const reg of [embedded, hosted, check, deposit, absorbed]) {
    const receipts = await prisma.messageOutbox.count({ where: { registrationId: reg.id, templateKey: "PAYMENT_RECEIPT" } });
    assert(receipts === 1, `${reg.name} has one payment receipt, got ${receipts}`);
  }
  for (const eventId of Object.values(eventIds)) {
    const again = await messaging.getBalanceReminderPreview(eventId);
    assert(again.includedCount === 0, `nobody who paid is reminded again: ${again.includedCount}`);
  }

  const newcomer = await register(fee, "newcomer", "Pay later", newVersionId);
  assert((await money(newcomer)).balance === 15_000, "a new registrant gets the new price");
  const later = await sendBatch(fee.eventId);
  assert(later.sent.length === 1, "only the new balance is reminded");
  // ceil((15000 + 30) / 0.95) = 15822
  await expectQuote(readReminder(later.sent, newcomer, "$150.00"), { balance: 15_000, surcharge: 822 }, "the new version's card fee");

  console.log("PASS: Pay Later -> balance reminder -> Pay Now, including an archived form version (#330) and the card fee (#317).");
}

main()
  .then(async () => { await cleanup(); })
  .catch(async (error) => {
    console.error(error);
    process.exitCode = 1;
    await cleanup().catch((cleanupError) => console.error(cleanupError));
  })
  .finally(async () => {
    await prisma.$disconnect();
    // Modules under test hold their own database client.
    process.exit(process.exitCode ?? 0);
  });
