"use client";

import Link from "next/link";
import { ActionsMenu } from "@/components/actions-menu";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { BadgeCheck, Building2, Church, Eye, IdCard, Link2, MapPin, Pencil, Save, ShieldCheck, Trash2, UserCog, UsersRound, X } from "lucide-react";
import { DialogError, HeldSaveButton } from "@/components/organization-form-parts";
import { useRegisterOrganizationAction } from "@/components/organization-header-action";
import { OrganizationListPager, OrganizationSearchControls, organizationListHref, type OrganizationListState } from "@/components/organization-search-controls";
import { identityFormDirty, organizationFormDirty } from "@/components/organization-editor-dirty";
import { useUnsavedChangesGuard } from "@/components/use-unsaved-changes-guard";
import { useAccessibleDialog } from "@/components/use-accessible-dialog";
import { useConfirm } from "@/components/use-confirm";
import {
  externalSystemLabels,
  organizationTypeLabels,
  sponsorOptionLabel,
} from "@/modules/organizations/domain";
import type { OrganizationDeletionCheck, OrganizationRecord } from "@/modules/organizations/repository";
import styles from "./organization-directory-workspace.module.css";
import { EmptyState, NoMatchesState } from "@/components/empty-state";
import { BrandShortName } from "@/components/branding-provider";

type OrganizationEditor =
  | { kind: "create" }
  | { kind: "edit"; organization: OrganizationRecord }
  | {
      kind: "identity";
      organization: OrganizationRecord;
      identity?: OrganizationRecord["externalIdentities"][number];
    }
  | { kind: "delete"; organization: OrganizationRecord; check: OrganizationDeletionCheck | null }
  | null;

type OrganizationResponse = {
  organizations?: OrganizationRecord[];
  message?: string;
  issues?: Array<{ message?: string }>;
};

function identityLabel(
  identity: OrganizationRecord["externalIdentities"][number],
) {
  const scope = identity.providerScope ? ` · ${identity.providerScope}` : "";
  return `${externalSystemLabels[identity.provider]}${scope}`;
}

export type OrganizationSummary = { churches: number; clubs: number; identities: number; unlinked: number };
/** A church, company or group that may sponsor a club (#822). */
export type SponsorOption = { id: string; name: string; type: string; isActive: boolean };

const kindOptions = [
  { value: "", label: "All kinds" },
  { value: "CHURCH", label: "Churches" },
  { value: "CLUB", label: "Clubs" },
];
const statusOptions = [
  { value: "ALL", label: "Any status" },
  { value: "ACTIVE", label: "Active" },
  { value: "INACTIVE", label: "Inactive" },
];

/**
 * The Clubs and churches page. The list is one searched, filtered, server-paged
 * page (#723); the summary tiles and the sponsoring church or company picker come from the
 * whole directory, so a search never changes them. After a save the page asks
 * the server for the list again. The page draws the header (title, description, Tools menu) and its one
 * filled button, Add church or club, which opens the add dialog (#1592).
 */
