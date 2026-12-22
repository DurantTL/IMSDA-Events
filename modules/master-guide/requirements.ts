/**
 * The Master Guide requirement checklist (#1698), pure data and progress rules.
 *
 * Source: the North American Division "Master Guide Requirements" record card, 2024 edition. Wording is kept short and
 * nothing is added that the card does not have. Editions are versioned: a later card is a new entry in
 * `masterGuideEditions`; an existing edition is never rewritten, and a candidate stays on the edition they started on.
 * Item keys are stable names, not card numbers, so recorded progress keeps its meaning across editions.
 */

/** One line a person can record: a date and initials. */
export type RequirementLine = { key: string; label: string; text: string };
/** Lines of which `need` must be recorded ("choose one", "choose three", or all of them). */
export type RequirementGroup = { key: string; label: string; text: string; need: number; options: RequirementChoice[] };
export type RequirementChoice = RequirementLine | RequirementGroup;
export type Requirement = RequirementLine | RequirementGroup;
export type RequirementSection = { key: string; title: string; short: string; requirements: Requirement[] };

export type MasterGuideEdition = {
  id: string;
  cardName: string;
  year: number;
  sourceUrl: string;
  sections: RequirementSection[];
  /** Shown as information only; none of it is recorded. */
  information: { title: string; intro?: string; items: string[] }[];
};

const LETTERS = ["a", "b", "c", "d", "e", "f", "g", "h", "i", "j"];
const NUMERALS = ["i", "ii", "iii", "iv", "v", "vi", "vii", "viii", "ix", "x"];

const lines = (prefix: string, entries: [string, string][], labels: string[] = LETTERS): RequirementLine[] =>
  entries.map(([key, text], index) => ({ key: `${prefix}.${key}`, label: labels[index]!, text }));

const all = (key: string, label: string, text: string, options: RequirementLine[]): RequirementGroup => ({ key, label, text, need: options.length, options });
const choose = (key: string, label: string, need: number, text: string, options: RequirementChoice[]): RequirementGroup => ({ key, label, text, need, options });
const one = (key: string, label: string, text: string): RequirementLine => ({ key, label, text });

const NUMBERED_BRACKETS = ["1)", "2)", "3)"];

const beliefs = lines(
  "spirit.teach-beliefs",
  [
    ["creation", "Creation"],
    ["salvation", "The Experience of Salvation"],
    ["growing-in-christ", "Growing in Christ"],
    ["remnant", "The Remnant and its Mission"],
    ["baptism", "Baptism"],
    ["spiritual-gifts", "Spiritual Gifts and Ministries"],
    ["sabbath", "The Sabbath"],
    ["heavenly-sanctuary", "Christ's Ministry in the Heavenly Sanctuary"],
    ["second-coming", "The Second Coming of Christ"],
    ["death-resurrection", "Death and Resurrection"],
  ],
  NUMERALS,
);

