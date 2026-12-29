/** Pure: the subject and plain-text body of the two-step sign-in reminder a Clubs Administrator sends (#1410). */
export function twoStepReminderEmail(input: {
  name: string;
  email: string;
  clubNames: readonly string[];
  portalUrl: string;
  helpEmail: string | null;
  productName: string;
  googleSignIn: boolean;
}) {
  const firstName = input.name.trim().split(/\s+/)[0] || "there";
  const club = input.clubNames.length === 1 ? input.clubNames[0]! : "your clubs";
  const bodyText = [
    `Hi ${firstName},`,
    "",
    `Your account is ready, but one step is left before you can open ${club}: two-step sign-in. Club pages hold records about young people, so it's required. It takes about two minutes.`,
    "",
    `1. Open ${input.portalUrl}`,
    `2. Sign in with ${input.email}.${input.googleSignIn ? " If you use Google, choose the Google account with this same address." : ""}`,
    "3. If you see \"Check your email\", enter the six-digit code we send. No code, or it says none has been sent? Choose \"Send a new code\".",
    "4. Follow the two-step sign-in screen. If it doesn't open, choose \"Set up two-step sign-in\". Your phone or computer's fingerprint, face or PIN is easiest, or use an authenticator app.",
    "",
    ...(input.helpEmail ? [`Trouble signing in or setting up? ${input.helpEmail}`, ""] : []),
    "Already done it? You can ignore this email.",
    "",
    input.productName,
  ].join("\n");
  return { subject: `Finish two-step sign-in to open ${club}`, bodyText };
}
