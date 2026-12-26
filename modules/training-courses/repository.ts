import "server-only";

import { createHash, randomBytes } from "node:crypto";

import { formatPersonName } from "@/lib/person-name";
import { getPrisma } from "@/lib/prisma";
import { writeAuditLog } from "@/modules/audit/audit-service";
import { conferenceToday } from "@/modules/club-calendar/domain";
import { isClubFeatureEnabled } from "@/modules/club-features/repository";
import { clubYearFor } from "@/modules/club-rosters/domain";
import { siteBaseUrl } from "@/modules/calendar/subscribe";
import { STAFF_TRAINING_ATTENDEE_TYPES } from "@/modules/staff-training/domain";
import { CLUB_COURSES_FEATURE_KEY } from "@/modules/training-courses/domain";
import { CourseError } from "@/modules/training-courses/errors";

/**
 * The club's side of training courses (#493): the published courses, giving one to an adult or staff roster member by
 * private link, their progress, and completions. Only the club's own director and deputy reach anything with a person in
 * it (the callers check that); every read and write here also needs the feature on and stays inside the one club. A link's
 * token is 32 random bytes and only its SHA-256 hash is stored, so a link is shown once. Audited with ids only.
 */

export const hashCourseToken = (token: string) => createHash("sha256").update(token, "utf8").digest("hex");
export const courseLinkPath = (token: string) => `/course/${token}`;

export type ClubCourse = { id: string; title: string; lessonCount: number; questionCount: number; passPercent: number; validMonths: number | null };

export type ClubCourseCompletion = {
  id: string;
  person: string;
  courseTitle: string;
  /** `YYYY-MM-DD`. */
  completedOn: string;
  expiresOn: string | null;
};

export type ClubCourseProgress = {
  id: string;
  person: string;
  lessonsOpened: number;
  lessonCount: number;
  /** From an earlier club year: the link no longer opens. */
  pastYear: boolean;
  passedOn: string | null;
  createdAt: string;
};

export type ClubCourseBoard = {
  course: ClubCourse & { withdrawn: boolean };
  members: Array<{ id: string; name: string }>;
  links: ClubCourseProgress[];
};

const dateKey = (value: Date) => value.toISOString().slice(0, 10);

const courseSelect = {
  id: true, title: true, passPercent: true, validMonths: true, publishedAt: true, updatedAt: true,
  _count: { select: { lessons: true, questions: true } },
} as const;

const toCourse = (row: { id: string; title: string; passPercent: number; validMonths: number | null; _count: { lessons: number; questions: number } }): ClubCourse =>
  ({ id: row.id, title: row.title, passPercent: row.passPercent, validMonths: row.validMonths, lessonCount: row._count.lessons, questionCount: row._count.questions });

/** The published courses, or null while the club has courses off. No person is read. */
export async function loadPublishedCourses(organizationId: string): Promise<ClubCourse[] | null> {
  if (!(await isClubFeatureEnabled(organizationId, CLUB_COURSES_FEATURE_KEY))) return null;
  const rows = await getPrisma().trainingCourse.findMany({ where: { publishedAt: { not: null } }, select: courseSelect });
  return rows.map(toCourse).sort((a, b) => a.title.localeCompare(b.title) || a.id.localeCompare(b.id));
}

/** The club's completions, newest first. For the director and deputy only. */
export async function loadClubCourseCompletions(organizationId: string, personIds?: string[]): Promise<Array<ClubCourseCompletion & { personId: string }>> {
  const rows = await getPrisma().trainingCourseCompletion.findMany({
    where: { organizationId, ...(personIds ? { personId: { in: personIds } } : {}) },
    orderBy: [{ completedOn: "desc" }, { createdAt: "desc" }, { id: "asc" }],
    select: { id: true, personId: true, courseTitle: true, completedOn: true, expiresOn: true, person: { select: { firstName: true, lastName: true } } },
  });
  return rows.map((row) => ({
    id: row.id, personId: row.personId, person: formatPersonName(row.person), courseTitle: row.courseTitle,
    completedOn: dateKey(row.completedOn), expiresOn: row.expiresOn ? dateKey(row.expiresOn) : null,
  }));
}

