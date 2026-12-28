/**
 * Placing several people at once (#89): a whole registration, a "fill groups" proposal and a CSV import. Pure: the
 * caller loads the facts. Every check is made against the memberships as they would be after the moves, with the same
 * eligibility and keep-together / keep-apart rules as adding one person.
 */
import {
  conflictsFor,
  eligibilityProblem,
  hasEligibility,
  type AttendeeFacts,
  type Eligibility,
  type PairRule,
  type RuleKind,
} from "@/modules/attendee-groups/constraints";

/** `person` stands for the human (merged records share one); `personId` is the record on the row. */
export type Seat = { attendeeId: string; personId: string; person: string; registrationId: string; name: string };
export type PlacedSeat = Seat & { groupId: string };
export type Move = Seat & { groupId: string };

export type PlanContext = {
  type: Eligibility & { capacityHardLimit: boolean; keepRegistrationsTogether: boolean };
  groups: ReadonlyArray<{ id: string; name: string; capacity: number }>;
  /** Current members of this group type. */
  members: readonly PlacedSeat[];
  /** Places still held by people who are not counted now (a cancelled registration). Only keep-apart looks at them. */
  held: readonly PlacedSeat[];
  /** Rules that apply to this group type. */
  rules: readonly PairRule[];
  facts: ReadonlyMap<string, AttendeeFacts>;
  /** Fill only: free places kept for a group's waiting list, by group id. */
  reserved?: ReadonlyMap<string, number>;
  /** Fill only: people a place is kept for, by person, with why fill leaves them for staff. */
  waiting?: ReadonlyMap<string, string>;
};

export type MoveIssues = {
  eligibility: string | null;
  /** How many the group would hold before this person, when it has no room for them. */
  full: number | null;
  conflicts: Array<{ ruleId: string; kind: RuleKind; partner: PlacedSeat; live: boolean }>;
  /** Others on the registration who would be in another group. Only when the type keeps registrations together. */
  split: PlacedSeat[];
};

const moved = (row: PlacedSeat, moves: readonly Move[]) => moves.some((move) => move.personId === row.personId || move.attendeeId === row.attendeeId);
const blocks = (issues: MoveIssues) => issues.eligibility !== null || issues.full !== null || issues.conflicts.some((conflict) => conflict.kind === "KEEP_APART");

/**
 * What each move would break. Capacity and keep-apart are read in order (the first one in wins); keep-together and
 * registration splits are read against where everyone ends up. With `enforceCapacity`, an advisory capacity counts too.
 */
export function checkMoves(context: PlanContext, moves: readonly Move[], options: { enforceCapacity: boolean; skipBlocked: boolean }): MoveIssues[] {
  const staying = context.members.filter((row) => !moved(row, moves));
  const held = context.held.filter((row) => !moved(row, moves));
  const final: PlacedSeat[] = [...staying, ...moves];
  const soFar: PlacedSeat[] = [...staying];
  const groups = new Map(context.groups.map((group) => [group.id, group]));
  const apartRules = context.rules.filter((rule) => rule.kind === "KEEP_APART");
  const togetherRules = context.rules.filter((rule) => rule.kind === "KEEP_TOGETHER");
  return moves.map((move) => {
    const facts = context.facts.get(move.attendeeId) ?? { attendeeTypeDefinitionId: null, age: null };
    const eligibility = hasEligibility(context.type) ? eligibilityProblem(context.type, facts) : null;
    const inGroup = soFar.filter((row) => row.groupId === move.groupId).length;
    const capacity = groups.get(move.groupId)!.capacity;
    const full = (context.type.capacityHardLimit || options.enforceCapacity) && inGroup >= capacity ? inGroup : null;
    const apart = conflictsFor(apartRules, soFar, move.person, move.groupId).map((conflict) => ({ ...conflict, live: true }))
      .concat(conflictsFor(apartRules, held, move.person, move.groupId).map((conflict) => ({ ...conflict, live: false })));
    const together = conflictsFor(togetherRules, final, move.person, move.groupId).map((conflict) => ({ ...conflict, live: true }));
    const conflicts = [...apart, ...together].map(({ ruleId, kind, partner, partnerGroupId, live }) => ({
      ruleId, kind, live, partner: (live ? final : held).find((row) => row.person === partner && row.groupId === partnerGroupId)!,
    }));
    const split = context.type.keepRegistrationsTogether
      ? final.filter((row) => row.registrationId === move.registrationId && row.groupId !== move.groupId)
      : [];
    const issues: MoveIssues = { eligibility, full, conflicts, split };
    if (!options.skipBlocked || !blocks(issues)) soFar.push(move);
    return issues;
  });
}

