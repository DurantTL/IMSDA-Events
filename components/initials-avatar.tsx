import styles from "./initials-avatar.module.css";

const tints = [styles.navy, styles.purple, styles.green, styles.coral, styles.gold];

/** The same name always gets the same color. Decoration only: the name is always written beside it. */
function tintFor(name: string) {
  let sum = 0;
  for (const letter of name) sum = (sum * 31 + (letter.codePointAt(0) ?? 0)) % 100_000;
  return tints[sum % tints.length];
}

/** The first letters of up to two words of a name, or "?". */
export function initialsFor(name: string) {
  return name.trim().split(/\s+/).map((part) => part[0]?.toUpperCase() ?? "").slice(0, 2).join("") || "?";
}

/** The colored initials the community and club groups share, with the person's photo over them when they allow it. `tile` is the rounded square used for groups. */
export function InitialsAvatar({ name, initials, photo = null, small = false, tile = false }: { name: string; initials: string; photo?: string | null; small?: boolean; tile?: boolean }) {
  const classes = [styles.avatar, tintFor(name), small ? styles.small : "", tile ? styles.tile : ""].filter(Boolean).join(" ");
  return <span aria-hidden="true" className={classes} translate="no">
    {initials}
    {/* Over the initials: with an empty alt, a picture that is refused or fails leaves them showing. */}
    {/* eslint-disable-next-line @next/next/no-img-element -- a signed-in route, never optimized or copied */}
    {photo && <img alt="" className={styles.photo} loading="lazy" src={photo} />}
  </span>;
}