const nad2024: MasterGuideEdition = {
  id: "nad-2024",
  cardName: "North American Division Master Guide Requirements card",
  year: 2024,
  sourceUrl: "https://www.clubministries.org/wp-content/uploads/Master-Guide-Record-Card-Web-Version.pdf",
  sections: [
    {
      key: "prerequisites",
      title: "Prerequisites",
      short: "Prerequisites",
      requirements: [
        one("pre.baptized-member", "1", "Be a baptized member, in regular standing, of the Seventh-day Adventist Church."),
        one("pre.recommendation", "2", "Have a written recommendation from your local church pastor, elder or clerk stating that you are a baptized member in regular standing. Include it in your portfolio."),
        one("pre.age", "3", "Be at least 16 to start the leadership course and at least 18 at completion."),
        one("pre.screening", "4", "Be currently approved by your Conference's child protection screening verification. Under 18: Sterling Volunteers is not required, but you must be supervised by an adult when working with minors."),
        one("pre.mentor-discussion", "5", "With your mentor, prayerfully discuss what it means to be a Master Guide and why you want to become one. Include a one-page report or a two-minute video in your portfolio."),
        choose("pre.basic-staff", "6", 1, "For one of the following, attend the eight seminars and receive the certification:", lines("pre.basic-staff", [
          ["adventurer", "Adventurer Club Basic Staff"],
          ["pathfinder", "Pathfinder Club Basic Staff"],
          ["youth-ministry", "Introduction to Youth Ministry"],
        ], NUMBERED_BRACKETS)),
      ],
    },
    {
      key: "leadership",
      title: "I. Leadership Identity & Growth (Wisdom)",
      short: "I",
      requirements: [
        all("lead.workshops", "1", "Complete each of these Conference-approved leadership training workshops (75 minutes each):", lines("lead.workshop", [
          ["vision", "Vision. Mission. Motivation."],
          ["christian-leadership", "Christian Leadership"],
          ["discipline", "Discipline & Discipleship"],
          ["evangelism", "Child & Youth Evangelism"],
          ["worship", "Creating Effective Worships"],
          ["communication", "Communication: Theory & Practice"],
          ["education", "Education: Theory & Practice"],
          ["resources", "Resources for Creative Instruction"],
        ])),
        one("lead.book-education", "2", "Read or listen to the book Education by Ellen White and do two Share Section options."),
        one("lead.book-leadership", "3", "Read or listen to a book about Christian leadership selected by your Conference and do two Share Section options."),
        all("lead.inventories", "4", "For each of the following, complete a survey or inventory and one Share Section option:", lines("lead.inventory", [
          ["spiritual-gifts", "Spiritual Gifts"],
          ["temperaments", "Temperaments"],
        ])),
        choose("lead.staff-requirement", "5", 1, "Staff requirement: for one year, complete one of the following:", lines("lead.staff", [
          ["coach-abg", "Coach an Adventurer Bible Game (ABG) team through Conference level."],
          ["coach-pbe", "Coach a Bible Bowl or Pathfinder Bible Experience (PBE) team through the Division level."],
          ["active-staff", "Be an active staff member of an Adventurer or Pathfinder Club."],
          ["sabbath-school", "Teach a Kindergarten, Primary, Junior, Earliteen or Youth Sabbath School class."],
        ])),
        all("lead.staff-tasks", "6", "Complete each of the following:", lines("lead.task", [
          ["staff-meetings", "Attend at least 75% of all staff meetings."],
          ["teach-awards-honors", "Teach three Adventurer awards or two Pathfinder honors."],
          ["storytelling", "Have or earn the Christian Storytelling honor."],
        ])),
      ],
    },
    {
      key: "lifestyle",
      title: "II. Lifestyle Development (Stature)",
      short: "II",
      requirements: [
        choose("life.fitness", "1", 1, "Choose one of the following and record your progress:", lines("life.fitness", [
          ["physical-fitness-honor", "Have, earn or teach the Physical Fitness honor."],
          ["sportsman-award", "Have, earn or teach the Sportsman Master award."],
          ["program", "Complete a three-month physical fitness program recommended by your doctor."],
        ])),
        all("life.core-honors", "2", "Have, earn or teach each of the following honors:", lines("life.honor", [
          ["basic-water-safety", "Basic Water Safety"],
          ["camp-safety", "Camp Safety"],
          ["camping-skills-1", "Camping Skills I"],
          ["camping-skills-2", "Camping Skills II"],
          ["temperance", "Temperance"],
        ])),
        choose("life.choice-honors", "3", 3, "Have, earn or teach three of the following honors:", lines("life.honor", [
          ["backpacking", "Backpacking"],
          ["basic-rescue", "Basic Rescue"],
          ["camping-skills-3", "Camping Skills III"],
          ["camping-skills-4", "Camping Skills IV"],
          ["drilling-marching", "Drilling & Marching"],
          ["ecology", "Ecology"],
          ["fire-building-cookery", "Fire Building & Camp Cookery"],
          ["knot-tying", "Knot Tying"],
          ["nutrition", "Nutrition"],
          ["orienteering", "Orienteering"],
        ])),
        one("life.first-aid", "4", "Hold a current Red Cross First Aid & CPR certificate or its equivalent."),
      ],
    },
    {
      key: "spiritual",
      title: "III. Spiritual Growth (Favor with God)",
      short: "III",
      requirements: [
        choose("spirit.gospels", "1", 1, "Choose one of the following and do two Share Section options:", lines("spirit.gospels", [
          ["gospels-desire-of-ages", "Read or listen to the Four Gospels and The Desire of Ages or Humble Hero by Ellen G. White."],
          ["encounter", "Read or listen to the Encounter Plan, Series 1: Christ the Way."],
        ])),
        one("spirit.journal", "2", "Keep a devotional journal for one month, summarizing what you learn and outlining how you are growing in your faith."),
        one("spirit.steps-to-christ", "3", "Read or listen to Steps to Christ by Ellen G. White and do two Share Section options."),
        one("spirit.beliefs-reflection", "4", "Write a one-paragraph personal reflection on each of the 28 Fundamental Beliefs."),
        choose("spirit.teaching", "5", 1, "Choose one of the following:", [
          one("spirit.teach-class", "a", "Teach a three-month Bible class or baptismal study."),
          choose("spirit.teach-beliefs", "b", 5, "Teach five of the following beliefs at a church-approved program:", beliefs),
        ]),
        choose("spirit.sanctuary", "6", 1, "Choose one of the following and do two Share Section options:", lines("spirit.sanctuary", [
          ["honor", "Have or earn the Sanctuary honor."],
          ["workshop", "Attend a Conference-approved workshop about the Sanctuary."],
        ])),
        choose("spirit.heritage", "7", 1, "Choose one of the following and do two Share Section options:", lines("spirit.heritage", [
          ["pioneer-honor", "Have or earn the Adventist Pioneer Heritage honor."],
          ["tell-the-world", "Watch the series Tell the World."],
          ["keepers-of-the-flame", "Watch the series Keepers of the Flame."],
          ["book", "Read or listen to a book on church heritage approved by your Conference."],
        ])),
      ],
    },
    {
      key: "community",
      title: "IV. Community Development (Favor with Man)",
      short: "IV",
      requirements: [
        // The card prints an unclosed quote here (a misprint): `Read a current book about “Leadership Skill 1.` The quote is
        // closed after "1" so the card's words stay as they are.
        one("community.leadership-book", "1", "Read a current book about \"Leadership Skill 1\". Have or earn the Personal Evangelism honor."),
        choose("community.honors", "2", 3, "Have or earn three of the following honors:", lines("community.honor", [
          ["cultural-diversity", "Cultural Diversity Appreciation"],
          ["peacemaker", "Peacemaker"],
          ["social-media", "Social Media"],
          ["outreach", "One Outreach honor not previously earned"],
          ["household-arts", "One Household Arts honor not previously earned"],
        ])),
        one("community.social-events", "3", "Participate in organizing three social or fellowship events with your local church."),
        choose("community.service", "4", 1, "Choose one of the following and, when possible, involve your club or youth group:", lines("community.service", [
          ["project", "Meet with your local church ACS/ADRA coordinator, local government agency, non-profit or other organization and participate in a community service project."],
          ["outreach", "Work in an outreach initiative with your local ACS/ADRA coordinator for at least three months."],
          ["disaster-response", "Complete Disaster Response Training through the Adventist Learning Community or any other disaster training from ACS/ADRA or your local government."],
        ])),
      ],
    },
  ],
  information: [
    {
      title: "Share Section",
      intro: "Share what you are learning. Include evidence in your portfolio.",
      items: [
        "Write three inspirational cards and give them to a friend that does not attend church.",
        "Post three of your favorite quotes (with brief commentary) on social media or a personal blog. Record a video or podcast summarizing three ideas you learned and post it online.",
        "Discuss with a group three concepts you can apply to evangelism. Present a devotional to your club or youth group.",
        "Share in another creative way approved by your Conference.",
      ],
    },
    {
      title: "Final Investiture check-off list",
      items: [
        "Have a written recommendation from your local pastor, head elder or church clerk, stating that you are a baptized member in regular standing.",
        "Complete all requirements of the Master Guide curriculum and pass a portfolio review (see Manual) conducted by your Conference.",
        "Have a current Child Protection Course and Sterling Volunteers approval and be approved by your Conference.",
      ],
    },
    {
      title: "Documentation",
      items: [
        "The curriculum must be completed in a minimum of one year and a maximum of three years.",
        "All candidates must document all work in a portfolio.",
        "Curriculum completion is under the supervision of the conference Youth, Pathfinder or Adventurer Director, or their designated Master Guide representative.",
      ],
    },
  ],
};

