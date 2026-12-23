"use client";

import type { SecurityCheckConfig } from "@/components/security-check/security-check";
import { useMemo, useState, type ReactNode } from "react";
import { ArrowRight, UsersRound } from "lucide-react";
import { BrandLink } from "@/components/brand-link";
import { publicExploreLinks } from "@/components/public-explore-nav";
import { SharedTopBar } from "@/components/shared-top-bar";
import { ClubLocationPicker, locationUnavailableLabel } from "@/components/club-location-picker";
import { PublicRegistrationForm, type FormResponses } from "@/components/public-registration-form";
import { TEAM_NAME_MAX } from "@/modules/club-teams/domain";
import type { GeneralLinkExperience } from "@/modules/general-link-registrations/repository";
import { CHURCH_BILLED_NOTICE } from "@/modules/club-registrations/per-person-price";
import { generalLinkDisplayDefinition } from "@/modules/general-link-registrations/domain";
import { DisabledHint, disabledHintId } from "@/components/disabled-hint";

type Ready = GeneralLinkExperience & { experience: NonNullable<GeneralLinkExperience["experience"]> };

/**
 * The event's general registration link (#931): a club director with no account registers a team. Pick the site and name the
 * team, then fill in the form (the club from the directory list, the people typed in). The server matches the team to the
 * club, enforces the team rules and answers with the same words whether the team is attached at once or waits for staff; this only guides.
 */
export function GeneralLinkRegistrationFlow({ eventSlug, ready, topContent, securityCheck = null, topBarSlots }: { eventSlug: string; ready: Ready; topContent?: ReactNode; securityCheck?: SecurityCheckConfig; topBarSlots?: { help?: ReactNode; account?: ReactNode } }) {
  const { experience, locations, team, noCost, adventurerOnly } = ready;
  const pickableLocations = locations.filter((location) => locationUnavailableLabel({ ...location, phase: location.phase }, null, location.id, true) === null);
  const [locationId, setLocationId] = useState<string | null>(() => (pickableLocations.length === 1 ? pickableLocations[0]!.id : null));
  const [teamName, setTeamName] = useState("");
  const [started, setStarted] = useState(false);
  const chosenLocation = locations.find((location) => location.id === locationId) ?? null;
  const needsLocation = locations.length > 0;
  const canContinue = (!needsLocation || chosenLocation !== null) && (!team.named || teamName.trim().length > 0);

  const blockedReason = useMemo(() => {
    if (needsLocation && !chosenLocation) return "Choose a location first.";
    if (team.named && !teamName.trim()) return "Name your team first.";
    return null;
  }, [needsLocation, chosenLocation, team.named, teamName]);

  if (!started) {
    return (
      <main className="public-registration-page">
        <SharedTopBar
          account={topBarSlots?.account}
          brand={<BrandLink className="public-registration-brand public-event-brand-link" wordmark />}
          help={topBarSlots?.help}
          links={publicExploreLinks()}
        />
        <section className="public-manage-card public-group-flow-card">
          <p className="public-registration-eyebrow">{`${team.used ? "Team" : "Club"} registration · ${ready.event.name}`}</p>
          <h1><UsersRound aria-hidden="true" size={22} /> {team.used ? "Register a team without an account" : "Register your club without an account"}</h1>
          {team.used ? (
            <p>
              Club directors can register a team here without signing in. Choose your club from the list on the form and use the email
              address your club has on file for its director or deputy, so the team can be attached to your club. If it cannot be matched,
              the event team confirms the club for you. Either way you get an email with the details. There is no fee.
            </p>
          ) : (
            <p>
              Club directors can register their club here without signing in. Choose your club from the list on the form, or choose
              &ldquo;Not listed&rdquo; and type its name. The event team confirms the club when that is needed, and you get an email with the
              details. {noCost ? "There is no fee." : CHURCH_BILLED_NOTICE}
            </p>
          )}
          <ClubLocationPicker allowWaitlist locations={locations} noun="club" onChange={setLocationId} value={locationId} />
          {team.named && (
            <label className="public-registration-field" htmlFor="general-link-team-name">
              <span className="public-registration-field-label">Team name</span>
              <input
                aria-describedby="general-link-team-name-help"
                id="general-link-team-name"
                maxLength={TEAM_NAME_MAX}
                onChange={(event) => setTeamName(event.target.value)}
                placeholder="For example, Bible Bees"
                type="text"
                value={teamName}
              />
              <small id="general-link-team-name-help">Each team has its own name, different from every other team in the event. A club can register more than one team.</small>
            </label>
          )}
          <div className="club-registration-toolbar">
            <button aria-describedby={disabledHintId(blockedReason, "general-link-continue-hint")} className="primary-button" disabled={!canContinue} onClick={() => setStarted(true)} type="button">
              Continue <ArrowRight aria-hidden="true" size={15} />
            </button>
          </div>
          <DisabledHint id="general-link-continue-hint" reason={blockedReason} />
        </section>
      </main>
    );
  }

  return (
    <PublicRegistrationForm
      choiceUsage={experience.choiceUsage}
      event={experience.event}
      // Drafts are kept apart from the ordinary form of the same event.
      form={{ ...experience.form, definition: generalLinkDisplayDefinition(experience.form.definition, { adventurerOnly }), slug: `${experience.form.slug}:general` }}
      group={{
        submitUrl: `/api/public/events/${encodeURIComponent(eventSlug)}/general-registrations`,
        locationId,
        honorSelections: {},
        billingNotice: noCost ? "There is no fee for this event." : CHURCH_BILLED_NOTICE,
        noCost,
        churchBilled: !noCost,
        teamFlow: true,
        noTeams: !team.used,
        ...(team.minTeamMembers !== null || team.maxTeamMembers !== null ? { teamLimits: { min: team.minTeamMembers, max: team.maxTeamMembers } } : {}),
        teamName: team.named ? teamName.trim() : null,
        submitLabel: team.used ? "Submit team registration" : "Submit club registration",
        blockedReason,
        locationName: chosenLocation?.name ?? null,
        onChangeLocation: () => setStarted(false),
        waitlistNote: chosenLocation?.full ? `This location is full, so your ${team.used ? "team" : "club"} will join its waitlist if the event has one.` : null,
      }}
      initialResponses={{} as FormResponses}
      lifecycle={experience.lifecycle}
      pricingDate={experience.pricingDate}
      topContent={topContent}
      securityCheck={securityCheck}
      topBarSlots={topBarSlots}
    />
  );
}
