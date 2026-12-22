/**
 * Real-database check of the optional Online sessions module (#86): creating sessions seals every link and keeps only the
 * host name; the host link may not equal a link attendees get; audit rows hold ids and field names only; a registration's
 * private link and its owner's account open the join link inside the window and nothing outside it; another event's
 * session, a cancelled registration, a module switched off and an unpublished event are refused; the recording is offered
 * until its last day; youth events refuse recordings; the database refuses a recording link with no end date; deleting the
 * event removes its sessions. Synthetic rows only, removed at the end.
 *
 *   npm run test:online-sessions
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { loadEnvConfig } from "@next/env";
import { PrismaClient } from "@prisma/client";
import { assertLocalDatabase } from "./support/local-only-guard";
import { fillBlankSyntheticEnv } from "./support/synthetic-env";

loadEnvConfig(process.cwd());
assertLocalDatabase(process.env, "run this verification");
fillBlankSyntheticEnv("SECRET_ENCRYPTION_KEY", "test-online-sessions-synthetic-key-not-a-secret");

const prisma = new PrismaClient();
const P = `os86_${randomUUID().slice(0, 8)}`;
const ids = {
  event: `${P}_ev`, club: `${P}_club`, admin: `${P}_admin`, person: `${P}_person`, registration: `${P}_reg`,
};
const email = `${P}.holder@example.test`;
const links = {
  join: "https://meet.example.test/join/synthetic-join-9f3",
  host: "https://meet.example.test/host/synthetic-host-4c1",
  recording: "https://video.example.test/rec/synthetic-rec-7a2",
};
const hour = 3_600_000;
const day = 24 * hour;

async function cleanup() {
  await prisma.auditLog.deleteMany({ where: { eventId: { startsWith: P } } });
  await prisma.registrationAccessToken.deleteMany({ where: { registrationId: { startsWith: P } } });
  await prisma.registration.deleteMany({ where: { id: { startsWith: P } } });
  await prisma.event.deleteMany({ where: { id: { startsWith: P } } });
  await prisma.person.deleteMany({ where: { id: { startsWith: P } } });
  await prisma.user.deleteMany({ where: { id: { startsWith: P } } });
}

async function main() {
  const repository = await import("../modules/online-sessions/repository");
  const access = await import("../modules/online-sessions/access");
  const { createRegistrationAccessToken } = await import("../modules/public-access/repository");
  const { instantToLocal } = await import("../modules/online-sessions/domain");

  await cleanup();
  try {
    const now = new Date();
    const zone = "America/Chicago";
    await prisma.user.create({ data: { id: ids.admin, email: `${P}-admin@example.test`, displayName: "Online Admin" } });
    for (const [id, audience] of [[ids.event, "GENERAL"], [ids.club, "CLUB"]] as const) {
      await prisma.event.create({
        data: { id, slug: id, name: "Synthetic online weekend", audience, startsAt: new Date(now.getTime() - day), endsAt: new Date(now.getTime() + 2 * day), timezone: zone, isPublished: true },
      });
      await prisma.eventModule.create({ data: { eventId: id, moduleKey: "online-sessions" } });
    }
    await prisma.person.create({ data: { id: ids.person, firstName: "Sample", lastName: "Holder", normalizedEmail: email } });
    await prisma.registration.create({
      data: {
        id: ids.registration, eventId: ids.event, accountHolderPersonId: ids.person, confirmationCode: "OS86SYN1", totalAmount: 0,
        status: "SUBMITTED", submittedAt: now, contactSnapshot: { firstName: "Sample", lastName: "Holder", email, phone: "" },
      },
    });
    const { token } = await createRegistrationAccessToken({ registrationId: ids.registration });

    const local = (date: Date) => instantToLocal(date, zone);
    const base = { startsAt: local(new Date(now.getTime() - hour)), endsAt: local(new Date(now.getTime() + hour)), recordingAvailableUntil: local(new Date(now.getTime() + 3 * day)).slice(0, 10) };
    await assert.rejects(
      () => repository.createOnlineSession(ids.event, ids.admin, { title: "Bad", ...base, joinUrl: links.join, hostUrl: links.join }),
      /different from the join/,
    );
    const session = await repository.createOnlineSession(ids.event, ids.admin, {
      title: "Synthetic session", ...base, joinUrl: links.join, hostUrl: links.host, recordingUrl: links.recording,
    });
    const otherEventSession = await repository.createOnlineSession(ids.club, ids.admin, { title: "Club session", ...base, joinUrl: links.join });

    const stored = await prisma.onlineSession.findUniqueOrThrow({ where: { id: session.id } });
    const dump = JSON.stringify(stored);
    for (const link of Object.values(links)) assert.ok(!dump.includes(link), "no link is stored in the clear");
    assert.equal(stored.joinUrlHint, "meet.example.test");
    await assert.rejects(
      () => repository.updateOnlineSession(ids.event, session.id, ids.admin, { joinUrl: links.host }),
      /different from the join/,
      "one field changing is still compared with the stored host link",
    );
    assert.equal(await repository.revealLink(ids.event, session.id, ids.admin, "host"), links.host);
    const audits = await prisma.auditLog.findMany({ where: { eventId: ids.event } });
    assert.ok(audits.some((row) => row.action === "ONLINE_SESSION_CREATED") && audits.some((row) => row.action === "ONLINE_SESSION_LINK_VIEWED"));
    for (const link of Object.values(links)) assert.ok(!JSON.stringify(audits).includes(link), "audit rows hold no link");

    assert.deepEqual(await access.openLinkByManageToken(token, session.id, "join"), { kind: "ok", url: links.join });
    assert.deepEqual(await access.openLinkForAttendee(email, ids.registration, session.id, "join"), { kind: "ok", url: links.join });
    assert.equal((await access.openLinkForAttendee("someone.else@example.test", ids.registration, session.id, "join")).kind, "unavailable");
    assert.equal((await access.openLinkByManageToken(token, otherEventSession.id, "join")).kind, "unavailable");
    assert.equal((await access.openLinkByManageToken(token, session.id, "join", new Date(now.getTime() + 3 * hour))).kind, "not-open");
    assert.equal((await access.openLinkByManageToken(token, session.id, "recording")).kind, "not-open");
    assert.deepEqual(await access.openLinkByManageToken(token, session.id, "recording", new Date(now.getTime() + 2 * hour)), { kind: "ok", url: links.recording });
    assert.equal((await access.openLinkByManageToken(token, session.id, "recording", new Date(now.getTime() + 6 * day))).kind, "not-open");

    await prisma.event.update({ where: { id: ids.event }, data: { isPublished: false } });
    assert.equal((await access.openLinkByManageToken(token, session.id, "join")).kind, "unavailable", "unpublished");
    await prisma.event.update({ where: { id: ids.event }, data: { isPublished: true } });
    await prisma.eventModule.deleteMany({ where: { eventId: ids.event } });
    assert.equal((await access.openLinkByManageToken(token, session.id, "join")).kind, "unavailable", "module off");
    await prisma.eventModule.create({ data: { eventId: ids.event, moduleKey: "online-sessions" } });
    await prisma.registration.update({ where: { id: ids.registration }, data: { status: "CANCELLED" } });
    assert.equal((await access.openLinkByManageToken(token, session.id, "join")).kind, "unavailable", "cancelled");
    assert.equal((await access.openLinkForAttendee(email, ids.registration, session.id, "join")).kind, "unavailable", "cancelled account path");

    await assert.rejects(
      () => repository.createOnlineSession(ids.club, ids.admin, { title: "Youth", ...base, recordingUrl: links.recording }),
      /aren't offered/,
    );
    await assert.rejects(
      () => prisma.onlineSession.update({ where: { id: session.id }, data: { recordingAvailableUntil: null } }),
      "a recording link needs an end date",
    );

    await prisma.auditLog.deleteMany({ where: { eventId: ids.club } });
    await prisma.event.delete({ where: { id: ids.club } });
    assert.equal(await prisma.onlineSession.count({ where: { eventId: ids.club } }), 0, "sessions go with their event");
    console.log("Online sessions database checks passed.");
  } finally {
    await cleanup();
  }
}

main()
  .catch((error) => { console.error(error); process.exitCode = 1; })
  .finally(() => prisma.$disconnect());
