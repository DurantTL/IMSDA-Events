import { ArrowLeft, CircleAlert } from "lucide-react";
import Link from "next/link";
import { PublicSiteBar } from "@/components/public-site-bar";
import homeStyles from "@/components/public-home-page.module.css";
import styles from "./event-page.module.css";
import { ScreenWordsScope } from "@/components/i18n/screen-words";
import { UiWord } from "@/components/i18n/shared-words";

export default function PublicEventNotFound() {
  return (
    <ScreenWordsScope>
    <main className={`public-registration-page public-event-page ${homeStyles.page} ${styles.eventPage}`}>
      <PublicSiteBar />
      <section className="public-registration-not-found">
        <span><CircleAlert size={32} aria-hidden="true" /></span>
        <p className="public-registration-eyebrow"><UiWord text="Event unavailable" /></p>
        <h1><UiWord text="This event page is not published" /></h1>
        <p><UiWord text="The link may be incorrect or event registration may not be available yet." /></p>
        <Link className="public-event-not-found-link" href="/events">
          <ArrowLeft size={16} aria-hidden="true" /> <UiWord text="Browse events" />
        </Link>
      </section>
    </main>
    </ScreenWordsScope>
  );
}