export function OrganizationDirectoryWorkspace({
  sponsorOptions,
  filters,
  organizations,
  page,
  pageSize,
  summary,
  total,
}: {
  sponsorOptions: SponsorOption[];
  filters: OrganizationListState;
  organizations: OrganizationRecord[];
  page: number;
  pageSize: number;
  summary: OrganizationSummary;
  total: number;
}) {
  const router = useRouter();
  const [editor, setEditor] = useState<OrganizationEditor>(null);
  const [createType, setCreateType] = useState<"CHURCH" | "CLUB">("CHURCH");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  // The add, edit and provider-identifier dialogs are dirty only while open with values that differ from the saved
  // record (or a blank form); closing or saving clears it. The delete confirmation is a typed name, not a draft (#1468).
  const [formDirty, setFormDirty] = useState(false);
  useUnsavedChangesGuard(formDirty && editor !== null && editor.kind !== "delete");
  const { confirm: askConfirm, confirmDialog } = useConfirm();
  const dialogRef = useAccessibleDialog<HTMLElement>(Boolean(editor), closeEditor);
  // The page header's one filled button opens the add dialog (rule D3); its handler is read fresh on every click.
  const registerAction = useRegisterOrganizationAction();
  const openCreate = useRef<() => void>(() => {});
  const runCreate = useCallback(() => openCreate.current(), []);
  useEffect(() => {
    openCreate.current = beginCreate;
  });
  useEffect(() => {
    registerAction({ run: runCreate, busy: false });
    return () => registerAction(null);
  }, [registerAction, runCreate]);
  const activeSponsors = sponsorOptions.filter((sponsor) => sponsor.isActive);
  const searching = filters.q.trim() !== "" || filters.kind !== "" || filters.status !== "ALL";

  /** Close, Cancel, Escape and the backdrop all come here: a form with typed work asks first, and a save in flight waits. */
  async function closeEditor() {
    if (saving) return;
    if (formDirty && editor !== null && editor.kind !== "delete" && !(await askConfirm({
      title: editor.kind === "create" ? "Discard the new church or club" : `Discard changes to ${editor.organization.name}`,
      body: <p>These changes haven&apos;t been saved. Discarding closes the editor and loses them.</p>,
      confirmLabel: "Discard changes",
      cancelLabel: "Keep editing",
      destructive: true,
    }))) return;
    setEditor(null);
    setError("");
    setFormDirty(false);
  }

  function beginCreate() {
    setFormDirty(false);
    setCreateType("CHURCH");
    setError("");
    setNotice("");
    setEditor({ kind: "create" });
  }

  function beginEdit(organization: OrganizationRecord) {
    setFormDirty(false);
    setError("");
    setNotice("");
    setEditor({ kind: "edit", organization });
  }

  function beginIdentity(
    organization: OrganizationRecord,
    identity?: OrganizationRecord["externalIdentities"][number],
  ) {
    setFormDirty(false);
    setError("");
    setNotice("");
    setEditor({ kind: "identity", organization, identity });
  }

  /** Deleting asks the server what would go with it first (#386). */
  async function beginDelete(organization: OrganizationRecord) {
    setError("");
    setNotice("");
    setEditor({ kind: "delete", organization, check: null });
    try {
      const response = await fetch(`/api/admin/organizations/${organization.id}/deletion`, { cache: "no-store" });
      const result = await response.json().catch(() => ({})) as { check?: OrganizationDeletionCheck; message?: string };
      if (!response.ok || !result.check) throw new Error(result.message ?? "That church or club could not be checked.");
      const check = result.check;
      setEditor((current) => current?.kind === "delete" && current.organization.id === organization.id
        ? { ...current, check }
        : current);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "That church or club could not be checked.");
    }
  }

  async function confirmDelete(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (editor?.kind !== "delete" || saving) return;
    const form = new FormData(event.currentTarget);
    const name = editor.organization.name;
    setSaving(true);
    setError("");
    try {
      const response = await fetch(`/api/admin/organizations/${editor.organization.id}`, {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ confirmName: String(form.get("confirmName") ?? "") }),
      });
      await readResponse(response);
      setEditor(null);
      setNotice(`Deleted ${name}.`);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "That church or club could not be deleted.");
    } finally {
      setSaving(false);
    }
  }

  async function readResponse(response: Response) {
    const result = await response.json().catch(() => ({})) as OrganizationResponse;
    if (!response.ok || !result.organizations) {
      throw new Error(
        result.message
          ?? result.issues?.[0]?.message
          ?? "The organization directory could not be updated.",
      );
    }
    router.refresh();
  }

  async function saveOrganization(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!editor || editor.kind === "identity" || editor.kind === "delete" || saving) return;
    setSaving(true);
    setError("");
    const form = new FormData(event.currentTarget);
    const editing = editor.kind === "edit" ? editor.organization : null;
    const type = editing?.type ?? createType;
    const payload = {
      ...(editing ? {} : { type }),
      name: String(form.get("name") ?? ""),
      parentOrganizationId: type === "CLUB"
        ? String(form.get("parentOrganizationId") ?? "") || null
        : null,
      isActive: form.get("isActive") === "on",
      ...(editing ? { expectedUpdatedAt: editing.updatedAt } : {}),
    };
    try {
      const response = await fetch(
        editing
          ? `/api/admin/organizations/${encodeURIComponent(editing.id)}`
          : "/api/admin/organizations",
        {
          method: editing ? "PATCH" : "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        },
      );
      await readResponse(response);
      setFormDirty(false);
      setEditor(null);
      setNotice(editing
        ? `${payload.name.trim()} was updated.`
        : `${payload.name.trim()} was added to the shared directory.`);
    } catch (caught) {
      setError(
        caught instanceof Error
          ? caught.message
          : "The organization could not be saved.",
      );
    } finally {
      setSaving(false);
    }
  }

  async function saveIdentity(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!editor || editor.kind !== "identity" || saving) return;
    setSaving(true);
    setError("");
    const form = new FormData(event.currentTarget);
    const existing = editor.identity ?? null;
    const payload = {
      provider: String(form.get("provider") ?? ""),
      providerScope: String(form.get("providerScope") ?? ""),
      externalId: String(form.get("externalId") ?? ""),
      displayLabel: String(form.get("displayLabel") ?? "") || null,
      ...(existing ? { expectedUpdatedAt: existing.updatedAt } : {}),
    };
    try {
      const response = await fetch(
        existing
          ? `/api/admin/organizations/${encodeURIComponent(editor.organization.id)}/external-identities/${encodeURIComponent(existing.id)}`
          : `/api/admin/organizations/${encodeURIComponent(editor.organization.id)}/external-identities`,
        {
          method: existing ? "PATCH" : "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        },
      );
      await readResponse(response);
      setFormDirty(false);
      setEditor(null);
      setNotice(
        existing
          ? `${externalSystemLabels[payload.provider as keyof typeof externalSystemLabels]} was corrected for ${editor.organization.name}.`
          : `${editor.organization.name} now has a stable ${externalSystemLabels[payload.provider as keyof typeof externalSystemLabels]} identifier.`,
      );
    } catch (caught) {
      setError(
        caught instanceof Error
          ? caught.message
          : "The provider identifier could not be linked.",
      );
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="page-stack">
      <section className="finance-summary" aria-label="Organization summary">
        <article className="finance-stat">
          <span><Church aria-hidden="true" size={18} /></span>
          <small>Active churches</small>
          <strong>{summary.churches}</strong>
        </article>
        <article className="finance-stat">
          <span><UsersRound aria-hidden="true" size={18} /></span>
          <small>Active clubs</small>
          <strong>{summary.clubs}</strong>
        </article>
        <article className="finance-stat muted">
          <span><Link2 aria-hidden="true" size={18} /></span>
          <small>Provider identifiers</small>
          <strong>{summary.identities}</strong>
        </article>
        <article className={`finance-stat ${summary.unlinked > 0 ? "warning" : ""}`}>
          <span><ShieldCheck aria-hidden="true" size={18} /></span>
          <small>Active records without IDs</small>
          <strong>{summary.unlinked}</strong>
        </article>
      </section>

      {notice && <div className="inline-notice success" role="status">{notice}</div>}
      {error && !editor && <div className="inline-notice error" role="alert">{error}</div>}

      <section className="panel">
        <div className="section-heading">
          <div>
            <p className="eyebrow">Permanent directory</p>
            <h2><BrandShortName /> organizations</h2>
          </div>
          <span className="count-badge">{total} {total === 1 ? "record" : "records"}</span>
        </div>

        <OrganizationSearchControls
          basePath="/admin/organizations"
          kindOptions={kindOptions}
          placeholder="Name, city, code, district or church"
          searchLabel="Search"
          state={filters}
          statusOptions={statusOptions}
        />

        {total === 0 && searching ? (
          <NoMatchesState clear={{ href: "/admin/organizations" }} icon={<Building2 aria-hidden="true" size={27} />} noun="churches or clubs" query={filters.q} />
        ) : total === 0 ? (
          <EmptyState action={{ label: "Add first organization", onClick: beginCreate }} actionClass="secondary-button" canCreate icon={<Building2 aria-hidden="true" size={27} />} title="No churches or clubs yet">Add the first church, then place its clubs beneath it.</EmptyState>
        ) : (
          <div className={`${styles.directory} dense-rows`}>
            {organizations.map((organization) => (
              <article
                className={`${styles.organizationCard} ${!organization.isActive ? styles.inactive : ""}`}
                key={organization.id}
              >
                <div className={styles.organizationHeading}>
                  <span className={styles.organizationIcon}>
                    {organization.type === "CHURCH"
                      ? <Church aria-hidden="true" size={18} />
                      : <UsersRound aria-hidden="true" size={18} />}
                  </span>
                  <span className={styles.organizationText}>
                    <strong translate="no">{organization.name}</strong>
                    <small>{organizationTypeLabels[organization.type]}</small>
                    {organization.parentOrganization && (
                      <small className={styles.relation}>
                        Sponsored by{" "}
                        <Link className={styles.textLink} href={organizationListHref("/admin/organizations", { q: organization.parentOrganization.name, kind: "", status: "ALL" })}>
                          {sponsorOptionLabel(organization.parentOrganization)}
                        </Link>
                        {!organization.parentOrganization.isActive && " (inactive)"}
                      </small>
                    )}
                    {organization.type === "CHURCH" && (
                      <small className={styles.relation}>
                        <Link className={styles.textLink} href={organizationListHref("/admin/organizations", { q: organization.name, kind: "", status: "ALL" })}>
                          Show this church with its clubs
                        </Link>
                      </small>
                    )}
                  </span>
                  <em className={organization.isActive ? styles.active : styles.inactiveStatus}>
                    {organization.isActive ? "Active" : "Inactive"}
                  </em>
                </div>

                <div className={styles.identities}>
                  {organization.externalIdentities.map((identity) => (
                    <button
                      aria-label={`Edit ${identityLabel(identity)} identifier for ${organization.name}`}
                      key={identity.id}
                      onClick={() => beginIdentity(organization, identity)}
                      title={`Edit ${identity.externalId}`}
                      type="button"
                    >
                      <BadgeCheck aria-hidden="true" size={13} />
                      <span>
                        <strong>{identityLabel(identity)}</strong>
                        <small>{identity.displayLabel ?? identity.externalId}</small>
                      </span>
                      <Pencil aria-hidden="true" size={12} />
                    </button>
                  ))}
                  {organization.externalIdentities.length === 0 && (
                    <p>
                      No provider identifier linked yet.{" "}
                      <button aria-label={`Link a provider identifier for ${organization.name}`} className={`text-button ${styles.textButton}`} onClick={() => beginIdentity(organization)} type="button">Link provider</button>
                    </p>
                  )}
                </div>

                <div className={`${styles.actions} row-actions`}>
                  <button
                    className="secondary-button"
                    type="button"
                    onClick={() => beginEdit(organization)}
                  >
                    <Pencil aria-hidden="true" size={14} /> Edit
                  </button>
                  <ActionsMenu label="More" ariaLabel={`More actions for ${organization.name}`}>
                    <li>
                      <button type="button" onClick={() => beginIdentity(organization)}>
                        <Link2 aria-hidden="true" size={14} /> Link provider
                      </button>
                    </li>
                    <li>
                      <Link
                        aria-label={`Billing contact for ${organization.name}`}
                        href={`/admin/organizations/${organization.id}/billing`}
                      >
                        <IdCard aria-hidden="true" size={14} /> Billing contact
                      </Link>
                    </li>
                    {organization.type === "CHURCH" && (
                      <li>
                        <Link
                          aria-label={`Church club summary for ${organization.name}`}
                          href={`/admin/organizations/${organization.id}/church-clubs`}
                        >
                          <Eye aria-hidden="true" size={14} /> Church club summary
                        </Link>
                      </li>
                    )}
                    {organization.type === "CHURCH" && (
                      <li>
                        {/* A full page load, not a client-side <Link>: the location
                            page's Content-Security-Policy is the only staff policy
                            that admits the map tiles (#542), and a soft navigation
                            keeps the policy of the page we came from, which blocks
                            every tile and leaves the "Pick on map" map blank. */}
                        <a
                          aria-label={`Location for ${organization.name}`}
                          href={`/admin/organizations/${organization.id}/location`}
                        >
                          <MapPin aria-hidden="true" size={14} /> Location
                        </a>
                      </li>
                    )}
                    {organization.type === "CLUB" && (
                      <>
                        <li>
                          <Link
                            aria-label={`Open ${organization.name} as a view-only club`}
                            href={`/admin/organizations/${organization.id}/club`}
                          >
                            <Eye aria-hidden="true" size={14} /> Open club
                          </Link>
                        </li>
                        <li>
                          <Link
                            aria-label={`Club admins for ${organization.name}`}
                            href={`/admin/organizations/${organization.id}/directors`}
                          >
                            <UserCog aria-hidden="true" size={14} /> Club admins
                          </Link>
                        </li>
                        <li>
                          <Link
                            aria-label={`Profile for ${organization.name}`}
                            href={`/admin/organizations/${organization.id}/profile`}
                          >
                            <IdCard aria-hidden="true" size={14} /> Profile
                          </Link>
                        </li>
                      </>
                    )}
                    <li className="actions-menu-divider">
                      <button
                        aria-label={`Delete ${organization.name}`}
                        className="actions-menu-danger"
                        type="button"
                        onClick={() => beginDelete(organization)}
                      >
                        <Trash2 aria-hidden="true" size={14} /> Delete
                      </button>
                    </li>
                  </ActionsMenu>
                </div>
              </article>
            ))}
          </div>
        )}
        {total > 0 && (
          <OrganizationListPager
            basePath="/admin/organizations"
            page={page}
            pageCount={Math.max(1, Math.ceil(total / pageSize))}
            pageSize={pageSize}
            state={filters}
            total={total}
          />
        )}
      </section>

      {editor && (
        <div className="modal-backdrop" onMouseDown={(event) => {
          if (event.target === event.currentTarget) closeEditor();
        }}>
          <section
            aria-labelledby="organization-editor-title"
            aria-modal="true"
            className="modal-card"
            ref={dialogRef}
            role="dialog"
            tabIndex={-1}
          >
            <div className="modal-head">
              <div>
                <p className="eyebrow">
                  {editor.kind === "identity"
                    ? "Provider identity"
                    : editor.kind === "delete" ? "Delete for good" : "Shared organization"}
                </p>
                <h2 id="organization-editor-title">
                  {editor.kind === "create"
                    ? "Add church or club"
                    : editor.kind === "edit"
                      ? `Edit ${editor.organization.name}`
                      : editor.kind === "delete"
                        ? `Delete ${editor.organization.name}`
                      : editor.identity
                        ? `Correct ${externalSystemLabels[editor.identity.provider]}`
                        : `Link ${editor.organization.name}`}
                </h2>
              </div>
              <button
                aria-label="Close"
                className="icon-button modal-close-button"
                disabled={saving}
                onClick={closeEditor}
                type="button"
              >
                <X aria-hidden="true" size={18} />
              </button>
            </div>

            {editor.kind === "delete" ? (
              <form className="form-stack" onSubmit={confirmDelete}>
                {!editor.check ? (
                  error ? null : <p className="quiet-copy">Checking what this would remove…</p>
                ) : editor.check.blockers.length > 0 ? (
                  <>
                    <p className="quiet-copy">This can&apos;t be deleted yet:</p>
                    <ul className={styles.deleteList}>
                      {editor.check.blockers.map((blocker) => <li key={blocker}>{blocker}</li>)}
                    </ul>
                  </>
                ) : (
                  <>
                    <p className="quiet-copy">
                      This can&apos;t be undone. Deleting removes the {editor.check.type === "CLUB" ? "club" : "church"} and
                      everything that belongs only to it:
                    </p>
                    <ul className={styles.deleteList}>
                      {editor.check.type === "CLUB" && (
                        <>
                          <li>{editor.check.removes.rosterMembers} roster {editor.check.removes.rosterMembers === 1 ? "entry" : "entries"}, with their birth dates</li>
                          <li>{editor.check.removes.clubRoles} club admin {editor.check.removes.clubRoles === 1 ? "role" : "roles"} and {editor.check.removes.invites} {editor.check.removes.invites === 1 ? "invite" : "invites"}</li>
                          <li>{editor.check.removes.monthlyReports} {editor.check.removes.monthlyReports === 1 ? "Monthly Record" : "Monthly Records"} and the club profile</li>
                          {(editor.check.removes.adventurerReports ?? 0) > 0 && <li>{editor.check.removes.adventurerReports} Adventurer monthly {editor.check.removes.adventurerReports === 1 ? "report" : "reports"}</li>}
                          {editor.check.removes.documents > 0 && <li>{editor.check.removes.documents} uploaded club {editor.check.removes.documents === 1 ? "document" : "documents"}, and the stored {editor.check.removes.documents === 1 ? "file" : "files"}</li>}
                          {(editor.check.removes.pastMemberHonors ?? 0) > 0 && <li>{editor.check.removes.pastMemberHonors} past member {editor.check.removes.pastMemberHonors === 1 ? "honor" : "honors"} in the club&apos;s archive</li>}
                        </>
                      )}
                      <li>{editor.check.removes.providerIdentifiers} provider {editor.check.removes.providerIdentifiers === 1 ? "identifier" : "identifiers"}</li>
                    </ul>
                    <p className="quiet-copy">People&apos;s own accounts are not deleted. To keep the history, deactivate it instead.</p>
                    <label>
                      <span>Type <strong translate="no">{editor.check.name}</strong> to confirm</span>
                      <input autoComplete="off" name="confirmName" required maxLength={200} />
                    </label>
                  </>
                )}
                {error && <DialogError text={error} />}
                <div className="form-actions">
                  <button className="secondary-button" disabled={saving} onClick={closeEditor} type="button">
                    {editor.check?.blockers.length ? "Close" : "Cancel"}
                  </button>
                  {editor.check && editor.check.blockers.length === 0 && (
                    <HeldSaveButton danger held={saving} heldLabel="Deleting…" icon={<Trash2 aria-hidden="true" size={15} />} label={`Delete ${editor.check.name}`} />
                  )}
                </div>
              </form>
            ) : editor.kind === "identity" ? (
              <form
                className="form-stack"
                onChange={(event) => {
                  const data = new FormData(event.currentTarget);
                  const text = (name: string) => String(data.get(name) ?? "");
                  setFormDirty(identityFormDirty(editor.identity ?? null, { provider: text("provider"), providerScope: text("providerScope"), externalId: text("externalId"), displayLabel: text("displayLabel") }));
                }}
                onSubmit={saveIdentity}
              >
                <label>
                  Provider
                  <select
                    name="provider"
                    defaultValue={editor.identity?.provider ?? "EADVENTIST"}
                  >
                    {Object.entries(externalSystemLabels).map(([value, label]) => (
                      <option key={value} value={value}>{label}</option>
                    ))}
                  </select>
                </label>
                <div className="form-grid two-column">
                  <label>
                    Provider scope
                    <input
                      name="providerScope"
                      maxLength={120}
                      placeholder="Optional account or conference"
                      defaultValue={editor.identity?.providerScope ?? ""}
                    />
                  </label>
                  <label>
                    Provider identifier
                    <input
                      defaultValue={editor.identity?.externalId ?? ""}
                      name="externalId"
                      required
                      maxLength={240}
                    />
                  </label>
                </div>
                <label>
                  Display label
                  <input
                    name="displayLabel"
                    maxLength={160}
                    placeholder="Optional readable provider name"
                    defaultValue={editor.identity?.displayLabel ?? ""}
                  />
                </label>
                <p className={styles.formHelp}>
                  Provider identifiers are durable reconciliation keys. Names
                  and email addresses are never used as automatic sync keys.
                </p>
                {error && <DialogError text={error} />}
                <div className="form-actions">
                  <button className="secondary-button" disabled={saving} onClick={closeEditor} type="button">
                    Cancel
                  </button>
                  <HeldSaveButton held={saving} icon={<Link2 aria-hidden="true" size={15} />} label={editor.identity ? "Save correction" : "Link identifier"} />
                </div>
              </form>
            ) : (
              <form
                className="form-stack"
                onChange={(event) => {
                  const data = new FormData(event.currentTarget);
                  setFormDirty(organizationFormDirty(editor.kind === "edit" ? editor.organization : null, {
                    name: String(data.get("name") ?? ""),
                    parentOrganizationId: String(data.get("parentOrganizationId") ?? ""),
                    isActive: data.get("isActive") === "on",
                  }));
                }}
                onSubmit={saveOrganization}
              >
                {editor.kind === "create" && (
                  <label>
                    Organization type
                    <select
                      name="type"
                      value={createType}
                      onChange={(event) => setCreateType(
                        event.target.value as "CHURCH" | "CLUB",
                      )}
                    >
                      <option value="CHURCH">Church</option>
                      <option value="CLUB">Club</option>
                    </select>
                  </label>
                )}
                <label>
                  Name
                  <input
                    defaultValue={editor.kind === "edit" ? editor.organization.name : ""}
                    name="name"
                    required
                    maxLength={160}
                  />
                </label>
                {(editor.kind === "edit"
                  ? editor.organization.type === "CLUB"
                  : createType === "CLUB") && (
                  <label>
                    Sponsoring church or company
                    <select
                      defaultValue={editor.kind === "edit"
                        ? editor.organization.parentOrganizationId ?? ""
                        : ""}
                      name="parentOrganizationId"
                      required
                    >
                      <option disabled value="">Choose a church or company</option>
                      {activeSponsors.map((sponsor) => (
                        <option key={sponsor.id} value={sponsor.id}>{sponsorOptionLabel(sponsor)}</option>
                      ))}
                      {/* Keep the club's current sponsor selectable even when it
                          is inactive, so saving never quietly moves the club
                          (and its invoices) to another church. The server asks
                          staff to choose an active one. */}
                      {editor.kind === "edit"
                        && editor.organization.parentOrganizationId
                        && !activeSponsors.some((sponsor) => sponsor.id === editor.organization.parentOrganizationId)
                        && (() => {
                          const current = sponsorOptions.find((sponsor) => sponsor.id === editor.organization.parentOrganizationId);
                          return (
                            <option value={editor.organization.parentOrganizationId}>
                              {current ? sponsorOptionLabel(current) : "Current sponsor"} (inactive)
                            </option>
                          );
                        })()}
                    </select>
                  </label>
                )}
                <label className={styles.checkbox}>
                  <input
                    defaultChecked={editor.kind === "edit"
                      ? editor.organization.isActive
                      : true}
                    name="isActive"
                    type="checkbox"
                  />
                  Active in the shared directory
                </label>
                {error && <DialogError text={error} />}
                <div className="form-actions">
                  <button className="secondary-button" disabled={saving} onClick={closeEditor} type="button">
                    Cancel
                  </button>
                  <HeldSaveButton held={saving} icon={<Save aria-hidden="true" size={15} />} label="Save organization" />
                </div>
              </form>
            )}
          </section>
        </div>
      )}
      {confirmDialog}
    </div>
  );
}
