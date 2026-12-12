import Link from "next/link";
import styles from "./club-card-payments-guide.module.css";

/**
 * The club's card payments setup guide (#2149). Plain words for a club director: no technical terms.
 *
 * To replace a picture placeholder, put the screenshot in `public/help/club-card-payments/` and swap the step's
 * `picture` text for an <Image> in the step list below. To fill in the contact, edit `conferenceContactPlaceholder`.
 */
export const conferenceContactPlaceholder = "[Contact placeholder: the conference person's name, email and phone number go here]";

export const cardPaymentsGuideSteps = [
  {
    title: "Talk to your church treasurer",
    body: "Card payments from your club's families go into your local church's own payment account, not the conference's. Ask your church treasurer if the church agrees, and who will sign in to the church's account (Square, Stripe or PayPal).",
    picture: "[Screenshot: the Card payments page before anything is connected]",
  },
  {
    title: "Sign in to your church's payment account",
    body: "With your treasurer, or using the details they give you, sign in to the church's account with the payment company the church uses. Stay signed in, then come back to this page.",
    picture: "[Screenshot: the payment company's sign-in page]",
  },
  {
    title: "Press Connect",
    body: "On the Card payments page, press the Connect button for your church's payment company. The company asks you to allow this site to take payments for the church. Read it, then choose to allow it.",
    picture: "[Screenshot: the Connect button and the company's allow page]",
  },
  {
    title: "Wait for the conference to approve",
    body: "The conference approves each connection. The Card payments page shows \"Waiting for conference approval\" until then. You do not need to do anything. Card payments stay off for your families until it is approved.",
    picture: "[Screenshot: the Card payments page showing the waiting-for-approval status]",
  },
  {
    title: "Take a small test payment",
    body: "Once the page shows \"Approved\", press Open charges, make a small charge, and pay it yourself with your own card. Check that it shows as paid on the charges page and in your church's payment account. Then you are ready to use it.",
    picture: "[Screenshot: a paid test charge on the Charges page]",
  },
] as const;

/** The step-by-step setup guide. `pictures` adds a marked placeholder under each step; `helpLink` links to the Help page. */
export function ClubCardPaymentsGuide({ organizationId, pictures, helpLink }: { organizationId: string; pictures: boolean; helpLink: boolean }) {
  const base = `/account/clubs/${organizationId}`;
  return (
    <section aria-labelledby="card-payments-guide-heading" className={styles.guide}>
      <h3 className={styles.title} id="card-payments-guide-heading">How to set up card payments</h3>
      <p className={styles.intro}>Five steps. Most clubs finish them in one sitting with their church treasurer.</p>
      <ol className={styles.steps}>
        {cardPaymentsGuideSteps.map((step) => (
          <li className={styles.step} key={step.title}>
            <h4 className={styles.stepTitle}>{step.title}</h4>
            <p className={styles.stepBody}>{step.body}</p>
            {pictures && <figure aria-label="Picture to come" className={styles.placeholder}>{step.picture}</figure>}
          </li>
        ))}
      </ol>
      <div className={styles.help}>
        <h4 className={styles.helpTitle}>Need help?</h4>
        <p className={styles.contact}>{`Ask the conference: ${conferenceContactPlaceholder}`}</p>
      </div>
      {helpLink && (
        <div className={styles.actions}>
          <Link className="secondary-button" href={`${base}/card-payments/help`}>Open the full help page with pictures</Link>
        </div>
      )}
    </section>
  );
}