/** One sentence per thing a move would break, or none. */
export function issueSentences(context: Pick<PlanContext, "groups">, move: Move, issues: MoveIssues) {
  const names = new Map(context.groups.map((group) => [group.id, group.name]));
  const groupName = (id: string) => names.get(id) ?? "another group";
  return [
    ...(issues.eligibility ? [issues.eligibility] : []),
    ...(issues.full !== null ? [`${groupName(move.groupId)} has no room (${issues.full} of ${context.groups.find((group) => group.id === move.groupId)!.capacity}).`] : []),
    ...issues.conflicts.map((conflict) => (conflict.kind === "KEEP_APART"
      ? `They must be kept apart from ${conflict.partner.name}, who ${conflict.live ? "would be in" : "is not counted now (for example a cancelled registration) but still has a place in"} ${groupName(conflict.partner.groupId)}.`
      : `They should be kept with ${conflict.partner.name}, who would be in ${groupName(conflict.partner.groupId)}.`)),
    ...(issues.split.length > 0 ? [`Others on their registration would be in ${[...new Set(issues.split.map((row) => groupName(row.groupId)))].sort().join(" and ")}.`] : []),
  ];
}

/**
 * The moves that can all be made together without breaking anything or going over capacity, and why each other one
 * cannot. A refused move never comes back, so what is accepted is always valid as a set.
 */
export function settleMoves<M extends Move>(context: PlanContext, moves: readonly M[]) {
  let accepted = [...moves];
  const refused: Array<{ move: M; reason: string }> = [];
  for (;;) {
    const issues = checkMoves(context, accepted, { enforceCapacity: true, skipBlocked: true });
    // Splits are judged only once everyone who cannot go anyway is out, so one refusal doesn't cause another.
    const hard = issues.map(blocks);
    const failing = issues.map((row, index) => (hard.some(Boolean) ? hard[index]! : row.split.length > 0 || row.conflicts.length > 0));
    if (!failing.some(Boolean)) return { accepted, refused };
    accepted.forEach((move, index) => { if (failing[index]) refused.push({ move, reason: issueSentences(context, move, issues[index]!).join(" ") }); });
    accepted = accepted.filter((_, index) => !failing[index]);
  }
}

/** People who have to end up together: keep-together pairs and, when the type asks, a registration. */
function clusters(context: PlanContext, pool: readonly Seat[]) {
  const parent = pool.map((_, index) => index);
  const find = (index: number): number => (parent[index] === index ? index : (parent[index] = find(parent[index]!)));
  const join = (indexes: number[]) => indexes.forEach((index) => { parent[find(index)] = find(indexes[0]!); });
  for (const rule of context.rules.filter((row) => row.kind === "KEEP_TOGETHER")) {
    join(pool.flatMap((seat, index) => (seat.person === rule.a || seat.person === rule.b ? [index] : [])));
  }
  if (context.type.keepRegistrationsTogether) {
    const byRegistration = new Map<string, number[]>();
    pool.forEach((seat, index) => byRegistration.set(seat.registrationId, [...(byRegistration.get(seat.registrationId) ?? []), index]));
    for (const indexes of byRegistration.values()) join(indexes);
  }
  const found = new Map<number, Seat[]>();
  pool.forEach((seat, index) => found.set(find(index), [...(found.get(find(index)) ?? []), seat]));
  return [...found.values()];
}

/** The groups of the current members a cluster has to be with. */
function anchors(context: PlanContext, cluster: readonly Seat[]) {
  const people = new Set(cluster.map((seat) => seat.person));
  const partners = new Set(context.rules.filter((rule) => rule.kind === "KEEP_TOGETHER").flatMap((rule) => (people.has(rule.a) ? [rule.b] : people.has(rule.b) ? [rule.a] : [])));
  const registrations = new Set(context.type.keepRegistrationsTogether ? cluster.map((seat) => seat.registrationId) : []);
  return [...new Set(context.members.filter((row) => partners.has(row.person) || registrations.has(row.registrationId)).map((row) => row.groupId))];
}

/**
 * Where people with no group of this type could go. Nobody already in a group is moved, no group goes over its
 * capacity (advisory too), and everyone left out comes with why. At most `limit` people are proposed, in whole clusters;
 * `remaining` counts those left for another run. The same input gives the same proposal.
 */
export function proposeFill(context: PlanContext, unassigned: readonly Seat[], limit = Number.POSITIVE_INFINITY) {
  const plain = fill(context, unassigned, limit, false);
  if (!context.rules.some((rule) => rule.kind === "WOULD_LIKE")) return plain;
  // Preferences come after every hard rule: the plan that follows them is used only when it places no fewer people.
  const preferred = fill(context, unassigned, limit, true);
  return preferred.moves.length >= plain.moves.length ? preferred : plain;
}

