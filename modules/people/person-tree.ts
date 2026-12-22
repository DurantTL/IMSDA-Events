import type { Prisma } from "@prisma/client";

/**
 * Every person record that stands for the same person as each id given (#87): up the active merges to the one that
 * was kept, then every record merged under it. Each id maps to its whole tree, itself included.
 */
export async function loadPersonTrees(client: Prisma.TransactionClient, personIds: readonly string[]) {
  const roots = new Map(personIds.map((id) => [id, id]));
  let climbing = [...new Set(personIds)];
  for (let hop = 0; climbing.length > 0 && hop < 10; hop += 1) {
    const rows = await client.personMerge.findMany({ where: { secondaryPersonId: { in: climbing }, state: "ACTIVE" }, select: { primaryPersonId: true, secondaryPersonId: true } });
    const above = new Map(rows.map((row) => [row.secondaryPersonId, row.primaryPersonId]));
    for (const [id, root] of roots) roots.set(id, above.get(root) ?? root);
    climbing = [...new Set(above.values())];
  }

  const members = new Map([...roots.values()].map((root) => [root, new Set([root])]));
  let frontier = new Map([...members.keys()].map((root) => [root, root]));
  for (let hop = 0; frontier.size > 0 && hop < 10; hop += 1) {
    const rows = await client.personMerge.findMany({ where: { primaryPersonId: { in: [...frontier.keys()] }, state: "ACTIVE" }, select: { primaryPersonId: true, secondaryPersonId: true } });
    const next = new Map<string, string>();
    for (const row of rows) {
      const root = frontier.get(row.primaryPersonId);
      if (root === undefined || members.get(root)!.has(row.secondaryPersonId)) continue;
      members.get(root)!.add(row.secondaryPersonId);
      next.set(row.secondaryPersonId, root);
    }
    frontier = next;
  }

  return new Map(personIds.map((id) => [id, new Set([...members.get(roots.get(id)!)!, id])]));
}

/** A first and last name (or a display name) in the one form two records are compared in. */
export const nameKey = (...parts: Array<string | null | undefined>) => parts.join(" ").trim().replace(/\s+/g, " ").toLocaleLowerCase("en-US");

/**
 * Who one person is, for clearing what was shared as them: their merge tree, the accounts linked into it, and accounts
 * with no person link whose email AND name both match a record in the tree. A shared email alone never counts, so a
 * relative's account stays theirs. `emails` leaves out any address another account signs in with.
 */
export async function loadPersonIdentity(client: Prisma.TransactionClient, personId: string) {
  const personIds = [...(await loadPersonTrees(client, [personId])).get(personId)!];
  const people = await client.person.findMany({ where: { id: { in: personIds } }, select: { firstName: true, lastName: true, normalizedEmail: true } });
  const personEmails = people.flatMap((person) => (person.normalizedEmail ? [person.normalizedEmail] : []));
  const accounts = await client.attendeeAccount.findMany({
    where: { OR: [{ personLink: { is: { personId: { in: personIds } } } }, { email: { in: personEmails } }] },
    select: { id: true, email: true, firstName: true, lastName: true, displayName: true, personLink: { select: { personId: true } } },
  });
  const theirs = accounts.filter((account) => {
    if (account.personLink) return personIds.includes(account.personLink.personId);
    const name = nameKey(account.firstName, account.lastName) || nameKey(account.displayName);
    return Boolean(name) && people.some((person) => person.normalizedEmail === account.email && nameKey(person.firstName, person.lastName) === name);
  });
  const others = new Set(accounts.filter((account) => !theirs.includes(account)).map((account) => account.email));
  return {
    personIds,
    accountIds: theirs.map((account) => account.id),
    emails: [...new Set([...personEmails, ...theirs.map((account) => account.email)])].filter((email) => !others.has(email)),
  };
}
