import { Money } from "@/components/exact-value";
import { formatCents } from "@/modules/payments/format-cents";
import { registrationAwaitingApproval, registrationMoneyStatus, registrationStatusWord } from "@/modules/registrations/status-words";
import { NeedsAttention } from "@/components/needs-attention";
import { EventSetupChecklist } from "@/components/event-setup-checklist";
import type { Metadata } from "next";
import Link from "next/link";
import {
  ArrowRight,
  CalendarDays,
  CheckCircle2,
  CircleDollarSign,
  Megaphone,
  ShieldAlert,
  ShieldCheck,
  UsersRound,
} from "lucide-react";
import { evaluateEventRegistrationPhase } from "@/modules/events/lifecycle";
import { getEventOverview } from "@/modules/events/repository";
import { AccessRestricted } from "@/components/access-restricted";
import { resolveEventContext } from "@/modules/events/selection";
import { listRegistrations } from "@/modules/registrations/repository";
import { listEventBackgroundFlags } from "@/modules/background-checks/repository";
import { buildSetupChecklist } from "@/modules/events/setup-checklist";
import { getSetupChecklistFacts } from "@/modules/events/setup-checklist-repository";
import { staffPageTitles } from "@/components/staff-navigation";
import { getCurrentSession } from "@/modules/access/current-session";
import { otherWorkspaceContextsForStaff } from "@/modules/access/workspace-contexts";
import { AdminPageHeader } from "@/components/admin-page-header";
import { LivePageRefresh } from "@/components/live-page-refresh";
import { loadBranding } from "@/modules/system-admin/branding";

export const metadata: Metadata = { title: staffPageTitles.overview };

function formatEventDates(start: Date, end: Date, timeZone: string) {
  const formatter = new Intl.DateTimeFormat("en-US", {
    dateStyle: "long",
    timeZone,
  });
  return formatter.formatRange(start, end);
}

function registrationSummary(registration: Awaited<ReturnType<typeof listRegistrations>>[number]) {
  const word = registrationStatusWord({
    status: registration.status,
    awaitingApproval: registrationAwaitingApproval(registration),
    attendeeBalanceCents: registration.balanceCents,
    deferredBilling: registration.isDeferredOrganizationBilling,
  });
  // The status chip says the shared status word (#1453); the money state stays beside it as secondary text.
  const money = registration.status === "SUBMITTED" || registration.status === "CONFIRMED"
    ? registrationMoneyStatus({
      totalCents: registration.totalAmountCents,
      balanceCents: registration.balanceCents,
      deferredBilling: registration.isDeferredOrganizationBilling,
      isGroup: registration.isGroup,
      audience: "staff",
      formatAmount: (cents) => formatCents(cents, { wholeDollars: true }),
    })
    : null;
  if (registration.status === "CANCELLED" || registration.status === "WAITLISTED") return { label: word, money, tone: "purple" };
  if (word === "Pending approval") return { label: word, money, tone: "gold" };
  if (registration.status === "DRAFT") return { label: word, money, tone: "purple" };
  // A church-billed registration (#409) is never an attendee balance due.
  if (registration.isDeferredOrganizationBilling) return { label: word, money, tone: "purple" };
  if (registration.balanceCents > 0) return { label: word, money, tone: "gold" };
  if (registration.totalAmountCents === 0) return { label: word, money, tone: "purple" };
  return { label: word, money, tone: "green" };
}

