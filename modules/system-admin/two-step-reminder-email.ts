/** Pure: the subject and plain-text body of the two-step sign-in reminder a Clubs Administrator sends (#1410). */
export function twoStepReminderEmail(input: {
  name: string;
  email: string;
  clubNames: readonly string[];
  portalUrl: string;
  helpEmail: string | null;
  productName: string;
}) {
  const firstName = input.name.trim().split(/\s+/)[0] || "there";
  const club = input.clubNames.length === 1 ? input.clubNames[0]! : "your clubs";
  const bodyText = [
    `Hi ${firstName},`,
    "",
    `Your account is ready, but one step is left before you can open ${club}: two-step sign-in. Club pages hold records about young people, so it's required. It takes about two minutes.`,
    "",
    `1. Open ${input.portalUrl}`,
    `2. Sign in with ${input.email}. If we email you a code, enter it.`,
    "3. Choose \"Set up two-step sign-in\" and follow the screen. Your phone or computer's fingerprint, face or PIN is easiest, or use an authenticator app.",
    "",
    ...(input.helpEmail ? [`Trouble signing in or setting up? ${input.helpEmail}`, ""] : []),
    "Already done it? You can ignore this email.",
    "",
    input.productName,
  ].join("\n");
  return { subject: `Finish two-step sign-in to open ${club}`, bodyText };
}
