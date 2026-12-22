/**
 * The one rule for an attendee who carries the contact's or account's email address (#314): is that their own address,
 * or a parent typing theirs on a child's row? It is their own when the names say they are the holder: the same last name
 * with the same first name or one first name starting the other, or the same full name. Pure.
 */

type Name = { firstName: string; lastName: string };

const record = (value: unknown) => (value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {});
const clean = (value: unknown) => (typeof value === "string" ? value.trim().replace(/\s+/g, " ").toLowerCase() : "");

export type OwnAddressAttendee = {
  profileSnapshot: unknown;
  formResponses: unknown;
  person: Name & { normalizedEmail: string | null };
};

export function samePerson(left: Name, right: Name) {
  const [leftFirst, leftLast, rightFirst, rightLast] = [left.firstName, left.lastName, right.firstName, right.lastName].map(clean);
  if (`${leftFirst} ${leftLast}`.trim() === `${rightFirst} ${rightLast}`.trim()) return `${leftFirst}${leftLast}` !== "";
  return leftLast === rightLast && leftFirst !== "" && rightFirst !== ""
    && (leftFirst.startsWith(rightFirst) || rightFirst.startsWith(leftFirst));
}

/** `email` is lower-case. `holderNames` are the contact and account-holder names of the attendee's registration. */
export function isHolderByOwnAddress(attendee: OwnAddressAttendee, email: string, holderNames: Name[]) {
  const snapshot = record(attendee.profileSnapshot);
  const answers = record(attendee.formResponses);
  const addresses = [attendee.person.normalizedEmail, snapshot.email, answers.email, answers.attendee_email].map(clean);
  if (email === "" || !addresses.includes(email)) return false;
  const name = {
    firstName: clean(snapshot.firstName) || attendee.person.firstName,
    lastName: clean(snapshot.lastName) || attendee.person.lastName,
  };
  return holderNames.some((holder) => samePerson(name, holder));
}