export default async function OverviewPage({ searchParams }: { searchParams: Promise<{ event?: string }> }) {
  const { productName } = await loadBranding();
  const requested = (await searchParams).event;
  const { event, permissions } = await resolveEventContext(requested, { kitchenHomeLanding: true });
  // Event data needs the event view permission; kitchen staff (#1029) hold only the kitchen counts permission.
  if (!permissions.includes("VIEW_EVENT")) {
    return <AccessRestricted title="The dashboard is restricted" detail="Your event role does not include this page." whoToAsk="your event administrator" />;
  }
  const canSeeSensitiveData = permissions.includes("VIEW_SENSITIVE_DATA");
  // "Staff tools" (#1009): a link to System management for system administrators only. The link grants nothing; /admin checks again.
  const systemAdminContext = otherWorkspaceContextsForStaff({
    isSystemAdmin: (await getCurrentSession()).user?.globalRole === "SYSTEM_ADMIN",
    attendeeAccountAvailable: false,
  }).find((context) => context.kind === "system_admin");
  const canViewReports = permissions.includes("VIEW_REPORTS");
  // Setup steps only for viewers who can act on one (#743); everyone else never reads the counts.
  const canSetUp = permissions.includes("CONFIGURE_EVENT") || permissions.includes("MANAGE_FORMS");
  const [overview, registrations, backgroundFlags, setupFacts] = await Promise.all([
    getEventOverview(event.id),
    canSeeSensitiveData ? listRegistrations(event.id) : Promise.resolve([]),
    canViewReports ? listEventBackgroundFlags(event.id) : Promise.resolve(null),
    canSetUp ? getSetupChecklistFacts(event) : Promise.resolve(null),
  ]);
  if (!overview) return null;
  const setupChecklist = setupFacts ? buildSetupChecklist(setupFacts, permissions) : null;

  const { metrics } = overview;
  const query = `?event=${encodeURIComponent(event.id)}`;
  const incomplete = registrations.filter((registration) => registration.status === "DRAFT").length;
  const recent = registrations.slice(0, 4);
  const workerCount = registrations.flatMap((registration) => registration.attendees).filter((attendee) => attendee.attendeeType === "WORKER").length;
  const capacityUsed = event.capacity ? Math.min((metrics.people / event.capacity) * 100, 100) : 0;
  const registrationPhase = evaluateEventRegistrationPhase(event);
  const eventState = {
    DRAFT: "Draft event",
    UPCOMING: "Registration opens soon",
    OPEN: overview.lifecycle.remainingSpots === 0
      ? event.waitlistEnabled ? "Waitlist open" : "Registration full"
      : "Registration open",
    CLOSED: "Registration closed",
  }[registrationPhase];
  const metricsCards = [
    { label: "Registrations", value: metrics.registrations, detail: canSeeSensitiveData ? `${registrations.filter((registration) => registration.status === "CONFIRMED").length} confirmed` : "Event total", tone: "navy", visible: true },
    { label: "Expected people", value: metrics.people, detail: canSeeSensitiveData ? `${workerCount} event ${workerCount === 1 ? "worker" : "workers"}` : "Event total", tone: "purple", visible: true },
    metrics.isDeferredOrganizationBilling
      ? { label: "Billed to churches", value: formatCents(metrics.churchBilledCents + metrics.churchSponsoredCents, { wholeDollars: true }), detail: "Estimated, all registrations · billed after the event, not paid online", tone: "gold", visible: canViewReports }
      : { label: "Pending payment", value: metrics.pendingPaymentCount, detail: `${formatCents(metrics.outstandingCents, { wholeDollars: true })} outstanding`, tone: "gold", visible: canViewReports },
    metrics.isDeferredOrganizationBilling && metrics.groupBilledCents > 0
      ? { label: "Billed to group contacts", value: formatCents(metrics.groupBilledCents, { wholeDollars: true }), detail: "Estimated, group registrations · billed after the event, not paid online", tone: "gold", visible: canViewReports }
      : null,
    !metrics.isDeferredOrganizationBilling && metrics.churchSponsoredCents > 0
      ? { label: "Billed to churches", value: formatCents(metrics.churchSponsoredCents, { wholeDollars: true }), detail: "Church-sponsored promo codes · billed after the event, not paid online", tone: "gold", visible: canViewReports }
      : null,
    { label: "Checked in", value: metrics.checkedIn, detail: `${metrics.people - metrics.checkedIn} awaiting arrival`, tone: "green", visible: true },
  ].filter((metric): metric is NonNullable<typeof metric> => Boolean(metric) && Boolean(metric?.visible));
  // The shortcuts to people, registration, finance and check-in are sidebar items and the
  // Registrations header (#981), so only the update shortcut, which the sidebar has no link for, stays here.
  const quickActions = [
    { href: `/communications${query}${permissions.includes("MANAGE_COMMUNICATIONS") ? "&new=1" : ""}`, label: permissions.includes("MANAGE_COMMUNICATIONS") ? "Draft an update" : "View updates", detail: permissions.includes("MANAGE_COMMUNICATIONS") ? "Create an attendee announcement" : "Review attendee announcements", icon: Megaphone, tone: "gold" },
  ].filter((action): action is NonNullable<typeof action> => Boolean(action));

  return (
    <>
      <AdminPageHeader path="/overview" eventId={event.id} />
      <LivePageRefresh />
      {event.archivedAt && (
        <div className="inline-notice" role="status">
          <span>This event is archived and read-only: hidden from pickers and the public site, with registration closed. Its records, reports and exports still work. {permissions.includes("CONFIGURE_EVENT") ? <Link className="text-link" href={`/more/event-settings${query}`}>Unarchive it in Event settings.</Link> : null}</span>
        </div>
      )}
      <section className="event-hero">
        <div className="hero-copy">
          <span className="event-state">{eventState}</span>
          <h2>{event.name}</h2>
          <p className="hero-meta"><CalendarDays aria-hidden="true" size={17} /> {formatEventDates(event.startsAt, event.endsAt, event.timezone)}<span aria-hidden="true">•</span> {event.location ?? "Location pending"}</p>
        </div>
        <div className="hero-capacity" aria-label="Event capacity"><span>Capacity</span><strong>{metrics.people} / {event.capacity ?? "Open"}</strong><div className="capacity-track"><span style={{ width: `${capacityUsed}%` }} /></div></div>
      </section>

      {setupChecklist && !setupChecklist.hidden && <EventSetupChecklist checklist={setupChecklist} eventId={event.id} />}

      <section className="metric-grid" aria-label="Event metrics">
        {metricsCards.map((metric) => <article className={`metric-card accent-${metric.tone}`} key={metric.label}><strong>{metric.value}</strong><p>{metric.label}</p><small>{metric.detail}</small></article>)}
      </section>

      <div className="dashboard-grid">
        <div className="main-column">
          <section className="panel"><div className="section-heading"><div><p className="eyebrow">Event operations</p><h2>Quick actions</h2></div></div><div className="action-grid">{quickActions.map(({ href, label, detail, icon: Icon, tone }) => <Link className="action-card" href={href} key={label}><span className={`action-icon ${tone}`}><Icon aria-hidden="true" size={19} /></span><strong>{label}</strong><small>{detail}</small><ArrowRight className="action-arrow" aria-hidden="true" size={16} /></Link>)}</div></section>
          {canSeeSensitiveData && <section className="panel">
            <div className="section-heading"><div><p className="eyebrow">Latest records</p><h2>Recent registrations</h2></div><Link className="text-link" href={`/people${query}`}>View all <ArrowRight aria-hidden="true" size={15} /></Link></div>
            <div className="person-list">
              {recent.map((registration) => {
                const summary = registrationSummary(registration);
                return <Link className="person-row linked-row" href={`/people${query}&registration=${registration.id}`} key={registration.id}><span className={`person-avatar ${summary.tone}`}>{registration.accountHolder.firstName[0]}{registration.accountHolder.lastName[0]}</span><span><strong>{registration.accountHolder.firstName} {registration.accountHolder.lastName}</strong><small>{registration.confirmationCode} · {registration.attendeeCount} {registration.attendeeCount === 1 ? "person" : "people"}{summary.money ? ` · ${summary.money}` : ""}</small></span><span className={`status-chip ${summary.tone}`}>{summary.label}</span></Link>;
              })}
              {recent.length === 0 && <p className="quiet-copy">No registrations have been added to this event yet.</p>}
            </div>
          </section>}
        </div>

        <aside className="side-column">
          {systemAdminContext && <section className="panel" aria-labelledby="staff-tools-heading"><div className="section-heading"><div><p className="eyebrow">Administration</p><h2 id="staff-tools-heading">Staff tools</h2></div></div><Link className="attention-row" href={systemAdminContext.href}><span className="attention-icon purple"><ShieldCheck aria-hidden="true" size={18} /></span><span><strong>{systemAdminContext.label}</strong><small>Event setup, accounts and platform settings</small></span><ArrowRight aria-hidden="true" size={16} /></Link></section>}
          {canSeeSensitiveData && <section className="panel attention-panel"><div className="section-heading"><div><p className="eyebrow"><NeedsAttention /></p><h2>Operations queue</h2></div></div>{permissions.includes("MANAGE_FINANCE") && metrics.isDeferredOrganizationBilling && <Link className="attention-row" href={`/finance/church-owed${query}`}><span className="attention-icon gold"><CircleDollarSign aria-hidden="true" size={18} /></span><span><strong><Money cents={metrics.churchBilledCents} options={{ wholeDollars: true }} /> billed to churches</strong><small>Estimated · billed after the event, not paid online</small></span><ArrowRight aria-hidden="true" size={16} /></Link>}{permissions.includes("MANAGE_FINANCE") && !metrics.isDeferredOrganizationBilling && metrics.churchSponsoredCents > 0 && <Link className="attention-row" href={`/finance/church-owed${query}`}><span className="attention-icon gold"><CircleDollarSign aria-hidden="true" size={18} /></span><span><strong><Money cents={metrics.churchSponsoredCents} options={{ wholeDollars: true }} /> billed to churches</strong><small>Church-sponsored promo codes · billed after the event, not paid online</small></span><ArrowRight aria-hidden="true" size={16} /></Link>}{permissions.includes("MANAGE_FINANCE") && !metrics.isDeferredOrganizationBilling && <Link className="attention-row" href={`/finance${query}&filter=BALANCE`}><span className="attention-icon gold"><CircleDollarSign aria-hidden="true" size={18} /></span><span><strong>{metrics.pendingPaymentCount} {metrics.pendingPaymentCount === 1 ? "balance" : "balances"} to review</strong><small><Money cents={metrics.outstandingCents} options={{ wholeDollars: true }} /> outstanding</small></span><ArrowRight aria-hidden="true" size={16} /></Link>}{backgroundFlags && backgroundFlags.people.length > 0 && <Link className="attention-row" href={`/more/reports${query}#background-checks`}><span className="attention-icon coral"><ShieldAlert aria-hidden="true" size={18} /></span><span><strong>{backgroundFlags.people.length} {backgroundFlags.people.length === 1 ? "adult needs" : "adults need"} a current Sterling Volunteers record</strong><small>No current Sterling Volunteers record. Registration is never blocked; check-in is held unless staff override.</small></span><ArrowRight aria-hidden="true" size={16} /></Link>}{permissions.includes("MANAGE_REGISTRATION") && <Link className="attention-row" href={`/people${query}&filter=DRAFT`}><span className="attention-icon purple"><UsersRound aria-hidden="true" size={18} /></span><span><strong>{incomplete} draft {incomplete === 1 ? "registration" : "registrations"}</strong><small>Complete attendee details</small></span><ArrowRight aria-hidden="true" size={16} /></Link>}</section>}
          {process.env.NODE_ENV !== "production" && <section className="panel safe-boundary"><p className="eyebrow">Development environment</p><h2>Local database</h2><p>This preview writes only to the local {productName} database. External delivery and card charging require their separate test credentials.</p><span><CheckCircle2 aria-hidden="true" size={16} /> Production services stay isolated</span></section>}
        </aside>
      </div>
    </>
  );
}
