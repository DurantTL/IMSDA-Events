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

/**
 * Everything one person is known by: their merge tree, the accounts linked to it or using one of its emails, and all
 * of those emails.
 */
export async function loadPersonIdentity(client: Prisma.TransactionClient, personId: string) {
  const personIds = [...(await loadPersonTrees(client, [personId])).get(personId)!];
  const people = await client.person.findMany({ where: { id: { in: personIds } }, select: { normalizedEmail: true } });
  const personEmails = people.flatMap((person) => (person.normalizedEmail ? [person.normalizedEmail] : []));
  const accounts = await client.attendeeAccount.findMany({
    where: { OR: [{ personLink: { is: { personId: { in: personIds } } } }, { email: { in: personEmails } }] },
    select: { id: true, email: true },
  });
  return {
    personIds,
    accountIds: accounts.map((account) => account.id),
    emails: [...new Set([...personEmails, ...accounts.map((account) => account.email)])],
  };
}