function fill(context: PlanContext, unassigned: readonly Seat[], limit: number, honorPreferences: boolean) {
  const unplaced: Array<{ seat: Seat; reason: string }> = [];
  const pool = unassigned.filter((seat) => {
    const facts = context.facts.get(seat.attendeeId) ?? { attendeeTypeDefinitionId: null, age: null };
    const problem = hasEligibility(context.type) ? eligibilityProblem(context.type, facts) : null;
    if (problem) unplaced.push({ seat, reason: problem });
    return !problem;
  });
  // Running state, so each cluster is checked against its own rules only. The whole proposal is checked again at the end.
  const size = new Map<string, number>(context.groups.map((group) => [group.id, 0]));
  const groupsOf = new Map<string, Set<string>>();
  const note = (person: string, groupId: string) => groupsOf.set(person, (groupsOf.get(person) ?? new Set()).add(groupId));
  for (const row of context.members) { size.set(row.groupId, (size.get(row.groupId) ?? 0) + 1); note(row.person, row.groupId); }
  for (const row of context.held) note(row.person, row.groupId);
  // Preferences look only at who is counted now, not at places held on cancelled registrations.
  const liveGroupsOf = new Map<string, Set<string>>();
  const noteLive = (person: string, groupId: string) => liveGroupsOf.set(person, (liveGroupsOf.get(person) ?? new Set()).add(groupId));
  for (const row of context.members) noteLive(row.person, row.groupId);
  const roomIn = (group: { id: string; capacity: number }) => group.capacity - (context.reserved?.get(group.id) ?? 0) - size.get(group.id)!;
  const apart = new Map<string, string[]>();
  for (const rule of context.rules.filter((row) => row.kind === "KEEP_APART" && row.a !== row.b)) {
    apart.set(rule.a, [...(apart.get(rule.a) ?? []), rule.b]);
    apart.set(rule.b, [...(apart.get(rule.b) ?? []), rule.a]);
  }
  const work = clusters(context, pool)
    .map((seats) => ({ seats, to: anchors(context, seats) }))
    // Those with only one place to go first, then the largest, while there is most room.
    .sort((left, right) => right.to.length - left.to.length || right.seats.length - left.seats.length || left.seats[0]!.name.localeCompare(right.seats[0]!.name, "en-US"));
  const liked = new Map<string, string[]>();
  for (const rule of honorPreferences ? context.rules.filter((row) => row.kind === "WOULD_LIKE" && row.a !== row.b) : []) {
    liked.set(rule.a, [...(liked.get(rule.a) ?? []), rule.b]);
    liked.set(rule.b, [...(liked.get(rule.b) ?? []), rule.a]);
  }
  const clusterOf = new Map(work.flatMap((cluster) => cluster.seats.map((seat) => [seat.person, cluster] as const)));
  const queue = [...work];
  const done = new Set<(typeof work)[number]>();
  const moves: Move[] = [];
  let remaining = 0;
  while (queue.length > 0) {
    const current = queue.shift()!;
    if (done.has(current)) continue;
    done.add(current);
    const { seats, to } = current;
    // Whoever they would like to be with is placed next, while their group still has room.
    const wanted = seats.flatMap((seat) => liked.get(seat.person) ?? []);
    const waiting = [...new Set(wanted.flatMap((person) => clusterOf.get(person) ?? []))].filter((cluster) => !done.has(cluster));
    queue.unshift(...waiting);
    const withLiked = (groupId: string) => wanted.filter((person) => liveGroupsOf.get(person)?.has(groupId)).length;
    const roomForWaiting = seats.length + waiting.reduce((sum, cluster) => sum + cluster.seats.length, 0);
    const leave = (reason: string) => unplaced.push(...seats.map((seat) => ({ seat, reason })));
    const kept = seats.flatMap((seat) => context.waiting?.get(seat.person) ?? [])[0];
    if (kept) { leave(kept); continue; }
    if (to.length > 1) { leave("The people they have to be with are already in different groups."); continue; }
    if (moves.length + seats.length > limit) {
      if (seats.length > limit) leave(`${seats.length} people have to stay together, more than one run places. Add them by hand.`);
      else remaining += seats.length;
      continue;
    }
    const together = seats.length > 1 ? `the ${seats.length} people who have to stay together` : "them";
    const open = context.groups
      .filter((group) => (to.length === 0 || group.id === to[0]) && seats.length <= roomIn(group))
      .sort((left, right) => withLiked(right.id) - withLiked(left.id)
        || (waiting.length > 0 ? Number(roomIn(right) >= roomForWaiting) - Number(roomIn(left) >= roomForWaiting) : 0)
        || roomIn(right) - roomIn(left)
        || left.name.localeCompare(right.name, "en-US"));
    const people = new Set(seats.map((seat) => seat.person));
    const fit = open.find((group) => seats.every((seat) => (apart.get(seat.person) ?? []).every((partner) => !people.has(partner) && !groupsOf.get(partner)?.has(group.id))));
    if (!fit) {
      leave(open.length === 0 ? `No group they can go in has room for ${together}.` : `A keep-apart rule leaves no group with room for ${together}.`);
      continue;
    }
    size.set(fit.id, size.get(fit.id)! + seats.length);
    for (const seat of seats) { note(seat.person, fit.id); noteLive(seat.person, fit.id); moves.push({ ...seat, groupId: fit.id }); }
  }
  const { accepted, refused } = settleMoves(context, moves);
  return { moves: accepted, unplaced: [...unplaced, ...refused.map(({ move, reason }) => ({ seat: move as Seat, reason }))], remaining };
}