/** One completion of this club, for its certificate, or null. */
export async function loadClubCourseCertificate(organizationId: string, completionId: string) {
  if (!(await isClubFeatureEnabled(organizationId, CLUB_COURSES_FEATURE_KEY))) return null;
  const row = await getPrisma().trainingCourseCompletion.findFirst({
    where: { id: completionId, organizationId },
    select: { courseTitle: true, completedOn: true, expiresOn: true, person: { select: { firstName: true, lastName: true } }, organization: { select: { name: true, clubKind: true } } },
  });
  return row
    ? {
      name: formatPersonName(row.person), courseTitle: row.courseTitle, completedOn: dateKey(row.completedOn),
      expiresOn: row.expiresOn ? dateKey(row.expiresOn) : null, clubName: row.organization.name, clubKind: row.organization.clubKind ?? null,
    }
    : null;
}

/** One course for giving out and following. A draft or unpublished course shows only while the club has links for it. */
export async function loadClubCourseBoard(organizationId: string, courseId: string, now = new Date()): Promise<ClubCourseBoard | null> {
  if (!(await isClubFeatureEnabled(organizationId, CLUB_COURSES_FEATURE_KEY))) return null;
  const prisma = getPrisma();
  const found = await prisma.trainingCourse.findFirst({
    where: { id: courseId, OR: [{ publishedAt: { not: null } }, { links: { some: { organizationId } } }] },
    select: courseSelect,
  });
  if (!found) return null;
  const clubYear = clubYearFor(now);
  const [members, links] = await Promise.all([
    prisma.clubRosterMember.findMany({
      where: { organizationId, clubYear, status: "ACTIVE", attendeeType: { in: [...STAFF_TRAINING_ATTENDEE_TYPES] }, personId: { not: null } },
      select: { id: true, person: { select: { firstName: true, lastName: true } } },
    }),
    prisma.trainingCourseLink.findMany({
      where: { organizationId, courseId },
      orderBy: [{ createdAt: "desc" }, { id: "asc" }],
      select: { id: true, createdAt: true, openedLessons: true, progressVersion: true, passedAt: true, rosterMember: { select: { clubYear: true, person: { select: { firstName: true, lastName: true } } } } },
    }),
  ]);
  return {
    course: { ...toCourse(found), withdrawn: found.publishedAt === null },
    members: members.flatMap((member) => (member.person ? [{ id: member.id, name: formatPersonName(member.person) }] : []))
      .sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id)),
    links: links.map((link) => ({
      id: link.id,
      person: link.rosterMember.person ? formatPersonName(link.rosterMember.person) : "Removed member",
      // Lessons opened before the course was last changed are not counted: they may no longer be the same lessons.
      lessonsOpened: link.progressVersion?.getTime() === found.updatedAt.getTime() ? link.openedLessons.length : 0,
      lessonCount: found._count.lessons,
      pastYear: link.rosterMember.clubYear !== clubYear,
      passedOn: link.passedAt ? conferenceToday(link.passedAt) : null,
      createdAt: link.createdAt.toISOString(),
    })),
  };
}

const audit = (accountId: string, action: string, linkId: string, summary: string, metadata: Record<string, string>) => ({
  action,
  entityType: "TrainingCourseLink",
  entityId: linkId,
  summary,
  metadata: { ...metadata, actorAttendeeAccountId: accountId },
});