export const masterGuideEditions: Record<string, MasterGuideEdition> = { [nad2024.id]: nad2024 };
export const CURRENT_MASTER_GUIDE_EDITION = nad2024.id;

export function masterGuideEdition(id: string): MasterGuideEdition | null {
  return Object.prototype.hasOwnProperty.call(masterGuideEditions, id) ? masterGuideEditions[id]! : null;
}

export function isRequirementGroup(choice: RequirementChoice): choice is RequirementGroup {
  return "options" in choice;
}

function linesOf(choice: RequirementChoice): RequirementLine[] {
  return isRequirementGroup(choice) ? choice.options.flatMap(linesOf) : [choice];
}

/** Every line of an edition that can be recorded. */
export function requirementLines(edition: MasterGuideEdition): RequirementLine[] {
  return edition.sections.flatMap((section) => section.requirements.flatMap(linesOf));
}

export function findRequirementLine(editionId: string, itemKey: string): RequirementLine | null {
  const edition = masterGuideEdition(editionId);
  return edition ? requirementLines(edition).find((line) => line.key === itemKey) ?? null : null;
}

/** A group is done when enough of its options are; a line when it is recorded. */
export function choiceDone(choice: RequirementChoice, recorded: ReadonlySet<string>): boolean {
  if (!isRequirementGroup(choice)) return recorded.has(choice.key);
  return groupCount(choice, recorded) >= choice.need;
}

