"use client";

import { useState } from "react";
import { HeaderImageGenerator } from "@/components/header-image-generator";
import { applyRegistrationLook, matchRegistrationLook, REGISTRATION_LOOKS } from "@/modules/registration-themes/looks";
import Link from "next/link";
import { Palette } from "lucide-react";
import { checkThemeContrast } from "@/modules/registration-themes/contrast";
import type { RegistrationThemeEditorState, RegistrationThemeImageChoice, RegistrationThemeVersionView } from "@/modules/registration-themes/repository";
import { themeCssVariables } from "@/modules/registration-themes/resolve";
import {
  PLATFORM_DEFAULT_THEME,
  THEME_ALT_MAX,
  THEME_BUTTON_RADII,
  THEME_COLOR_KEYS,
  THEME_FONT_KEYS,
  THEME_FONT_LABELS,
  THEME_HERO_FOCUS_POSITIONS,
  type RegistrationThemeTokens,
  type ThemeHeroFocus,
  type ThemeColorKey,
} from "@/modules/registration-themes/tokens";
import { THEME_IMAGE_LIMITS, tokensAfterImagePick } from "@/modules/registration-themes/assets";
import { FormMessage, notSavedMessage, savedMessage } from "@/components/form-message";
import { useConfirm } from "@/components/use-confirm";
import { useUnsavedChangesGuard } from "@/components/use-unsaved-changes-guard";
import styles from "./registration-theme-panel.module.css";

const HEX = /^#[0-9a-fA-F]{6}$/;

const COLOR_LABELS: Record<ThemeColorKey, string> = {
  primary: "Main color (buttons, links, headings)",
  accent: "Accent (focus and selected options)",
  surface: "Card background",
  text: "Text",
  muted: "Hint text",
  success: "Success",
  warning: "Warning",
  error: "Error",
  pageBackground: "Page background",
};

const WIDTH_OPTIONS = [["narrow", "Narrow"], ["standard", "Standard"], ["wide", "Wide"]] as const;
const DENSITY_OPTIONS = [["comfortable", "Comfortable"], ["compact", "Compact"]] as const;
const RADIUS_OPTIONS = [["square", "Square corners"], ["soft", "Soft corners"], ["round", "Round corners"]] as const;
const SHADOW_OPTIONS = [["none", "No shadow"], ["subtle", "Subtle shadow"], ["raised", "Raised shadow"]] as const;
const BUTTON_OPTIONS = [["rounded", "Rounded"], ["pill", "Pill"], ["square", "Square"]] as const;

const formatDay = (iso: string | null) => (iso ? new Date(iso).toLocaleDateString("en-US", { timeZone: "UTC", month: "short", day: "numeric", year: "numeric" }) : "");

function describeVersion(version: RegistrationThemeVersionView) {
  const who = version.publishedByName ?? "an event administrator";
  return `Version ${version.versionNumber}, published ${formatDay(version.publishedAt)} by ${who}`;
}

function startingTokens(state: RegistrationThemeEditorState): RegistrationThemeTokens {
  return state.draft?.tokens ?? state.published?.tokens ?? PLATFORM_DEFAULT_THEME;
}

type ImageIds = { logoAssetId: string | null; heroAssetId: string | null };

function startingIds(state: RegistrationThemeEditorState): ImageIds {
  const source = state.draft ?? state.published;
  return { logoAssetId: source?.logoAssetId ?? null, heroAssetId: source?.heroAssetId ?? null };
}

/** The staff inline URL of one of the event's uploads, for thumbnails and the sample. */
const staffImageUrl = (eventId: string, assetId: string) => `/api/events/${encodeURIComponent(eventId)}/assets/${encodeURIComponent(assetId)}?disposition=inline`;

const FOCUS_OPTIONS: [ThemeHeroFocus, string][] = [["top", "Top"], ["center", "Center"], ["bottom", "Bottom"]];

const formatSize = (bytes: number) => (bytes >= 1024 * 1024 ? `${(bytes / (1024 * 1024)).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`);

type ChoiceKey = "headingFont" | "bodyFont" | "contentWidth" | "density" | "cardRadius" | "shadow" | "buttonShape";

/**
 * The event's registration look (#283): colors, system fonts and layout choices that restyle the registration form, the
 * embedded form, the confirmation, the finish-registration link and the form builder preview. Event administrators only
 * (the page checks CONFIGURE_EVENT; the route checks again). Editing changes only a draft; the public sees a look after Publish.
 */