/** Makes a link and returns its address, once. An earlier link for the same course and person is replaced, keeping its progress. */
export async function createCourseLink(organizationId: string, courseId: string, rosterMemberId: string, accountId: string, now = new Date()): Promise<{ id: string; url: string }> {
  const token = randomBytes(32).toString("base64url");
  const id = await getPrisma().$transaction(async (tx) => {
    const on = await tx.clubOptionalFeature.findUnique({ where: { organizationId_featureKey: { organizationId, featureKey: CLUB_COURSES_FEATURE_KEY } }, select: { id: true } });
    if (!on) throw new CourseError("FEATURE_OFF", "That page could not be found.");
    if (!(await tx.trainingCourse.findFirst({ where: { id: courseId, publishedAt: { not: null } }, select: { id: true } }))) {
      throw new CourseError("COURSE_NOT_FOUND", "That course could not be found.");
    }
    const member = await tx.clubRosterMember.findFirst({
      where: { id: rosterMemberId, organizationId, clubYear: clubYearFor(now), status: "ACTIVE", attendeeType: { in: [...STAFF_TRAINING_ATTENDEE_TYPES] }, personId: { not: null } },
      select: { id: true },
    });
    if (!member) throw new CourseError("TARGET_NOT_FOUND", "That person is not an adult on this year's roster. Reload the page and try again.");
    const earlier = await tx.trainingCourseLink.findFirst({
      where: { organizationId, courseId, rosterMemberId, passedAt: null },
      orderBy: { createdAt: "desc" },
      select: { openedLessons: true, progressVersion: true },
    });
    await tx.trainingCourseLink.deleteMany({ where: { organizationId, courseId, rosterMemberId } });
    const created = await tx.trainingCourseLink.create({
      data: {
        organizationId, courseId, rosterMemberId, tokenHash: hashCourseToken(token), createdByAccountId: accountId,
        openedLessons: earlier?.openedLessons ?? [], progressVersion: earlier?.progressVersion ?? null,
      },
      select: { id: true },
    });
    await writeAuditLog(audit(accountId, "TRAINING_COURSE_LINK_CREATED", created.id, "Gave a training course by link.", { organizationId, courseId, rosterMemberId }), tx);
    return created.id;
  }).catch((error: unknown) => {
    // The other of two requests made at the same moment: the unique key keeps only one link.
    if ((error as { code?: string }).code === "P2002") throw new CourseError("CONFLICT", "A link for this person was just made. Reload the page and try again.");
    throw error;
  });
  return { id, url: `${siteBaseUrl()}${courseLinkPath(token)}` };
}

/** Turns a link off (the row goes). A completion already earned stays. */
export async function deleteCourseLink(organizationId: string, courseId: string, linkId: string, accountId: string): Promise<void> {
  await getPrisma().$transaction(async (tx) => {
    const removed = await tx.trainingCourseLink.deleteMany({ where: { id: linkId, courseId, organizationId } });
    if (removed.count === 0) throw new CourseError("COURSE_NOT_FOUND", "That link could not be found. Reload the page.");
    await writeAuditLog(audit(accountId, "TRAINING_COURSE_LINK_REVOKED", linkId, "Turned off a course link.", { organizationId, courseId }), tx);
  });
}

/**
 * Removes a pass that should not be on record (the wrong person opened the link, say). The link it was passed from goes
 * too, so it no longer reads as passed and the course can be given again.
 */
export async function deleteCourseCompletion(organizationId: string, completionId: string, accountId: string): Promise<void> {
  await getPrisma().$transaction(async (tx) => {
    const found = await tx.trainingCourseCompletion.findFirst({ where: { id: completionId, organizationId }, select: { personId: true, courseId: true, completedOn: true } });
    const removed = found ? await tx.trainingCourseCompletion.deleteMany({ where: { id: completionId, organizationId } }) : { count: 0 };
    if (!found || removed.count === 0) throw new CourseError("COURSE_NOT_FOUND", "That pass could not be found. Reload the page.");
    if (found.courseId) {
      const links = await tx.trainingCourseLink.findMany({
        where: { organizationId, courseId: found.courseId, passedAt: { not: null }, rosterMember: { personId: found.personId } },
        select: { id: true, passedAt: true },
      });
      const passedFrom = links.filter((link) => link.passedAt && conferenceToday(link.passedAt) === dateKey(found.completedOn)).map((link) => link.id);
      if (passedFrom.length > 0) await tx.trainingCourseLink.deleteMany({ where: { id: { in: passedFrom }, organizationId } });
    }
    await writeAuditLog({
      action: "TRAINING_COURSE_COMPLETION_DELETED",
      entityType: "TrainingCourseCompletion",
      entityId: completionId,
      summary: "Removed a training course pass.",
      metadata: { organizationId, personId: found.personId, ...(found.courseId ? { courseId: found.courseId } : {}), actorAttendeeAccountId: accountId },
    }, tx);
  });
}