export function groupCount(group: RequirementGroup, recorded: ReadonlySet<string>): number {
  return group.options.filter((option) => choiceDone(option, recorded)).length;
}

export type ChecklistProgress = {
  done: number;
  total: number;
  sections: { key: string; title: string; done: number; total: number }[];
  /** Short names of what is still missing, like "III 5". */
  missing: { section: string; labels: string[] }[];
};

/** Progress counted in the card's numbered requirements. Nothing here gates an approval. */
export function checklistProgress(editionId: string, itemKeys: Iterable<string>): ChecklistProgress {
  const edition = masterGuideEdition(editionId);
  const recorded = new Set(itemKeys);
  const sections = (edition?.sections ?? []).map((section) => {
    const open = section.requirements.filter((requirement) => !choiceDone(requirement, recorded));
    return { key: section.key, title: section.title, total: section.requirements.length, done: section.requirements.length - open.length, missing: open.map((requirement) => requirement.label) };
  });
  return {
    done: sections.reduce((sum, section) => sum + section.done, 0),
    total: sections.reduce((sum, section) => sum + section.total, 0),
    sections: sections.map(({ key, title, done, total }) => ({ key, title, done, total })),
    missing: sections.filter((section) => section.missing.length > 0).map((section) => ({ section: section.title, labels: section.missing })),
  };
}

export const MASTER_GUIDE_INITIALS_MAX_LENGTH = 8;

/** What is recorded against one line. */
export type ChecklistRecord = { itemKey: string; completedOn: string; initials: string };
