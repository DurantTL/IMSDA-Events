import { PublicSiteBar } from "@/components/public-site-bar";
import Image from "next/image";
import { BRAND_SYMBOL_PATH } from "@/lib/brand";
import { EventLoadingTransition } from "@/components/event-loading-transition";
import homeStyles from "@/components/public-home-page.module.css";
import styles from "./event-page.module.css";
import { ScreenWordsScope } from "@/components/i18n/screen-words";
import { UiWord } from "@/components/i18n/shared-words";

export default function PublicEventLoading() {
  return (
    <ScreenWordsScope>
    <main className={`public-registration-page public-event-page ${homeStyles.page} ${styles.eventPage}`} aria-busy="true">
      <PublicSiteBar current="events" currentKind="location" />
      <EventLoadingTransition>
      <section className="public-registration-loading" role="status" aria-live="polite">
        <span className="public-registration-loading-mark"><Image alt="" aria-hidden="true" height={48} src={BRAND_SYMBOL_PATH} width={48} /></span>
        <h1><UiWord text="Loading event details…" /></h1>
        <p><UiWord text="We’re checking registration dates, availability, and published forms." /></p>
      </section>
      </EventLoadingTransition>
    </main>
    </ScreenWordsScope>
  );
}