export function RegistrationThemePanel({ eventId, initialState }: { eventId: string; initialState: RegistrationThemeEditorState }) {
  const [state, setState] = useState(initialState);
  const [tokens, setTokens] = useState<RegistrationThemeTokens>(() => startingTokens(initialState));
  const [saved, setSaved] = useState<RegistrationThemeTokens>(() => startingTokens(initialState));
  // What is typed in the two description boxes (a blank or spaces-only box is "no description" in the tokens).
  const [altText, setAltText] = useState(() => ({ logo: startingTokens(initialState).logoAlt ?? "", hero: startingTokens(initialState).heroAlt ?? "" }));
  const [ids, setIds] = useState<ImageIds>(() => startingIds(initialState));
  const [savedIds, setSavedIds] = useState<ImageIds>(() => startingIds(initialState));
  const [hexText, setHexText] = useState<Record<ThemeColorKey, string>>(() => ({ ...startingTokens(initialState) } as Record<ThemeColorKey, string>));
  const { confirm: askConfirm, confirmDialog } = useConfirm();
  // The colour and font controls sit behind "Customize colors and fonts". They start open only for a look that is not one of the ready-made ones.
  const [customizeOpen, setCustomizeOpen] = useState(() => matchRegistrationLook(startingTokens(initialState)) === null);
  // Which button is working: it reads its "…ing" label and is aria-busy until the answer comes back.
  const [pending, setPending] = useState<"save" | "publish" | "discard" | "revert" | "club" | null>(null);
  const busy = pending !== null;
  // One message slot under the buttons (B10): "Saved. ..." or "Not saved: ...".
  const [message, setMessage] = useState<{ tone: "success" | "error"; text: string } | null>(null);

  const dirty = JSON.stringify(tokens) !== JSON.stringify(saved) || JSON.stringify(ids) !== JSON.stringify(savedIds);
  useUnsavedChangesGuard(dirty);
  const report = checkThemeContrast(tokens);
  const matchedLook = matchRegistrationLook(tokens);
  const hexProblems = THEME_COLOR_KEYS.filter((key) => !HEX.test(hexText[key]));
  const altProblems = {
    logo: ids.logoAssetId !== null && !tokens.logoAlt,
    hero: ids.heroAssetId !== null && !tokens.heroAlt,
  };
  const hasAltProblem = altProblems.logo || altProblems.hero;
  const hasDraftToPublish = Boolean(state.draft) && !dirty;
  const publishBlocker = hexProblems.length > 0
    ? "Fix the color values marked below first."
    : hasAltProblem
      ? "Describe the logo or banner you chose first."
    : dirty
      ? "Save the draft first. Publish uses the saved draft."
      : !state.draft
        ? "There is no saved draft to publish."
        : report.passes
          ? ""
          : `${report.failing.length} readability ${report.failing.length === 1 ? "check fails" : "checks fail"}: ${report.failing.map((check) => check.label).join("; ")}.`;

  function setColor(key: ThemeColorKey, value: string) {
    setHexText((current) => ({ ...current, [key]: value }));
    if (HEX.test(value)) setTokens((current) => ({ ...current, [key]: value.toLowerCase() }));
  }
  function pickLook(key: string) {
    const look = REGISTRATION_LOOKS.find((item) => item.key === key);
    if (!look) return;
    const next = applyRegistrationLook(tokens, look);
    setTokens(next);
    setHexText({ ...next } as Record<ThemeColorKey, string>);
    setMessage(null);
  }
  function setChoice(key: ChoiceKey, value: string) {
    setTokens((current) => ({ ...current, [key]: value }) as RegistrationThemeTokens);
  }
  function pickImage(kind: "logo" | "hero", assetId: string | null) {
    setIds((current) => (kind === "logo" ? { ...current, logoAssetId: assetId } : { ...current, heroAssetId: assetId }));
    // A description belongs to one picture: choosing none drops it, and a new picture starts with an empty one.
    setTokens((current) => tokensAfterImagePick(current, kind, assetId));
    // The typed box goes with the saved value, so it never shows a description the tokens no longer hold.
    setAltText((current) => ({ ...current, [kind]: "" }));
  }
  function setAlt(kind: "logo" | "hero", value: string) {
    const key = kind === "logo" ? "logoAlt" : "heroAlt";
    setTokens((current) => {
      const next = { ...current };
      if (value.trim()) next[key] = value; else delete next[key];
      return next;
    });
    setAltText((current) => ({ ...current, [kind]: value }));
  }
  function load(next: RegistrationThemeEditorState) {
    const start = startingTokens(next);
    setState(next);
    setTokens(start);
    setSaved(start);
    setIds(startingIds(next));
    setSavedIds(startingIds(next));
    setAltText({ logo: start.logoAlt ?? "", hero: start.heroAlt ?? "" });
    setHexText({ ...start } as Record<ThemeColorKey, string>);
  }

  async function send(kind: NonNullable<typeof pending>, method: "PUT" | "POST", body: unknown, success: string, fallback: string) {
    setPending(kind);
    setMessage(null);
    try {
      const response = await fetch(`/api/events/${encodeURIComponent(eventId)}/registration-theme`, {
        method,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const result = await response.json().catch(() => ({})) as { theme?: RegistrationThemeEditorState; message?: string; failing?: { label: string; ratio: number; minimum: number }[] };
      if (!response.ok || !result.theme) {
        const lines = (result.failing ?? []).map((check) => `${check.label}: ${check.ratio}:1, needs ${check.minimum}:1`);
        setMessage({ tone: "error", text: notSavedMessage(`${result.message ?? fallback}${lines.length > 0 ? ` ${lines.join("; ")}.` : ""}`) });
        return;
      }
      load(result.theme);
      setMessage({ tone: "success", text: success });
    } catch {
      setMessage({ tone: "error", text: notSavedMessage("We couldn't reach the server. Nothing was changed.") });
    } finally {
      setPending(null);
    }
  }

  // The club-email switch saves at once and never touches the draft being edited (so it does not reload the editor).
  async function setClubEmails(enabled: boolean) {
    setPending("club");
    setMessage(null);
    try {
      const response = await fetch(`/api/events/${encodeURIComponent(eventId)}/registration-theme`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ clubEmailsUseRegistrationLook: enabled }),
      });
      const result = await response.json().catch(() => ({})) as { theme?: RegistrationThemeEditorState; message?: string };
      if (!response.ok || !result.theme) {
        setMessage({ tone: "error", text: notSavedMessage(result.message ?? "The club email setting couldn't be saved.") });
        return;
      }
      const clubEmailsUseRegistrationLook = result.theme.clubEmailsUseRegistrationLook;
      setState((current) => ({ ...current, clubEmailsUseRegistrationLook }));
      setMessage({ tone: "success", text: savedMessage(clubEmailsUseRegistrationLook ? "Club emails now use this look." : "Club emails use the standard club header.") });
    } catch {
      setMessage({ tone: "error", text: notSavedMessage("We couldn't reach the server. Nothing was changed.") });
    } finally {
      setPending(null);
    }
  }

  const saveDraft = () => send("save", "PUT", { tokens, ...ids }, savedMessage("The public form still shows the published look."), "The look couldn't be saved.");
  const publish = () => send("publish", "POST", { action: "publish" }, "Saved. Published: the registration form now uses this look.", "The look couldn't be published.");
  async function discard() {
    const confirmed = await askConfirm({
      title: "Discard the draft look",
      confirmLabel: "Discard draft",
      destructive: true,
      body: <p>The saved draft (version {state.draft?.versionNumber}) is deleted. The look the public sees does not change.</p>,
    });
    if (confirmed) await send("discard", "POST", { action: "discard" }, "Saved. Draft discarded; the published look is unchanged.", "The draft couldn't be discarded.");
  }
  async function revert() {
    const confirmed = await askConfirm({
      title: "Use the platform look",
      confirmLabel: "Use platform look",
      destructive: true,
      body: <p>The registration form, embedded form, confirmation and finish-registration link go back to the platform look right away. The published version stays in the history.</p>,
    });
    if (confirmed) await send("revert", "POST", { action: "revert" }, "Saved. This event now uses the platform look.", "The look couldn't be reset.");
  }

  const sampleStyle = themeCssVariables(tokens);
  const published = state.published;

  return (
    <section className="panel" aria-labelledby="registration-theme-heading" id="registration-look">
      <div className="section-heading">
        <div>
          <p className="eyebrow">Public registration</p>
          <h3 id="registration-theme-heading"><Palette aria-hidden="true" size={18} /> Registration look</h3>
          <p>
            Platform default → this event&apos;s published look. Used on the registration form, the embedded form, the confirmation,
            the finish-registration link and the form builder preview.
          </p>
          <p>
            The published look (its colors, and its logo or the event name) is also used in this event&apos;s emails. Club emails keep
            the standard club header unless you turn on the switch below. Email already sent keeps the look it was sent with.
          </p>
        </div>
      </div>

      <p className={styles.status} data-testid="registration-theme-status">
        {published ? describeVersion(published) : "This event uses the platform look."}
        {state.draft ? ` A draft (version ${state.draft.versionNumber}) is saved and not public yet.` : ""}
      </p>
      {published && (!published.tokens || !checkThemeContrast(published.tokens).passes) ? (
        <p className={styles.status} data-testid="registration-theme-fallback">
          The published look no longer passes every check, so the public pages show the platform look instead. Save and publish a look that passes.
        </p>
      ) : null}


      <div className={styles.layout}>
        <form className={`form-stack ${styles.controls}`} onSubmit={(event) => { event.preventDefault(); void saveDraft(); }}>
          <fieldset className={styles.group}>
            <legend>Ready-made looks</legend>
            <p className={styles.help}>Pick one to fill in every color and style setting at once. Each one passes the readability checks. Nothing goes public until you publish.</p>
            <div className={styles.looks}>
              {REGISTRATION_LOOKS.map((look) => {
                const chosen = matchedLook?.key === look.key;
                return (
                  <label className={`${styles.look} ${chosen ? styles.lookChosen : ""}`} key={look.key}>
                    <input checked={chosen} name="registration-look" type="radio" value={look.key} onChange={() => pickLook(look.key)} />
                    <span aria-hidden="true" className={styles.lookPreview} style={{ background: look.tokens.pageBackground, borderRadius: look.tokens.cardRadius === "square" ? "4px" : "10px" }}>
                      <span className={styles.lookBar} style={{ background: look.tokens.primary }} />
                      <span className={styles.lookBar} style={{ background: look.tokens.muted, width: "80%" }} />
                      <span className={styles.lookButton} style={{ background: look.tokens.primary, borderRadius: THEME_BUTTON_RADII[look.tokens.buttonShape] }}>Register</span>
                    </span>
                    <strong>{look.name}</strong>
                    <small>{look.description}</small>
                  </label>
                );
              })}
            </div>
            <p className={styles.help} data-testid="registration-look-current">
              {matchedLook ? `Current look: ${matchedLook.name}.` : "Current look: Custom (you changed a color or style setting)."}
            </p>
          </fieldset>

          <details className={styles.customize} data-testid="registration-look-customize" open={customizeOpen} onToggle={(event) => setCustomizeOpen(event.currentTarget.open)}>
            <summary>Customize colors and fonts</summary>
          <fieldset className={styles.group}>
            <legend>Colors</legend>
            {THEME_COLOR_KEYS.map((key) => {
              const invalid = !HEX.test(hexText[key]);
              return (
                <div className={styles.colorRow} key={key}>
                  <label htmlFor={`theme-${key}-hex`}>{COLOR_LABELS[key]}</label>
                  <input aria-label={`${COLOR_LABELS[key]} picker`} className={styles.swatch} type="color" value={tokens[key]} onChange={(event) => setColor(key, event.target.value)} />
                  <input
                    aria-describedby={invalid ? `theme-${key}-error` : undefined}
                    aria-invalid={invalid}
                    autoComplete="off"
                    id={`theme-${key}-hex`}
                    maxLength={7}
                    spellCheck={false}
                    type="text"
                    value={hexText[key]}
                    onChange={(event) => setColor(key, event.target.value)}
                  />
                  {invalid && <small className={styles.fieldError} id={`theme-${key}-error`}>Use a six-digit hex color such as #003b5c.</small>}
                </div>
              );
            })}
          </fieldset>

          <fieldset className={styles.group}>
            <legend>Fonts and layout</legend>
            <label>Heading font
              <select value={tokens.headingFont} onChange={(event) => setChoice("headingFont", event.target.value)}>
                {THEME_FONT_KEYS.map((key) => <option key={key} value={key}>{THEME_FONT_LABELS[key]}</option>)}
              </select>
            </label>
            <label>Body font
              <select value={tokens.bodyFont} onChange={(event) => setChoice("bodyFont", event.target.value)}>
                {THEME_FONT_KEYS.map((key) => <option key={key} value={key}>{THEME_FONT_LABELS[key]}</option>)}
              </select>
            </label>
            <label>Content width
              <select value={tokens.contentWidth} onChange={(event) => setChoice("contentWidth", event.target.value)}>
                {WIDTH_OPTIONS.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
              </select>
            </label>
            <label>Spacing
              <select value={tokens.density} onChange={(event) => setChoice("density", event.target.value)}>
                {DENSITY_OPTIONS.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
              </select>
            </label>
            <label>Card corners
              <select value={tokens.cardRadius} onChange={(event) => setChoice("cardRadius", event.target.value)}>
                {RADIUS_OPTIONS.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
              </select>
            </label>
            <label>Card shadow
              <select value={tokens.shadow} onChange={(event) => setChoice("shadow", event.target.value)}>
                {SHADOW_OPTIONS.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
              </select>
            </label>
            <label>Button shape
              <select value={tokens.buttonShape} onChange={(event) => setChoice("buttonShape", event.target.value)}>
                {BUTTON_OPTIONS.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
              </select>
            </label>
            <small className={styles.help}>Fonts are the ones every device already has. Nothing is downloaded.</small>
          </fieldset>

          </details>

          <fieldset className={styles.group}>
            <legend>Logo and banner</legend>
            <ImagePicker
              kind="logo"
              legend="Logo"
              help={`A PNG, JPEG or WebP picture, ${formatSize(THEME_IMAGE_LIMITS.logo.maxBytes)} or smaller and at least ${THEME_IMAGE_LIMITS.logo.minWidth} by ${THEME_IMAGE_LIMITS.logo.minHeight} pixels. It sits on a light tile at the top of the form.`}
              images={state.images}
              eventId={eventId}
              value={ids.logoAssetId}
              onChange={(assetId) => pickImage("logo", assetId)}
            />
            {ids.logoAssetId && (
              <div className={styles.altField}>
                <label htmlFor="theme-logo-alt">Logo description (required)</label>
                <input aria-describedby={altProblems.logo ? "theme-logo-alt-help theme-logo-alt-error" : "theme-logo-alt-help"} aria-invalid={altProblems.logo} aria-required="true" autoComplete="off" id="theme-logo-alt" maxLength={THEME_ALT_MAX} type="text" value={altText.logo} onChange={(event) => setAlt("logo", event.target.value)} />
                <small className={styles.help} id="theme-logo-alt-help">What a screen reader says for the logo, such as the name on it. Up to {THEME_ALT_MAX} characters.</small>
                {altProblems.logo && <small className={styles.fieldError} id="theme-logo-alt-error">Describe the logo to save it.</small>}
              </div>
            )}
            <ImagePicker
              kind="hero"
              legend="Banner"
              help={`A wide PNG, JPEG or WebP picture, ${formatSize(THEME_IMAGE_LIMITS.hero.maxBytes)} or smaller and at least ${THEME_IMAGE_LIMITS.hero.minWidth} by ${THEME_IMAGE_LIMITS.hero.minHeight} pixels. It shows as its own strip above the event name, never behind text.`}
              images={state.images}
              eventId={eventId}
              value={ids.heroAssetId}
              onChange={(assetId) => pickImage("hero", assetId)}
            />
            {/* Shown only when the platform has an OpenAI key and the person may use it; the server decides. */}
            <HeaderImageGenerator
              eventId={eventId}
              onChoose={({ asset, altText: suggested }) => {
                setState((current) => ({
                  ...current,
                  images: [{ id: asset.id, name: asset.displayName, contentType: asset.contentType, byteSize: asset.byteSize, url: asset.url }, ...current.images.filter((image) => image.id !== asset.id)],
                }));
                pickImage("hero", asset.id);
                if (suggested) setAlt("hero", suggested);
              }}
            />
            {ids.heroAssetId && (
              <>
                <div className={styles.altField}>
                  <label htmlFor="theme-hero-alt">Banner description (required)</label>
                  <input aria-describedby={altProblems.hero ? "theme-hero-alt-help theme-hero-alt-error" : "theme-hero-alt-help"} aria-invalid={altProblems.hero} aria-required="true" autoComplete="off" id="theme-hero-alt" maxLength={THEME_ALT_MAX} type="text" value={altText.hero} onChange={(event) => setAlt("hero", event.target.value)} />
                  <small className={styles.help} id="theme-hero-alt-help">What a screen reader says for the banner, such as what the picture shows. Up to {THEME_ALT_MAX} characters.</small>
                  {altProblems.hero && <small className={styles.fieldError} id="theme-hero-alt-error">Describe the banner to save it.</small>}
                </div>
                <div className={styles.altField}>
                  <label htmlFor="theme-hero-focus">Banner focus</label>
                  <select aria-describedby="theme-hero-focus-help" id="theme-hero-focus" value={tokens.heroFocus ?? "center"} onChange={(event) => setTokens((current) => ({ ...current, heroFocus: event.target.value as ThemeHeroFocus }))}>
                    {FOCUS_OPTIONS.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                  </select>
                  <small className={styles.help} id="theme-hero-focus-help">On a phone the banner is cropped. This keeps the top, middle or bottom of the picture in view.</small>
                </div>
              </>
            )}
            <small className={styles.help}>
              Pictures come from this event&apos;s uploads. <Link href={`/more/event-content?event=${encodeURIComponent(eventId)}`}>Add or remove uploads in Public content</Link>.
            </small>
          </fieldset>
        </form>

        <div className={styles.side}>
          <div className={styles.sample} style={sampleStyle} data-testid="registration-theme-sample" role="group" aria-label="Sample of the look">
            {ids.heroAssetId && (
              // eslint-disable-next-line @next/next/no-img-element -- staff sample of the event's own upload
              <img alt={tokens.heroAlt ?? ""} className={styles.sampleBanner} src={staffImageUrl(eventId, ids.heroAssetId)} style={{ objectPosition: THEME_HERO_FOCUS_POSITIONS[tokens.heroFocus ?? "center"] }} />
            )}
            {ids.logoAssetId && (
              <span className={styles.sampleLogoTile}>
                {/* eslint-disable-next-line @next/next/no-img-element -- staff sample of the event's own upload */}
                <img alt={tokens.logoAlt ?? ""} className={styles.sampleLogo} src={staffImageUrl(eventId, ids.logoAssetId)} />
              </span>
            )}
            <h4 className={styles.sampleHeading}>Sample registration</h4>
            <p>Body text shows how a question and its answer read.</p>
            <p className={styles.sampleMuted}>Hint text sits under a question.</p>
            <div className={styles.sampleOption} aria-hidden="true">Selected option</div>
            <p className={styles.sampleError} role="presentation">Please enter your email address.</p>
            <p className={styles.sampleSuccess} role="presentation">Your registration is confirmed.</p>
            <span className={styles.sampleButton}>Continue</span>
          </div>

          <div>
            <h4 className={styles.subheading}>Readability checks</h4>
            <p className={styles.help}>{report.checks.length - report.failing.length} of {report.checks.length} checks pass.{report.passes ? "" : " A look can only be published when every check passes."}</p>
            {report.failing.length > 0 && (
              <ul className={styles.checks} data-testid="registration-theme-checks">
                {report.failing.map((check) => (
                  <li className={styles.fail} key={check.id}>
                    <span>{check.label}</span>
                    <span>{check.ratio}:1 (needs {check.minimum}:1) <strong>Fail</strong></span>
                  </li>
                ))}
              </ul>
            )}
            <details className={styles.passing}>
              <summary>Show the checks that pass</summary>
              <ul className={styles.checks}>
                {report.checks.filter((check) => check.passes).map((check) => (
                  <li className={styles.pass} key={check.id}>
                    <span>{check.label}</span>
                    <span>{check.ratio}:1 (needs {check.minimum}:1) <strong>Pass</strong></span>
                  </li>
                ))}
              </ul>
            </details>
          </div>
        </div>
      </div>

      <div className={styles.actions}>
        <button aria-busy={pending === "save" || undefined} className="secondary-button" disabled={busy || !dirty || hexProblems.length > 0 || hasAltProblem} type="button" onClick={() => void saveDraft()}>{pending === "save" ? "Saving…" : "Save draft"}</button>
        <button aria-busy={pending === "publish" || undefined} className="primary-button" aria-describedby={publishBlocker ? "registration-theme-publish-reason" : undefined} disabled={busy || !hasDraftToPublish || !report.passes} type="button" onClick={() => void publish()}>{pending === "publish" ? "Publishing…" : "Publish"}</button>
        <button aria-busy={pending === "discard" || undefined} className="secondary-button" disabled={busy || !state.draft} type="button" onClick={() => void discard()}>{pending === "discard" ? "Discarding…" : "Discard draft"}</button>
        <button aria-busy={pending === "revert" || undefined} className="secondary-button" disabled={busy || !published} type="button" onClick={() => void revert()}>{pending === "revert" ? "Switching…" : "Use platform look"}</button>
      </div>
      <FormMessage message={message?.text ?? ""} tone={message?.tone ?? "success"} />
      {publishBlocker && <p className={styles.help} id="registration-theme-publish-reason">Publish is off: {publishBlocker}</p>}
      <p className={styles.help}>Saving a draft never changes what the public sees. Only Publish does.</p>

      <h4 className={styles.subheading}>Club emails</h4>
      <label className={`checkbox-label ${styles.clubToggle}`}>
        <input
          type="checkbox"
          checked={state.clubEmailsUseRegistrationLook}
          disabled={busy}
          aria-busy={pending === "club" || undefined}
          aria-describedby="registration-theme-club-help"
          data-testid="registration-theme-club-emails"
          onChange={(event) => void setClubEmails(event.target.checked)}
        />
        Use this look in club registration emails
      </label>
      <p className={styles.help} id="registration-theme-club-help">Off keeps the standard club email header. It has no effect until a look is published. It applies to club emails sent from now on; email already sent is not changed.</p>

      <h4 className={styles.subheading}>Version history</h4>
      {published || state.history.length > 0 ? (
        <ul className={styles.history}>
          {published && <li><strong>Current:</strong> {describeVersion(published)}<VersionImages eventId={eventId} version={published} /></li>}
          {state.history.map((version) => <li key={version.id}>{describeVersion(version)}, replaced {formatDay(version.archivedAt)}<VersionImages eventId={eventId} version={version} /></li>)}
        </ul>
      ) : <p className={styles.help}>No published looks yet.</p>}
      {confirmDialog}
    </section>
  );
}

/** One picker: "None" and the event's PNG, JPEG and WebP uploads, each with a thumbnail. */
function ImagePicker({ kind, legend, help, images, eventId, value, onChange }: {
  kind: "logo" | "hero";
  legend: string;
  help: string;
  images: RegistrationThemeImageChoice[];
  eventId: string;
  value: string | null;
  onChange: (assetId: string | null) => void;
}) {
  return (
    <fieldset aria-describedby={`theme-${kind}-picker-help`} className={styles.picker}>
      <legend>{legend}</legend>
      <small className={styles.help} id={`theme-${kind}-picker-help`}>{help}</small>
      <div className={styles.pickerList}>
        <label className={styles.imageOption}>
          <input checked={value === null} name={`theme-${kind}`} type="radio" onChange={() => onChange(null)} />
          <span>None</span>
        </label>
        {images.map((image) => (
          <label className={styles.imageOption} key={image.id}>
            <input checked={value === image.id} name={`theme-${kind}`} type="radio" onChange={() => onChange(image.id)} />
            {/* eslint-disable-next-line @next/next/no-img-element -- thumbnail of the event's own upload */}
            <img alt="" className={styles.thumb} loading="lazy" src={staffImageUrl(eventId, image.id)} />
            <span>{image.name} <span className={styles.imageMeta}>({formatSize(image.byteSize)})</span></span>
          </label>
        ))}
      </div>
      {images.length === 0 && <small className={styles.help}>This event has no PNG, JPEG or WebP uploads yet.</small>}
    </fieldset>
  );
}

/** Small pictures of a version's logo and banner in the history list, with their descriptions as alt text. */
function VersionImages({ eventId, version }: { eventId: string; version: RegistrationThemeVersionView }) {
  if (!version.logoAssetId && !version.heroAssetId) return null;
  return (
    <span className={styles.versionImages}>
      {version.logoAssetId && (
        // eslint-disable-next-line @next/next/no-img-element -- thumbnail of the event's own upload
        <img alt={`Logo: ${version.tokens?.logoAlt ?? ""}`} className={styles.thumb} loading="lazy" src={staffImageUrl(eventId, version.logoAssetId)} />
      )}
      {version.heroAssetId && (
        // eslint-disable-next-line @next/next/no-img-element -- thumbnail of the event's own upload
        <img alt={`Banner: ${version.tokens?.heroAlt ?? ""}`} className={styles.thumbWide} loading="lazy" src={staffImageUrl(eventId, version.heroAssetId)} />
      )}
    </span>
  );
}
