import { BrandLink } from "@/components/brand-link";
import Image from "next/image";
import { ScreenWordsScope } from "@/components/i18n/screen-words";
import { UiWord } from "@/components/i18n/shared-words";
import { BRAND_SYMBOL_PATH } from "@/lib/brand";

export default function PublicManageLoading() {
  return (
    <ScreenWordsScope>
    <main className="public-registration-page public-manage-page">
      <header className="public-registration-header">
        <div className="public-registration-header-inner">
          <BrandLink className="public-registration-brand" wordmark />
        </div>
      </header>
      <section className="public-registration-loading" aria-live="polite">
        <span className="public-registration-loading-mark">
          <Image alt="" aria-hidden="true" height={48} src={BRAND_SYMBOL_PATH} width={48} />
        </span>
        <p className="public-registration-eyebrow"><UiWord text="Private registration" /></p>
        <h1><UiWord text="Loading your registration…" /></h1>
        <p><UiWord text="Checking this private link and preparing the latest details." /></p>
      </section>
    </main>
    </ScreenWordsScope>
  );
}
