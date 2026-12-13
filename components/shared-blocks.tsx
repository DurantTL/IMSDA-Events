import { SafeMarkdown } from "@/components/safe-markdown";
import styles from "@/components/shared-blocks.module.css";
import type { Block, BlockDocument } from "@/modules/content-blocks/schema";
import { blockHasVisibleContent, opensInNewTab, webImageSrc, webLinkHref } from "@/modules/content-blocks/web-render";

/**
 * Draws a shared block document on the event web page (#2190). Every value is plain text drawn by React, so it is
 * escaped; text that carries Markdown goes through `SafeMarkdown`, which has no HTML path. Links pass `webLinkHref`
 * and images come from uploaded asset ids through `assetUrl`. The section's own h2 sits above, so block headings are h3.
 */

function LinkOrText({ href, className, children }: { href: string | null; className?: string; children: React.ReactNode }) {
  if (!href) return <>{children}</>;
  return (
    <a href={href} className={className} {...(opensInNewTab(href) ? { target: "_blank", rel: "noopener noreferrer" } : {})}>
      {children}
    </a>
  );
}

function BlockView({ block, assetUrl }: { block: Block; assetUrl: (assetId: string) => string }) {
  switch (block.type) {
    case "header":
      if (!block.title.trim()) return null;
      return (
        <div className={styles.header}>
          <h3>{block.title}</h3>
          {block.subtitle?.trim() && <p className={styles.subtitle}>{block.subtitle}</p>}
        </div>
      );
    case "banner": {
      const src = webImageSrc(assetUrl, block.assetId);
      if (!src) return null;
      const bannerLink = webLinkHref(block.linkUrl);
      // A linked image needs a name, or the link has none: fall back to a plain label.
      const bannerAlt = block.alt.trim() || (bannerLink ? "Banner image (opens a link)" : "");
      return (
        <LinkOrText href={bannerLink}>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img className={styles.banner} src={src} alt={bannerAlt} loading="lazy" decoding="async" />
        </LinkOrText>
      );
    }
    case "message":
      if (!block.markdown.trim()) return null;
      return <SafeMarkdown source={block.markdown} headingTags={["h3", "h4"]} />;
    case "story": {
      const src = block.image ? webImageSrc(assetUrl, block.image.assetId) : null;
      return (
        <div className={styles.story}>
          {src && block.image && (
            // eslint-disable-next-line @next/next/no-img-element
            <img className={styles.storyImage} src={src} alt={block.image.alt} loading="lazy" decoding="async" />
          )}
          {block.heading.trim() && <h3>{block.heading}</h3>}
          <SafeMarkdown source={block.markdown} headingTags={["h4", "h5"]} />
        </div>
      );
    }
    case "gallery": {
      const images = block.images.flatMap((image) => {
        const src = webImageSrc(assetUrl, image.assetId);
        return src ? [{ src, alt: image.alt }] : [];
      });
      if (images.length === 0) return null;
      return (
        <ul className={styles.gallery}>
          {images.map((image, index) => (
            <li key={index}>
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={image.src} alt={image.alt} loading="lazy" decoding="async" />
            </li>
          ))}
        </ul>
      );
    }
    case "scripture":
      if (!block.text.trim()) return null;
      return (
        <blockquote className={styles.scripture}>
          <p>{block.text}</p>
          <cite>{block.reference}</cite>
        </blockquote>
      );
    case "eventList":
      if (!blockHasVisibleContent(block)) return null;
      return (
        <div>
          {block.heading?.trim() && <h3>{block.heading}</h3>}
          <ul className={styles.events}>
            {block.items.filter((item) => item.title.trim() !== "").map((item, index) => (
              <li key={index}>
                <strong><LinkOrText href={webLinkHref(item.url)}>{item.title}</LinkOrText></strong>
                {item.dateText.trim() && <span className={styles.eventDate}>{item.dateText}</span>}
              </li>
            ))}
          </ul>
        </div>
      );
    case "button": {
      const href = webLinkHref(block.url);
      if (!href || !block.label.trim()) return null;
      return <div><LinkOrText href={href} className={styles.button}>{block.label}</LinkOrText></div>;
    }
    case "divider":
      return <hr className={styles.divider} />;
    case "spacer":
      return <div aria-hidden="true" className={block.size === "small" ? styles.spacerSmall : block.size === "large" ? styles.spacerLarge : styles.spacerMedium} />;
    case "footer":
      return block.text.trim() ? <p className={styles.footer}>{block.text}</p> : null;
  }
}

export function SharedBlocks({ document, assetUrl }: { document: BlockDocument; assetUrl: (assetId: string) => string }) {
  return (
    <div className={styles.root}>
      {document.blocks.map((block) => <BlockView block={block} assetUrl={assetUrl} key={block.id} />)}
    </div>
  );
}
