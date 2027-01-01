import { lazy, Suspense, useEffect, useMemo, useRef, useState, type CSSProperties, type FormEvent, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from "react";
import {
  browserSupportsWebAuthn,
  startAuthentication,
  startRegistration,
} from "@simplewebauthn/browser";
import type {
  PublicKeyCredentialCreationOptionsJSON,
  PublicKeyCredentialRequestOptionsJSON,
} from "@simplewebauthn/browser";
import {
  ArrowRight,
  Bell,
  Check,
  ChevronRight,
  CircleUserRound,
  Cloud,
  Copy,
  FileCheck2,
  FileClock,
  FilePenLine,
  Download,
  BookOpen,
  Braces,
  Building2,
  FilePlus2,
  FileUp,
  Files,
  History,
  Inbox,
  KeyRound,
  LayoutDashboard,
  LogOut,
  Mail,
  Menu,
  Plus,
  Save,
  Server,
  Settings,
  Trash2,
  ShieldCheck,
  UserPlus,
  UsersRound,
  X,
} from "lucide-react";
import {
  MAX_WORD_DOCUMENT_BYTES,
  TEMPLATE_VARIABLES,
  approvalBlock,
  approvalStateOf,
  canReadContract,
  companySignersOf,
  currentApproval,
  customFieldsIn,
  findBlanks,
  ownerAccountIdOf,
  requiredEntityFieldsForTemplate,
  type Agreement,
  type AgreementFields,
  type ContractRules,
  type CreateAgreement,
  type CreateTemplate,
  type ContractRef,
  type ExternalContract,
  type Notification,
  type CustomerEntity,
  type EntityBranding,
  type Template,
} from "@bytecrunch/contracts-domain";
import { readBrandImage } from './brand-image';
import { confirmItsMe } from "./passkeys";
import { ReminderSettings, SignerReminderSettings } from "./ReminderSettings";
import { MembershipInvitationPage } from "./MembershipInvitation";
import { emailNote, useEmailStatuses } from "./email-status";
import { SigningSettings } from "./SigningSettings";
import {
  api,
  ContractChangedError,
  statusLabel,
  toUpload,
  type EntityMemberList,
  type EntityRole,
  type Passkey,
  type PublicVerification,
  type RecipientInboxItem,
  type User,
  type PluginInstallation,
  type PluginManifest,
  type Integration,
} from "./api";
import ExternalPortal from "./ExternalPortal";
import { ProductLogo, usePageBrand, useInstallation } from "./installation";
import { SetupWizard } from "./SetupWizard";
import { InstallationSettings } from "./InstallationSettings";
import { CompanyDetails } from "./CompanyDetails";
import { ContractPeoplePanel, ContractRulesSettings, canChooseSigners, myOpenApproval, mySignerOn, personOf, type PeopleDialogKind } from "./ContractPeople";
import { PositionSettings } from './PositionSettings';
import { WebhookManager } from "./WebhookManager";
import { BulkBar, DeletionLog, contractKey } from "./BulkContracts";
import { ExternalContractDetail, ExternalContractDialog, SignedElsewhereBadge } from "./ExternalContracts";
import { KeyDateCell, KeyDatesPanel, UpcomingDates } from "./KeyDates";
import { WordEditorDialog } from "./WordEditorDialog";
import { EndAgreementDialog, closedMessage, type EndingAction } from "./AgreementLifecycle";
import { AgreementFieldsDialog, BlanksDialog, FieldInputs, fieldValues } from "./AgreementFields";
import {
  DirectContractEditor,
  DocumentCommentCard,
  RedlineCard,
  RedlineLegend,
  isDraftSuggestion,
  SIGNATURE_BLOCKS_PLACEHOLDER,
  SelectableContract,
  type DraftSaveState,
  documentPreviewVersion,
  type TextSelection,
} from "./ReviewWorkspace";
import {
  NextActionBanner,
  SignatureBlocks,
  SignatureCeremony,
} from "./SigningExperience";
import {
  BrandIdentity,
  BusyMark,
  Dialog,
  IconButton,
  InlineAlert,
  ThemeToggle,
} from "./components";

const WordDocument = lazy(() => import("./WordDocument"));
const DocumentPreview = lazy(() => import("./DocumentPreview"));
const WordRedlineDialog = lazy(() => import("./WordRedlineDialog"));

type View =
  "dashboard" | "my-work" | "agreements" | "templates" | "members" | "settings" | "installation";

function App() {
  if (window.location.pathname === "/invite") return <ExternalPortal />;
  if (window.location.pathname === "/inbox") return <RecipientInboxPage />;
  if (window.location.pathname === "/membership")
    return <MembershipInvitationPage />;
  if (window.location.pathname.startsWith('/verify/')) return <VerificationPage />;
  return <AdminApp />;
}

function VerificationPage() {
  usePageBrand();
  const code = decodeURIComponent(window.location.pathname.slice('/verify/'.length));
  const [result, setResult] = useState<PublicVerification>(); const [error, setError] = useState<string>(); const [busy, setBusy] = useState(false);
  useEffect(() => { if (!code) { setError('The verification code is missing.'); return; } void api.verifyAgreement(code).then(setResult).catch((cause) => setError(cause instanceof Error ? cause.message : 'Verification failed.')); }, [code]);
  return <main className="membership-invitation verification-page"><section>
    <ProductLogo compact /><span className="bc-eyebrow bc-text-orange">// DOCUMENT VERIFICATION</span>
    {result ? <>
      <h1>{result.validation?.documentIntegrityValid ? 'Document integrity verified' : 'Document could not be verified'}</h1>
      <p><strong>{result.title}</strong> was completed on {new Date(result.executedAt).toLocaleString()}.</p>
      <div className="verification-facts"><span>Agreement ID<strong>{result.agreementId}</strong></span><span>Revision<strong>{result.revision}</strong></span><span>Seal profile<strong>{result.validation?.profile ?? 'Unavailable'}</strong></span><span>Certificate trust<strong>{result.validation?.certificateTrust.replaceAll('_', ' ') ?? 'Unavailable'}</strong></span></div>
      <div className="verification-signers">{result.signers.map((signer) => <span key={`${signer.name}-${signer.signedAt}`}><Check /> <strong>{signer.name}</strong> signed {new Date(signer.signedAt).toLocaleString()}</span>)}</div>
      {result.validation?.limitations.map((limitation) => <small key={limitation}>{limitation}</small>)}
      {result.executedPdf && <button className="button button-accent" disabled={busy} onClick={() => { setBusy(true); void api.downloadVerifiedAgreement(code).catch((cause) => setError(cause instanceof Error ? cause.message : 'Download failed.')).finally(() => setBusy(false)); }}>{busy ? <><BusyMark /> Downloading…</> : <><Download /> Download sealed PDF</>}</button>}
    </> : !error ? <div className="portal-loading"><BusyMark /></div> : null}
    {error && <div className="inline-error">{error}</div>}
  </section></main>;
}

function AdminApp() {
  const [view, setView] = useState<View>(() => new URLSearchParams(window.location.search).has("settings") ? "settings" : "dashboard");
  const [user, setUser] = useState<User>();
  const [agreements, setAgreements] = useState<Agreement[]>([]);
  const [templates, setTemplates] = useState<Template[]>([]);
  const [notifications, setNotifications] = useState<Notification[]>([]);
  const [showNotifications, setShowNotifications] = useState(false);
  const [selected, setSelected] = useState<Agreement>();
  const [creating, setCreating] = useState(false);
  const [externalContracts, setExternalContracts] = useState<ExternalContract[]>([]);
  const [openContractId, setOpenContractId] = useState<string>();
  const [addingContract, setAddingContract] = useState(false);
  const [creatingEntity, setCreatingEntity] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [signingOut, setSigningOut] = useState(false);
  const [setupSkipped, setSetupSkipped] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string>();

  async function refresh() {
    try {
      setLoading(true);
      setError(undefined);
      let nextUser = await api.me();
      // Email links name the company, so they open for people who belong to several.
      const query = new URLSearchParams(window.location.search);
      const linkedCompany = query.get("company");
      if (linkedCompany) {
        query.delete("company");
        window.history.replaceState({}, "", `${window.location.pathname}${query.size ? `?${query}` : ""}`);
        if (linkedCompany !== nextUser.activeEntityId && nextUser.entities.some((item) => item.entityId === linkedCompany)) {
          api.selectEntity(linkedCompany);
          nextUser = await api.me();
        }
      }
      if (!nextUser.activeEntityId) {
        setUser(nextUser);
        setAgreements([]);
        setExternalContracts([]);
        setTemplates([]);
        setNotifications([]);
        return;
      }
      api.selectEntity(nextUser.activeEntityId);
      const [nextAgreements, nextTemplates, nextNotifications, nextContracts] =
        await Promise.all([
          api.agreements(),
          api.templates(),
          api.notifications(),
          api.externalContracts(),
        ]);
      setUser(nextUser);
      setAgreements(nextAgreements);
      setExternalContracts(nextContracts);
      setTemplates(nextTemplates);
      setNotifications(nextNotifications);
      const linkedContract = new URLSearchParams(window.location.search).get("contract");
      if (linkedContract && nextContracts.some((item) => item.id === linkedContract)) {
        window.history.replaceState({}, "", window.location.pathname);
        openContract(linkedContract);
      }
      if (selected)
        setSelected(nextAgreements.find((item) => item.id === selected.id));
      else {
        const linkedAgreement = new URLSearchParams(window.location.search).get(
          "agreement",
        );
        if (linkedAgreement) {
          const match = nextAgreements.find(
            (item) => item.id === linkedAgreement,
          );
          if (match) {
            setSelected(match);
            setView("agreements");
          }
        }
      }
    } catch (cause) {
      setError(
        cause instanceof Error ? cause.message : "Could not load contracts.",
      );
    } finally {
      setLoading(false);
    }
  }
  useEffect(() => {
    void refresh();
  }, []);
  useEffect(() => {
    if (!user) return;
    const timer = window.setInterval(
      () =>
        void api
          .notifications()
          .then(setNotifications)
          .catch(() => undefined),
      15_000,
    );
    return () => window.clearInterval(timer);
  }, [user]);

  // The menu exists only where the sidebar is hidden, so widening the window closes it.
  useEffect(() => {
    const wide = window.matchMedia("(min-width: 1001px)");
    const close = () => { if (wide.matches) setMenuOpen(false); };
    wide.addEventListener("change", close);
    return () => wide.removeEventListener("change", close);
  }, []);

  // Leaving the agreements page or changing company closes the open contract.
  useEffect(() => {
    if (view !== "agreements") setOpenContractId(undefined);
  }, [view]);

  /** Handing a contract over, or a colleague limiting it, can end this person's own access. */
  const canStillOpen = (contract: Agreement | ExternalContract) => !user || canReadContract(contract, personOf(user));
  function openContract(id: string) {
    setSelected(undefined);
    setOpenContractId(id);
    setView("agreements");
  }
  function openAgreement(agreement: Agreement) {
    setOpenContractId(undefined);
    setSelected(agreement);
    setView("agreements");
  }
  async function openPersonalWork(item: RecipientInboxItem) {
    try {
      setLoading(true);
      api.selectEntity(item.tenantId);
      const [nextUser, agreement] = await Promise.all([
        api.me(),
        api.agreement(item.agreementId),
      ]);
      setUser(nextUser);
      setSelected(agreement);
      setView("agreements");
    } catch (cause) {
      setError(
        cause instanceof Error
          ? cause.message
          : "Could not open this agreement.",
      );
    } finally {
      setLoading(false);
    }
  }

  const counts = useMemo(
    () => ({
      active: agreements.filter(
        (item) =>
          !["executed", "declined", "voided", "expired"].includes(item.status),
      ).length,
      review: agreements.filter((item) => item.status === "in_review").length,
      signing: agreements.filter((item) =>
        ["out_for_signature", "partially_signed"].includes(item.status),
      ).length,
      executed: agreements.filter((item) => item.status === "executed").length + externalContracts.length,
    }),
    [agreements, externalContracts],
  );
  const activeMembership = user?.entities.find(
    (item) => item.entityId === user.activeEntityId,
  );
  const canWriteAgreements = Boolean(activeMembership?.permissions.includes("agreements.write"));
  const openedContract = externalContracts.find((item) => item.id === openContractId);
  usePageBrand(activeMembership?.entity.branding);

  if (!user && !loading) return <SignIn {...(error ? { error } : {})} />;
  // Offered to installation owners until it is finished, and again from the Installation page.
  const rerun = new URLSearchParams(window.location.search).get("setup") === "1";
  if (user && !setupSkipped && (user.setupRequired || (rerun && user.installationOwner)))
    return (
      <SetupWizard
        user={user}
        onSkip={() => { window.history.replaceState({}, "", "/"); setSetupSkipped(true); }}
        onDone={(entityId) => {
          window.history.replaceState({}, "", "/");
          api.selectEntity(entityId);
          void refresh();
        }}
      />
    );
  if (user && user.entities.length === 0)
    return (
      <CustomerEntityOnboarding
        user={user}
        onCreated={(entityId) => {
          api.selectEntity(entityId);
          void refresh();
        }}
      />
    );

  function go(next: View) {
    // Agreements goes back to whatever was open there.
    if (next !== "agreements") setSelected(undefined);
    setView(next);
    setMenuOpen(false);
  }
  const navigation = (
    <nav className="side-nav" aria-label="Primary navigation">
      <NavButton icon={<LayoutDashboard />} active={view === "dashboard"} onClick={() => go("dashboard")}>Overview</NavButton>
      <NavButton icon={<Inbox />} active={view === "my-work"} onClick={() => go("my-work")}>My work</NavButton>
      <NavButton icon={<Files />} active={view === "agreements"} onClick={() => go("agreements")}>Agreements</NavButton>
      {activeMembership?.permissions.includes("templates.read") && (
        <NavButton icon={<BookOpen />} active={view === "templates"} onClick={() => go("templates")}>Templates</NavButton>
      )}
      {activeMembership?.permissions.includes("members.manage") && (
        <NavButton icon={<UsersRound />} active={view === "members"} onClick={() => go("members")}>People</NavButton>
      )}
      <NavButton icon={<Settings />} active={view === "settings"} onClick={() => go("settings")}>Settings</NavButton>
      {user?.installationOwner && (
        <NavButton icon={<Server />} active={view === "installation"} onClick={() => go("installation")}>Installation</NavButton>
      )}
    </nav>
  );
  const signedInAs = (
    <div className="sidebar-foot">
      <EnvironmentLabel />
      <div className="user-block">
        <CircleUserRound />
        <div>
          <strong>{user?.name}</strong>
          <span>{user?.email}</span>
        </div>
      </div>
      {user && (
        <button
          className="nav-button sign-out"
          disabled={signingOut}
          onClick={() => {
            setSigningOut(true);
            void api.signOut().catch((cause) => {
              setSigningOut(false);
              setMenuOpen(false);
              setError(cause instanceof Error ? cause.message : "Could not sign you out. Try again.");
            });
          }}
        >
          <LogOut />
          <span>{signingOut ? "Signing out…" : "Sign out"}</span>
        </button>
      )}
    </div>
  );
  // Most accounts belong to one company, so there is nothing to choose between.
  const companySwitcher = user && user.entities.length > 1 && (
    <label className="company-switcher">
      <Building2 />
      <select
        aria-label="Company you are acting for"
        value={user.activeEntityId ?? ""}
        onChange={(event) => {
          api.selectEntity(event.target.value);
          setSelected(undefined);
          setOpenContractId(undefined);
          setMenuOpen(false);
          void refresh();
        }}
      >
        {user.entities.map((membership) => (
          <option key={membership.entityId} value={membership.entityId}>
            {membership.entity.legalName}
          </option>
        ))}
      </select>
    </label>
  );

  return (
    <div className="app-shell">
      <aside className="sidebar">
        <button className="brand" onClick={() => go("dashboard")}>
          <BrandIdentity branding={activeMembership?.entity.branding} />
        </button>
        {navigation}
        {signedInAs}
      </aside>

      <main className="main-panel">
        <header className="topbar">
          <div className="topbar-menu">
            <IconButton
              label="Open menu"
              aria-haspopup="dialog"
              aria-expanded={menuOpen}
              onClick={() => { setShowNotifications(false); setMenuOpen(true); }}
            >
              <Menu />
            </IconButton>
            <button className="topbar-brand" onClick={() => go("dashboard")}>
              <BrandIdentity branding={activeMembership?.entity.branding} />
            </button>
          </div>
          {companySwitcher}
          <div className="top-actions">
            <button
              className="icon-button notification-trigger"
              aria-label="Notifications"
              onClick={() => setShowNotifications((value) => !value)}
            >
              <Bell />
              {notifications.some((item) => !item.readAt) && (
                <i>{notifications.filter((item) => !item.readAt).length}</i>
              )}
            </button>
            <ThemeToggle />
            <button
              className="button button-accent"
              onClick={() => setCreating(true)}
            >
              <Plus /> <span className="new-agreement-label">New agreement</span>
            </button>
          </div>
        </header>
        {showNotifications && (
          <NotificationCenter
            notifications={notifications}
            onClose={() => setShowNotifications(false)}
            onReadAll={() =>
              void api.readAllNotifications().then(() =>
                setNotifications((items) =>
                  items.map((item) => ({
                    ...item,
                    readAt: item.readAt ?? new Date().toISOString(),
                  })),
                ),
              )
            }
            onOpen={(notification) =>
              void api.readNotification(notification.id).then(() => {
                setNotifications((items) =>
                  items.map((item) =>
                    item.id === notification.id
                      ? { ...item, readAt: new Date().toISOString() }
                      : item,
                  ),
                );
                if (!notification.agreementId) {
                  if (externalContracts.some((item) => item.id === notification.externalContractId)) openContract(notification.externalContractId!);
                  setShowNotifications(false);
                  return;
                }
                // Read it again: it changed, or this person only just got access to it.
                void api.agreement(notification.agreementId).then((agreement) => {
                  setAgreements((items) => [agreement, ...items.filter((item) => item.id !== agreement.id)]);
                  openAgreement(agreement);
                }).catch((cause: unknown) => setError(cause instanceof Error ? cause.message : "Could not open this agreement."));
                setShowNotifications(false);
              })
            }
          />
        )}

        {error && (
          <InlineAlert
            className="error-banner"
            onDismiss={() => setError(undefined)}
          >
            {error}
          </InlineAlert>
        )}
        {loading && <div className="loading-line" />}
        {view === "dashboard" && (
          <Dashboard
            agreements={agreements}
            accountId={user?.id ?? ""}
            counts={counts}
            externalContracts={externalContracts}
            onOpen={openAgreement}
            onOpenContract={(contract) => openContract(contract.id)}
            onCreate={() => setCreating(true)}
          />
        )}
        {view === "my-work" && (
          <PersonalWork
            severalCompanies={Boolean(user && user.entities.length > 1)}
            onOpen={(item) => void openPersonalWork(item)}
            onError={setError}
          />
        )}
        {view === "agreements" &&
          (openedContract ? (
            <ExternalContractDetail
              key={openedContract.id}
              contract={openedContract}
              person={personOf(user!)}
              canEdit={canWriteAgreements}
              canDelete={Boolean(activeMembership?.permissions.includes("entity.manage"))}
              onBack={() => setOpenContractId(undefined)}
              onSaved={(contract) => {
                setExternalContracts((items) => items.flatMap((item) => item.id !== contract.id ? [item] : canStillOpen(contract) ? [contract] : []));
                if (!canStillOpen(contract)) setOpenContractId(undefined);
              }}
              onDeleted={() => {
                setExternalContracts((items) => items.filter((item) => item.id !== openedContract.id));
                setOpenContractId(undefined);
              }}
              onError={setError}
            />
          ) : selected ? (
            <AgreementDetail
              agreement={selected}
              user={user!}
              canWrite={canWriteAgreements}
              onBack={() => setSelected(undefined)}
              onUpdate={(agreement) => {
                const open = canStillOpen(agreement);
                setSelected(open ? agreement : undefined);
                setAgreements((items) =>
                  items.flatMap((item) =>
                    item.id !== agreement.id ? [item] : open ? [agreement] : [],
                  ),
                );
              }}
              rules={activeMembership!.entity.contractRules}
              onError={setError}
            />
          ) : (
            <AgreementList
              agreements={agreements}
              externalContracts={externalContracts}
              onOpen={openAgreement}
              onOpenContract={(contract) => openContract(contract.id)}
              canDelete={Boolean(activeMembership?.permissions.includes("entity.manage"))}
              onDeleted={(deleted) => {
                const gone = new Set(deleted.map(contractKey));
                setAgreements((items) => items.filter((item) => !gone.has(contractKey({ kind: "agreement", id: item.id }))));
                setExternalContracts((items) => items.filter((item) => !gone.has(contractKey({ kind: "external", id: item.id }))));
              }}
              onError={setError}
              {...(canWriteAgreements ? { onAddContract: () => setAddingContract(true) } : {})}
            />
          ))}
        {view === "templates" && user && (
          <TemplateWorkspace
            key={user.activeEntityId}
            templates={templates}
            entityName={activeMembership?.entity.legalName ?? "Your company"}
            userName={user.name}
            canWrite={Boolean(
              activeMembership?.permissions.includes("templates.write"),
            )}
            onCreated={(template) =>
              setTemplates((items) => [template, ...items])
            }
            onError={setError}
          />
        )}
        {view === "members" && user && (
          <MemberSettings user={user} onError={setError} />
        )}
        {view === "installation" && user?.installationOwner && (
          <InstallationSettings
            currentEmail={user.email}
            onOwnershipLost={() => {
              setView("dashboard");
              void refresh();
            }}
            onError={setError}
          />
        )}
        {view === "settings" && activeMembership && (
          <CompanySettings
            key={activeMembership.entityId}
            entity={activeMembership.entity}
            canManage={activeMembership.permissions.includes("entity.manage")}
            onAddCompany={() => setCreatingEntity(true)}
            onSaved={(entity) => setUser((current) => current ? {
              ...current,
              entities: current.entities.map((membership) => membership.entityId === entity.id ? { ...membership, entity } : membership),
            } : current)}
            onError={setError}
          />
        )}
      </main>
      {menuOpen && (
        <Dialog labelledBy="menu-heading" onClose={() => setMenuOpen(false)} overlayClassName="menu-backdrop" className="menu-drawer">
          <header>
            <h2 id="menu-heading">Menu</h2>
            <ThemeToggle />
            <IconButton label="Close menu" onClick={() => setMenuOpen(false)}><X /></IconButton>
          </header>
          {companySwitcher}
          {navigation}
          {signedInAs}
        </Dialog>
      )}
      {creating && (
        <CreateAgreementModal
          templates={latestTemplates(templates)}
          onClose={() => setCreating(false)}
          onCreated={(agreement) => {
            setAgreements((items) => [agreement, ...items]);
            setCreating(false);
            openAgreement(agreement);
          }}
          onError={setError}
        />
      )}
      {addingContract && (
        <ExternalContractDialog
          onClose={() => setAddingContract(false)}
          onSaved={(contract) => {
            setExternalContracts((items) => [contract, ...items]);
            setAddingContract(false);
            openContract(contract.id);
          }}
        />
      )}
      {creatingEntity && (
        <CreateEntityModal
          onClose={() => setCreatingEntity(false)}
          onCreated={(entityId) => {
            api.selectEntity(entityId);
            setCreatingEntity(false);
            setSelected(undefined);
            setView("settings");
            void refresh();
          }}
          onError={setError}
        />
      )}
    </div>
  );
}

function NotificationCenter({
  notifications,
  onClose,
  onReadAll,
  onOpen,
}: {
  notifications: Notification[];
  onClose: () => void;
  onReadAll: () => void;
  onOpen: (notification: Notification) => void;
}) {
  return (
    <aside className="notification-center">
      <header>
        <div>
          <span className="bc-eyebrow bc-text-orange">// ACTIVITY</span>
          <h2>Notifications</h2>
        </div>
        <button className="icon-button" onClick={onClose}>
          <X />
        </button>
      </header>
      <div className="notification-toolbar">
        <span>
          {notifications.filter((item) => !item.readAt).length} unread
        </span>
        {notifications.some((item) => !item.readAt) && (
          <button className="text-button" onClick={onReadAll}>
            Mark all read
          </button>
        )}
      </div>
      <div className="notification-list">
        {notifications.length === 0 ? (
          <p className="notification-empty">No notifications yet.</p>
        ) : (
          notifications.map((notification) => (
            <button
              className={notification.readAt ? "" : "unread"}
              key={notification.id}
              onClick={() => onOpen(notification)}
            >
              <i />
              <div>
                <strong>{notification.title}</strong>
                <p>{notification.body}</p>
                <span>
                  {notification.actorName} ·{" "}
                  {new Date(notification.createdAt).toLocaleString()}
                </span>
              </div>
            </button>
          ))
        )}
      </div>
    </aside>
  );
}

function NavButton({
  icon,
  active,
  onClick,
  children,
}: {
  icon: React.ReactNode;
  active: boolean;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      className={`nav-button ${active ? "active" : ""}`}
      onClick={onClick}
    >
      {icon}
      <span>{children}</span>
    </button>
  );
}

/** Marks anything that is not the live install; the live one shows nothing. */
function EnvironmentLabel() {
  const { environment } = useInstallation();
  if (!environment || environment === "production") return null;
  const onThisComputer = ["localhost", "127.0.0.1"].includes(window.location.hostname);
  const name = environment === "staging" ? "Staging" : environment === "test" ? "Test" : onThisComputer ? "Local" : "Development";
  return (
    <div className="environment">
      <span className="status-dot not-live" /> {name} environment
    </div>
  );
}

function SignIn({ error }: { error?: string }) {
  usePageBrand();
  const [companySlug, setCompanySlug] = useState('');
  return (
    <main className="signin">
      <div className="bc-bytewave" />
      <section>
        <ProductLogo />
        <span className="bc-eyebrow">// AGREEMENT INFRASTRUCTURE</span>
        <h1>Contracts move faster when the workflow is clear.</h1>
        <p>
          Review, redline, execute, and verify agreements from one auditable
          workspace.
        </p>
        {error && <div className="error-banner">{error}</div>}
        <div className="signin-actions">
          <a className="button button-accent" href={api.loginUrlFor(`${window.location.pathname}${window.location.search}`)}>
            Sign in or create a company <ArrowRight />
          </a>
          <a className="button button-secondary" href="/inbox">
            Open invited agreements
          </a>
        </div>
        <form className="company-sso-login" onSubmit={(event) => { event.preventDefault(); if (companySlug) window.location.assign(api.entitySsoUrl(companySlug)); }}><label>Use your company SSO<div><input required pattern="[a-z0-9]+(?:-[a-z0-9]+)*" value={companySlug} onChange={(event) => setCompanySlug(event.target.value.toLowerCase())} placeholder="company-workspace" /><button className="button button-secondary">Continue</button></div><small>Enter the workspace identifier provided by your company.</small></label></form>
      </section>
    </main>
  );
}

function PersonalWork({
  severalCompanies,
  onOpen,
  onError,
}: {
  severalCompanies: boolean;
  onOpen: (item: RecipientInboxItem) => void;
  onError: (message: string) => void;
}) {
  const [items, setItems] = useState<RecipientInboxItem[]>();
  useEffect(() => {
    void api
      .myWork()
      .then(setItems)
      .catch((cause) =>
        onError(
          cause instanceof Error ? cause.message : "Could not load your work.",
        ),
      );
  }, []);
  return (
    <div className="page">
      <div className="page-heading">
        <div>
          <span className="bc-eyebrow bc-text-orange">
            // YOUR INBOX
          </span>
          <h1>My work</h1>
          <p>
            Reviews, approvals and signatures assigned to you
            {severalCompanies ? ", across all your companies" : ""}.
          </p>
        </div>
      </div>
      {!items ? (
        <div className="member-loading">
          <BusyMark /> Loading assignments…
        </div>
      ) : (
        <WorkItemList
          items={items}
          onOpen={onOpen}
          empty="Nothing needs your attention yet."
        />
      )}
    </div>
  );
}

function RecipientInboxPage() {
  usePageBrand();
  const { productName } = useInstallation();
  const [items, setItems] = useState<RecipientInboxItem[]>();
  const [passkeys, setPasskeys] = useState<Passkey[]>([]);
  const [email, setEmail] = useState("");
  const [requestId, setRequestId] = useState<string>();
  const [code, setCode] = useState("");
  const [expiresAt, setExpiresAt] = useState<string>();
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [checking, setChecking] = useState(true);
  useEffect(() => {
    void Promise.all([api.recipientInbox(), api.recipientPasskeys()])
      .then(([nextItems, nextPasskeys]) => {
        setItems(nextItems);
        setPasskeys(nextPasskeys);
      })
      .catch(() => undefined)
      .finally(() => setChecking(false));
  }, []);
  async function requestCode(event: FormEvent) {
    event.preventDefault();
    try {
      setBusy(true);
      setError(undefined);
      const response = await api.requestRecipientCode(email);
      setRequestId(response.requestId);
      setExpiresAt(response.expiresAt);
      if (response.developmentCode) setCode(response.developmentCode);
    } catch (cause) {
      setError(
        cause instanceof Error ? cause.message : "Could not request a code.",
      );
    } finally {
      setBusy(false);
    }
  }
  async function verify(event: FormEvent) {
    event.preventDefault();
    if (!requestId) return;
    try {
      setBusy(true);
      setError(undefined);
      await api.verifyRecipientCode(requestId, code);
      const [nextItems, nextPasskeys] = await Promise.all([
        api.recipientInbox(),
        api.recipientPasskeys(),
      ]);
      setItems(nextItems);
      setPasskeys(nextPasskeys);
    } catch (cause) {
      setError(
        cause instanceof Error ? cause.message : "Could not verify that code.",
      );
    } finally {
      setBusy(false);
    }
  }
  async function signInWithPasskey() {
    try {
      setBusy(true);
      setError(undefined);
      const generated = await api.recipientPasskeyOptions();
      const response = await startAuthentication({
        optionsJSON:
          generated.options as unknown as PublicKeyCredentialRequestOptionsJSON,
      });
      await api.verifyRecipientPasskey(generated.requestId, response);
      const [nextItems, nextPasskeys] = await Promise.all([
        api.recipientInbox(),
        api.recipientPasskeys(),
      ]);
      setItems(nextItems);
      setPasskeys(nextPasskeys);
    } catch (cause) {
      setError(
        cause instanceof Error
          ? cause.message
          : "The passkey could not be used.",
      );
    } finally {
      setBusy(false);
    }
  }
  async function addPasskey() {
    try {
      setBusy(true);
      setError(undefined);
      const generated = await api.recipientPasskeyRegistrationOptions();
      const response = await startRegistration({
        optionsJSON:
          generated.options as unknown as PublicKeyCredentialCreationOptionsJSON,
      });
      await api.verifyRecipientPasskeyRegistration(
        generated.requestId,
        response,
      );
      setPasskeys(await api.recipientPasskeys());
    } catch (cause) {
      setError(
        cause instanceof Error
          ? cause.message
          : "The passkey could not be created.",
      );
    } finally {
      setBusy(false);
    }
  }
  async function removePasskey(passkey: Passkey) {
    if (
      !window.confirm(
        `Remove ${passkey.name}? You can still return with an email code.`,
      )
    )
      return;
    try {
      setBusy(true);
      setError(undefined);
      await api.deleteRecipientPasskey(passkey.id);
      setPasskeys(await api.recipientPasskeys());
    } catch (cause) {
      setError(
        cause instanceof Error
          ? cause.message
          : "The passkey could not be removed.",
      );
    } finally {
      setBusy(false);
    }
  }
  async function open(item: RecipientInboxItem) {
    try {
      setBusy(true);
      await api.openRecipientAgreement(item.accessId);
      window.location.assign("/invite");
    } catch (cause) {
      setError(
        cause instanceof Error
          ? cause.message
          : "Could not open that agreement.",
      );
      setBusy(false);
    }
  }
  if (checking)
    return (
      <main className="recipient-inbox-page">
        <div className="portal-loading">
          <BusyMark />
        </div>
      </main>
    );
  return (
    <main className="recipient-inbox-page">
      <header>
        <div>
          <ProductLogo compact />
          <strong>{productName}</strong>
        </div>
        {items && (
          <div className="recipient-account-actions">
            {browserSupportsWebAuthn() && (
              <button
                disabled={busy}
                className="button button-secondary button-small"
                onClick={() => void addPasskey()}
              >
                <KeyRound />
                {passkeys.length ? "Add another passkey" : "Add a passkey"}
              </button>
            )}
            <button
              className="button button-secondary button-small"
              onClick={() =>
                void api.logoutRecipient().then(() => {
                  setItems(undefined);
                  setPasskeys([]);
                })
              }
            >
              <LogOut /> Sign out
            </button>
          </div>
        )}
      </header>
      {items ? (
        <section className="recipient-inbox-content">
          <span className="bc-eyebrow bc-text-orange">// YOUR AGREEMENTS</span>
          <h1>Welcome back.</h1>
          <p>
            Every agreement assigned to this email address, across all senders.
          </p>
          {passkeys.length > 0 && (
            <div className="passkey-status">
              <KeyRound />
              <span>
                <strong>
                  {passkeys.length} passkey{passkeys.length === 1 ? "" : "s"}{" "}
                  ready
                </strong>
                <small>
                  Use a passkey next time instead of waiting for email.
                </small>
              </span>
              <div>
                {passkeys.map((passkey) => (
                  <button
                    key={passkey.id}
                    disabled={busy}
                    title={`Remove ${passkey.name}`}
                    aria-label={`Remove ${passkey.name}`}
                    onClick={() => void removePasskey(passkey)}
                  >
                    {passkey.name}
                    <X />
                  </button>
                ))}
              </div>
            </div>
          )}
          <WorkItemList
            items={items}
            onOpen={open}
            empty="There are no active agreement assignments for this address."
          />
          {error && <div className="inline-error">{error}</div>}
        </section>
      ) : (
        <section className="recipient-login">
          <div>
            <Mail />
            <span className="bc-eyebrow bc-text-orange">
              // SECURE RECIPIENT ACCESS
            </span>
            <h1>Return to your agreements.</h1>
            <p>
              Enter the email address that received an agreement invitation.
              We’ll send a six-digit code if active assignments exist.
            </p>
            {browserSupportsWebAuthn() && (
              <button
                disabled={busy}
                className="button button-secondary passkey-login"
                onClick={() => void signInWithPasskey()}
              >
                <KeyRound /> Use a passkey
              </button>
            )}
          </div>
          {!requestId ? (
            <form onSubmit={(event) => void requestCode(event)}>
              <label>
                Email address
                <input
                  required
                  type="email"
                  autoComplete="email webauthn"
                  value={email}
                  onChange={(event) => setEmail(event.target.value)}
                  placeholder="you@example.com"
                />
              </label>
              {error && <div className="inline-error">{error}</div>}
              <button disabled={busy} className="button button-accent">
                {busy ? (
                  <>
                    <BusyMark /> Sending…
                  </>
                ) : (
                  <>
                    Email me a code <ArrowRight />
                  </>
                )}
              </button>
              <small>
                For privacy, the response is the same whether or not an
                assignment exists.
              </small>
            </form>
          ) : (
            <form onSubmit={(event) => void verify(event)}>
              <KeyRound />
              <label>
                Six-digit code
                <input
                  required
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  pattern="[0-9]{6}"
                  maxLength={6}
                  value={code}
                  onChange={(event) =>
                    setCode(event.target.value.replace(/\D/g, "").slice(0, 6))
                  }
                />
              </label>
              {error && <div className="inline-error">{error}</div>}
              <button
                disabled={busy || code.length !== 6}
                className="button button-accent"
              >
                {busy ? (
                  <>
                    <BusyMark /> Verifying…
                  </>
                ) : (
                  <>
                    Open my inbox <ArrowRight />
                  </>
                )}
              </button>
              <button
                type="button"
                className="text-button"
                onClick={() => {
                  setRequestId(undefined);
                  setCode("");
                  setError(undefined);
                }}
              >
                Use another email
              </button>
              {expiresAt && (
                <small>
                  Code expires {new Date(expiresAt).toLocaleTimeString()}.
                </small>
              )}
            </form>
          )}
        </section>
      )}
    </main>
  );
}

function WorkItemList({
  items,
  onOpen,
  empty,
}: {
  items: RecipientInboxItem[];
  onOpen: (item: RecipientInboxItem) => void;
  empty: string;
}) {
  if (items.length === 0)
    return (
      <div className="work-empty">
        <Inbox />
        <p>{empty}</p>
      </div>
    );
  return (
    <div className="work-list">
      {items.map((item) => (
        <button
          key={`${item.tenantId}:${item.agreementId}:${item.participantId}`}
          onClick={() => onOpen(item)}
        >
          <span className={`work-action ${item.action}`}>{item.action}</span>
          <div>
            <strong>{item.title}</strong>
            <p>
              {item.entityName} · {statusLabel(item.agreementStatus)}
            </p>
          </div>
          <time>{new Date(item.updatedAt).toLocaleDateString()}</time>
          <ChevronRight />
        </button>
      ))}
    </div>
  );
}

function CustomerEntityOnboarding({
  user,
  onCreated,
}: {
  user: User;
  onCreated: (entityId: string) => void;
}) {
  const { accentColor, secondaryColor } = useInstallation();
  const [step, setStep] = useState<1 | 2 | 3>(1);
  const [entity, setEntity] = useState<CustomerEntity>();
  const [legalName, setLegalName] = useState("");
  const [slug, setSlug] = useState("");
  const [businessAddress, setBusinessAddress] = useState("");
  const [registrationNumber, setRegistrationNumber] = useState("");
  const [jurisdiction, setJurisdiction] = useState("");
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [branding, setBranding] = useState<EntityBranding>({ displayName: null, primaryColor: accentColor, secondaryColor, logoDataUrl: null, markDataUrl: null });
  const suggestedSlug = (value: string) =>
    value
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "");
  const readImage = (file: File, field: 'logoDataUrl' | 'markDataUrl') => {
    setError(undefined);
    readBrandImage(file).then((image) => setBranding((current) => ({ ...current, [field]: image })), (cause: unknown) => setError(cause instanceof Error ? cause.message : 'This image could not be read.'));
  };
  async function submitEntity(event: FormEvent) {
    event.preventDefault();
    try {
      setBusy(true);
      setError(undefined);
      const entity = await api.createEntity({
        legalName,
        slug,
        ...(businessAddress ? { businessAddress } : {}),
        ...(registrationNumber ? { registrationNumber } : {}),
        ...(jurisdiction ? { jurisdiction } : {}),
      });
      api.selectEntity(entity.id); setEntity(entity); setBranding((current) => ({ ...current, displayName: entity.legalName })); setStep(2);
    } catch (cause) {
      setError(
        cause instanceof Error
          ? cause.message
          : "Could not create the company.",
      );
    } finally {
      setBusy(false);
    }
  }
  async function submitBranding(event: FormEvent) { event.preventDefault(); if (!entity) return; try { setBusy(true); setError(undefined); const updated = await api.updateEntityBranding(branding); setEntity(updated); setStep(3); } catch (cause) { setError(cause instanceof Error ? cause.message : 'Could not save company branding.'); } finally { setBusy(false); } }
  return (
    <main className="entity-onboarding">
      <section className="entity-onboarding-intro">
        <ProductLogo />
        <span className="bc-eyebrow bc-text-orange">
          // WELCOME, {user.name.toUpperCase()}
        </span>
        <h1>Set up your company.</h1>
        <p>
          Add the company you make agreements for. Its agreements, people, and
          branding live in one workspace.
        </p>
        <ol className="onboarding-steps"><li className={step >= 1 ? 'active' : ''}>Company</li><li className={step >= 2 ? 'active' : ''}>Brand</li><li className={step >= 3 ? 'active' : ''}>Integrations</li></ol>
      </section>
      {step === 1 && <form
        className="entity-onboarding-form"
        onSubmit={(event) => void submitEntity(event)}
      >
        <span className="bc-eyebrow bc-text-blue">// COMPANY</span>
        <h2>Set up your workspace</h2>
        <label>
          Legal name
          <input
            required
            value={legalName}
            onChange={(event) => {
              const previousSuggestion = suggestedSlug(legalName);
              setLegalName(event.target.value);
              if (!slug || slug === previousSuggestion)
                setSlug(suggestedSlug(event.target.value));
            }}
            placeholder="Example ApS"
          />
        </label>
        <label>
          Workspace identifier
          <input
            required
            pattern="[a-z0-9]+(?:-[a-z0-9]+)*"
            value={slug}
            onChange={(event) => setSlug(event.target.value.toLowerCase())}
            placeholder="example-aps"
          />
          <small>
            Used in API context and cannot be changed in this version.
          </small>
        </label>
        <label>
          Business address
          <textarea
            value={businessAddress}
            onChange={(event) => setBusinessAddress(event.target.value)}
            rows={3}
          />
        </label>
        <div className="form-split">
          <label>
            Registration number
            <input
              value={registrationNumber}
              onChange={(event) => setRegistrationNumber(event.target.value)}
            />
          </label>
          <label>
            Jurisdiction
            <input
              value={jurisdiction}
              onChange={(event) => setJurisdiction(event.target.value)}
              placeholder="e.g. DK"
            />
          </label>
        </div>
        {error && <div className="inline-error">{error}</div>}
        <button disabled={busy} className="button button-accent">
          {busy ? (
            <>
              <BusyMark /> Creating…
            </>
          ) : (
            <>
              Create company <ArrowRight />
            </>
          )}
        </button>
        <small>Signed in as {user.email}</small>
      </form>}
      {step === 2 && <form className="entity-onboarding-form" onSubmit={(event) => void submitBranding(event)}>
        <span className="bc-eyebrow bc-text-blue">// COMPANY BRAND</span><h2>Make the workspace yours</h2>
        <label>Display name<input required value={branding.displayName ?? ''} onChange={(event) => setBranding((current) => ({ ...current, displayName: event.target.value }))} /></label>
        <div className="form-split"><label>Primary colour<input type="color" value={branding.primaryColor} onChange={(event) => setBranding((current) => ({ ...current, primaryColor: event.target.value }))} /></label><label>Secondary colour<input type="color" value={branding.secondaryColor} onChange={(event) => setBranding((current) => ({ ...current, secondaryColor: event.target.value }))} /></label></div>
        <div className="form-split"><label>Square symbol<input type="file" accept="image/png,image/jpeg,image/webp,image/svg+xml" onChange={(event) => { const file = event.target.files?.[0]; if (file) readImage(file, 'logoDataUrl'); }} /><small>The symbol alone, without the company name. Used as the browser tab icon and in small spaces. SVG or raster, up to 300 KB.</small></label><label>Horizontal logo<input type="file" accept="image/png,image/jpeg,image/webp,image/svg+xml" onChange={(event) => { const file = event.target.files?.[0]; if (file) readImage(file, 'markDataUrl'); }} /><small>The full logo with the company name. Used in the workspace, in emails and on signed PDFs. SVG or raster, up to 300 KB.</small></label></div>
        <div className="onboarding-brand-preview" style={{ borderColor: branding.primaryColor }}><BrandIdentity branding={branding} /></div>
        {error && <div className="inline-error">{error}</div>}<footer><button type="button" className="button button-secondary" onClick={() => setStep(3)}>Skip for now</button><button disabled={busy} className="button button-accent">{busy ? <><BusyMark /> Saving…</> : <>Continue <ArrowRight /></>}</button></footer>
      </form>}
      {step === 3 && entity && <OnboardingIntegrationSetup entity={entity} onError={setError} onComplete={() => onCreated(entity.id)} {...(error ? { error } : {})} />}
    </main>
  );
}

function Dashboard({
  agreements,
  accountId,
  counts,
  externalContracts,
  onOpen,
  onOpenContract,
  onCreate,
}: {
  agreements: Agreement[];
  accountId: string;
  counts: Record<string, number>;
  externalContracts: ExternalContract[];
  onOpen: (agreement: Agreement) => void;
  onOpenContract: (contract: ExternalContract) => void;
  onCreate: () => void;
}) {
  const attention = agreements.filter(
    (agreement) => nextActionFor(agreement, accountId).actionable,
  );
  return (
    <div className="page">
      <div className="page-heading">
        <div>
          <span className="bc-eyebrow bc-text-orange">// OVERVIEW</span>
          <h1>Agreements in motion.</h1>
          <p>Everything that needs review, resolution, or signature.</p>
        </div>
        <button className="button button-secondary" onClick={onCreate}>
          Create agreement <ArrowRight />
        </button>
      </div>
      <section className="metric-grid">
        <Metric
          label="Active"
          value={counts.active ?? 0}
          icon={<FileClock />}
        />
        <Metric
          label="In review"
          value={counts.review ?? 0}
          icon={<FilePenLine />}
        />
        <Metric
          label="Signing"
          value={counts.signing ?? 0}
          icon={<ShieldCheck />}
        />
        <Metric
          label="Executed"
          value={counts.executed ?? 0}
          {...(externalContracts.length ? { note: `${externalContracts.length} signed elsewhere` } : {})}
          icon={<FileCheck2 />}
        />
      </section>
      {attention.length > 0 && (
        <section className="section-block">
          <div className="section-title">
            <div>
              <span className="bc-eyebrow bc-text-orange">
                // NEEDS YOUR ATTENTION
              </span>
              <h2>Your next actions</h2>
            </div>
            <b className="attention-count">
              {String(attention.length).padStart(2, "0")}
            </b>
          </div>
          <div className="attention-grid">
            {attention.map((agreement) => {
              const next = nextActionFor(agreement, accountId);
              return (
                <button key={agreement.id} onClick={() => onOpen(agreement)}>
                  <span>{next.label}</span>
                  <strong>{agreement.title}</strong>
                  <p>{next.body}</p>
                  <ArrowRight />
                </button>
              );
            })}
          </div>
        </section>
      )}
      <UpcomingDates agreements={agreements} contracts={externalContracts} onOpenAgreement={onOpen} onOpenContract={onOpenContract} />
      <section className="section-block">
        <div className="section-title">
          <div>
            <span className="bc-eyebrow">// RECENT</span>
            <h2>Latest agreements</h2>
          </div>
        </div>
        {agreements.length || externalContracts.length ? (
          <AgreementTable agreements={agreements} externalContracts={externalContracts} limit={6} onOpen={onOpen} onOpenContract={onOpenContract} />
        ) : (
          <EmptyState onCreate={onCreate} />
        )}
      </section>
    </div>
  );
}

function Metric({
  label,
  value,
  note,
  icon,
}: {
  label: string;
  value: number;
  note?: string;
  icon: React.ReactNode;
}) {
  return (
    <article className="metric">
      <div className="metric-icon">{icon}</div>
      <strong>{String(value).padStart(2, "0")}</strong>
      <span>{label}{note && <small>{note}</small>}</span>
    </article>
  );
}

function AgreementList({
  agreements,
  externalContracts,
  onOpen,
  onOpenContract,
  onAddContract,
  canDelete,
  onDeleted,
  onError,
}: {
  agreements: Agreement[];
  externalContracts: ExternalContract[];
  onOpen: (agreement: Agreement) => void;
  onOpenContract: (contract: ExternalContract) => void;
  onAddContract?: () => void;
  canDelete: boolean;
  onDeleted: (contracts: ContractRef[]) => void;
  onError: (message: string | undefined) => void;
}) {
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const contracts: ContractRef[] = [
    ...agreements.map(({ id }) => ({ kind: "agreement" as const, id })),
    ...externalContracts.map(({ id }) => ({ kind: "external" as const, id })),
  ].filter((item) => selected.has(contractKey(item)));
  return (
    <div className="page">
      <div className="page-heading">
        <div>
          <span className="bc-eyebrow bc-text-blue">// REPOSITORY</span>
          <h1>Agreements</h1>
          <p>The current record of every negotiation and execution.</p>
        </div>
        {onAddContract && (
          <button className="button button-secondary" onClick={onAddContract}>
            <Plus /> Add signed contract
          </button>
        )}
      </div>
      <AgreementTable agreements={agreements} externalContracts={externalContracts} onOpen={onOpen} onOpenContract={onOpenContract} selection={{ selected, onChange: setSelected }} />
      <BulkBar selected={contracts} canDelete={canDelete} onClear={() => setSelected(new Set())} onDeleted={onDeleted} onError={onError} />
    </div>
  );
}

function latestTemplates(templates: Template[]): Template[] {
  return [...templates]
    .sort(
      (left, right) =>
        right.version - left.version ||
        right.createdAt.localeCompare(left.createdAt),
    )
    .filter(
      (template, index, items) =>
        items.findIndex((item) => item.key === template.key) === index,
    );
}

function assertWordFile(file: File): void {
  if (!/\.docx$/i.test(file.name)) throw new Error("Choose a Word document saved as .docx. Open an older .doc file in Word and save it as .docx first.");
  if (file.size > MAX_WORD_DOCUMENT_BYTES) throw new Error("Word documents may be up to 15 MB.");
}

const suggestTemplateKey = (value: string) =>
  value.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");

function TemplateWorkspace({
  templates,
  entityName,
  userName,
  canWrite,
  onCreated,
  onError,
}: {
  templates: Template[];
  entityName: string;
  userName: string;
  canWrite: boolean;
  onCreated: (template: Template) => void;
  onError: (message: string) => void;
}) {
  const latest = latestTemplates(templates);
  const [selectedKey, setSelectedKey] = useState(latest[0]?.key);
  const [editor, setEditor] = useState<{ base?: Template }>();
  const [wordEditor, setWordEditor] = useState<{ base?: Template; source: Blob; fileName: string }>();
  const [opening, setOpening] = useState(false);
  const filePicker = useRef<HTMLInputElement>(null);
  const selected = latest.find((item) => item.key === selectedKey) ?? latest[0];
  const versions = selected
    ? templates
        .filter((item) => item.key === selected.key)
        .sort((left, right) => right.version - left.version)
    : [];
  function importWord(file: File | undefined) {
    if (!file) return;
    try {
      assertWordFile(file);
      setWordEditor({ source: file, fileName: file.name });
    } catch (cause) {
      onError((cause as Error).message);
    }
  }
  async function editTemplate(base: Template) {
    if (!base.document) return setEditor({ base });
    try {
      setOpening(true);
      setWordEditor({ base, source: await api.templateDocument(base.id), fileName: base.document.fileName });
    } catch (cause) {
      onError(cause instanceof Error ? cause.message : "Could not open the Word document.");
    } finally {
      setOpening(false);
    }
  }
  async function publish(input: CreateTemplate) {
    const created = await api.createTemplate(input);
    onCreated(created);
    setSelectedKey(created.key);
    setEditor(undefined);
    setWordEditor(undefined);
  }
  const createButtons = (
    <div className="template-create-actions">
      <input ref={filePicker} type="file" hidden accept=".docx" onChange={(event) => { importWord(event.target.files?.[0]); event.target.value = ""; }} />
      <button className="button button-secondary" onClick={() => setEditor({})}><Plus /> Write as text</button>
      <button className="button button-accent" onClick={() => filePicker.current?.click()}><FileUp /> Import Word document</button>
    </div>
  );
  return (
    <div className="page template-page">
      <div className="page-heading">
        <div>
          <span className="bc-eyebrow bc-text-orange">
            // {entityName.toUpperCase()} · TEMPLATES
          </span>
          <h1>Reusable agreements.</h1>
          <p>
            Templates belong to {entityName}. Published versions remain immutable so existing agreements never
            change underneath their participants.
          </p>
        </div>
        {canWrite && latest.length > 0 && createButtons}
      </div>
      {latest.length === 0 ? (
        <div className="work-empty">
          <BookOpen />
          <p>No templates exist for {entityName}.</p>
          {canWrite && createButtons}
        </div>
      ) : (
        <div className="template-workspace">
          <aside className="template-library">
            <header>
              <span className="bc-eyebrow">// LIBRARY</span>
              <b>{String(latest.length).padStart(2, "0")}</b>
            </header>
            {latest.map((template) => (
              <button
                key={template.key}
                className={selected?.key === template.key ? "active" : ""}
                onClick={() => setSelectedKey(template.key)}
              >
                <BookOpen />
                <span>
                  <strong>{template.name}</strong>
                  <small>
                    {template.key} · latest v{template.version}
                  </small>
                </span>
              </button>
            ))}
          </aside>
          {selected && (
            <section className="template-detail">
              <header>
                <div>
                  <span className="bc-eyebrow bc-text-blue">
                    // ACTIVE VERSION
                  </span>
                  <h2>{selected.name}</h2>
                  <p>{selected.description || "No description provided."}</p>
                </div>
                {canWrite && (
                  <button
                    className="button button-secondary"
                    disabled={opening}
                    onClick={() => void editTemplate(selected)}
                  >
                    {opening ? <><BusyMark /> Opening…</> : <>Edit as new version <History /></>}
                  </button>
                )}
              </header>
              <div className="template-meta">
                <span>
                  Key <b>{selected.key}</b>
                </span>
                <span>
                  Version <b>{selected.version}</b>
                </span>
                <span>
                  Published{" "}
                  <b>{new Date(selected.createdAt).toLocaleDateString()}</b>
                </span>
                {selected.document && <span>
                  Word file <b>{selected.document.fileName}</b>
                </span>}
              </div>
              {selected.document
                ? <WordTemplatePreview key={selected.id} template={selected} onError={onError} />
                : <TemplatePreview content={selected.content} />}
              <div className="template-history">
                <span className="bc-eyebrow">// VERSION HISTORY</span>
                {versions.map((version) => (
                  <div key={version.id}>
                    <span>v{version.version}</span>
                    <p>{version.name}</p>
                    <time>{new Date(version.createdAt).toLocaleString()}</time>
                  </div>
                ))}
              </div>
            </section>
          )}
        </div>
      )}
      {editor && (
        <TemplateEditorModal
          entityName={entityName}
          {...(editor.base ? { base: editor.base } : {})}
          existingKeys={latest.map((item) => item.key)}
          onClose={() => setEditor(undefined)}
          onSave={async (input) => {
            try {
              await publish(input);
            } catch (cause) {
              onError(
                cause instanceof Error
                  ? cause.message
                  : "Could not publish the template.",
              );
              throw cause;
            }
          }}
        />
      )}
      {wordEditor && (
        <WordTemplateEditor
          {...wordEditor}
          entityName={entityName}
          userName={userName}
          existingKeys={latest.map((item) => item.key)}
          onReplace={(file) => { assertWordFile(file); setWordEditor((current) => current && { ...current, source: file, fileName: file.name }); }}
          onClose={() => setWordEditor(undefined)}
          onSave={publish}
        />
      )}
    </div>
  );
}

function WordTemplatePreview({ template, onError }: { template: Template; onError: (message: string) => void }) {
  const [source, setSource] = useState<Blob>();
  const report = useRef(onError);
  report.current = onError;
  useEffect(() => {
    let active = true;
    api.templateDocument(template.id)
      .then((blob) => active && setSource(blob))
      .catch((cause: unknown) => active && report.current(cause instanceof Error ? cause.message : "Could not open the Word document."));
    return () => { active = false; };
  }, [template.id]);
  const loading = <p className="pdf-preview-status" role="status"><BusyMark /> Opening the Word document…</p>;
  return (
    <section className="word-template-preview" aria-label="Word document">
      <span className="bc-eyebrow">// WORD DOCUMENT</span>
      <Suspense fallback={loading}>
        {source ? <WordDocument source={source} fileName={template.document!.fileName} readOnly /> : loading}
      </Suspense>
    </section>
  );
}

function WordTemplateEditor({
  base,
  source,
  fileName,
  entityName,
  userName,
  existingKeys,
  onReplace,
  onClose,
  onSave,
}: {
  base?: Template;
  source: Blob;
  fileName: string;
  entityName: string;
  userName: string;
  existingKeys: string[];
  onReplace: (file: File) => void;
  onClose: () => void;
  onSave: (input: CreateTemplate) => Promise<void>;
}) {
  const [name, setName] = useState(base?.name ?? fileName.replace(/\.docx$/i, "").replace(/[_-]+/g, " ").trim());
  const [key, setKey] = useState(base?.key ?? suggestTemplateKey(name));
  const [description, setDescription] = useState(base?.description ?? "");
  const [replaced, setReplaced] = useState(false);
  const newVersion = Boolean(base) || existingKeys.includes(key);
  return (
    <WordEditorDialog
      eyebrow={entityName.toUpperCase()}
      title={base ? `Create ${base.name} v${base.version + 1}` : "Import a Word template"}
      source={source}
      text={replaced ? undefined : base?.content}
      fileName={fileName}
      userName={userName}
      unsaved={!base || replaced}
      saveLabel={newVersion ? "Publish new version" : "Publish template"}
      note={!base && newVersion ? "This key already exists. Publishing will create its next immutable version." : "Select a blank and choose a field to replace it. With New field you name your own, and the app asks for its value in each agreement. If the document has its own signature lines, use the signature fields there. Otherwise signatures are added at signature_blocks, or at the end."}
      onReplace={(file) => { onReplace(file); setReplaced(true); }}
      onClose={onClose}
      onSave={async (document) => onSave({ key, name, description, document: await toUpload(document, fileName) })}
    >
      <div className="word-editor-fields">
        <label>
          Template name
          <input required maxLength={160} value={name} onChange={(event) => {
            if (!base && (!key || key === suggestTemplateKey(name))) setKey(suggestTemplateKey(event.target.value));
            setName(event.target.value);
          }} />
        </label>
        <label>
          Template key
          <input required disabled={Boolean(base)} pattern="[a-z0-9]+(?:-[a-z0-9]+)*" value={key} onChange={(event) => setKey(event.target.value.toLowerCase())} />
        </label>
        <label>
          Description
          <input maxLength={500} value={description} onChange={(event) => setDescription(event.target.value)} placeholder="When should this template be used?" />
        </label>
      </div>
    </WordEditorDialog>
  );
}

function TemplatePreview({ content }: { content: string }) {
  const parts = content.split(/(\{\{[a-z0-9_.]+\}\})/g);
  return (
    <article className="template-preview">
      <span className="bc-eyebrow">// DOCUMENT PREVIEW</span>
      <div>
        {parts.map((part, index) =>
          part === "{{signature_blocks}}" ? (
            <section className="template-signature-placeholder" key={index}>
              <span>Signature blocks</span>
              <div>
                <i />
                <i />
              </div>
            </section>
          ) : /^\{\{.+\}\}$/.test(part) ? (
            <mark key={index}>{part}</mark>
          ) : (
            <span key={index}>{part}</span>
          ),
        )}
      </div>
    </article>
  );
}

function TemplateEditorModal({
  base,
  entityName,
  existingKeys,
  onClose,
  onSave,
}: {
  base?: Template;
  entityName: string;
  existingKeys: string[];
  onClose: () => void;
  onSave: (input: CreateTemplate) => Promise<void>;
}) {
  const starter = `AGREEMENT\n\nThis agreement is made between {{sender.legal_name}} and {{counterparty.legal_name}}.\n\n1. Terms\nAdd the operative terms here.\n\n{{signature_blocks}}`;
  const [name, setName] = useState(base?.name ?? "");
  const [key, setKey] = useState(base?.key ?? "");
  const [description, setDescription] = useState(base?.description ?? "");
  const [content, setContent] = useState(base?.content ?? starter);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const textArea = useRef<HTMLTextAreaElement>(null);
  function insertVariable(variable: string) {
    const field = textArea.current;
    if (!field) {
      setContent((value) => `${value}${variable}`);
      return;
    }
    const start = field.selectionStart;
    const end = field.selectionEnd;
    setContent(
      (value) => `${value.slice(0, start)}${variable}${value.slice(end)}`,
    );
    requestAnimationFrame(() => {
      field.focus();
      field.setSelectionRange(start + variable.length, start + variable.length);
    });
  }
  async function submit(event: FormEvent) {
    event.preventDefault();
    try {
      setBusy(true);
      setError(undefined);
      await onSave({ key, name, description, content });
    } catch (cause) {
      setError(
        cause instanceof Error
          ? cause.message
          : "Could not publish the template.",
      );
    } finally {
      setBusy(false);
    }
  }
  const createsExistingVersion = !base && existingKeys.includes(key);
  return (
    <Dialog
      labelledBy="template-editor-title"
      onClose={onClose}
      busy={busy}
      overlayClassName="modal-backdrop template-editor-backdrop"
      className="modal template-editor-modal"
    >
      <header>
        <div>
          <span className="bc-eyebrow bc-text-orange">
            // {entityName.toUpperCase()}
          </span>
          <h2 id="template-editor-title">
            {base
              ? `Create ${base.name} v${base.version + 1}`
              : "Create a template"}
          </h2>
        </div>
        <IconButton
          disabled={busy}
          label="Close template editor"
          onClick={onClose}
        >
          <X />
        </IconButton>
      </header>
      <form onSubmit={(event) => void submit(event)}>
        <div className="template-editor-fields">
          <div className="form-split">
            <label>
              Template name
              <input
                required
                value={name}
                onChange={(event) => {
                  const previous = suggestTemplateKey(name);
                  setName(event.target.value);
                  if (!base && (!key || key === previous))
                    setKey(suggestTemplateKey(event.target.value));
                }}
                placeholder="Mutual NDA"
              />
            </label>
            <label>
              Template key
              <input
                required
                disabled={Boolean(base)}
                pattern="[a-z0-9]+(?:-[a-z0-9]+)*"
                value={key}
                onChange={(event) => setKey(event.target.value.toLowerCase())}
                placeholder="mutual-nda"
              />
            </label>
          </div>
          <label>
            Description
            <textarea
              maxLength={500}
              rows={2}
              value={description}
              onChange={(event) => setDescription(event.target.value)}
              placeholder="When should this template be used?"
            />
          </label>
          {createsExistingVersion && (
            <div className="template-version-note">
              <History /> This key already exists. Publishing will create its
              next immutable version.
            </div>
          )}
        </div>
        <div className="template-editor-grid">
          <section>
            <div className="template-editor-toolbar">
              <span>
                <Braces /> Insert variable
              </span>
              {TEMPLATE_VARIABLES.map((variable) => (
                <button
                  type="button"
                  key={variable}
                  onClick={() => insertVariable(variable)}
                >
                  {variable.replace(/[{}]/g, "")}
                </button>
              ))}
            </div>
            <label>
              Document content
              <textarea
                ref={textArea}
                required
                value={content}
                onChange={(event) => setContent(event.target.value)}
                spellCheck
                rows={28}
              />
            </label>
            {!content.includes("{{signature_blocks}}") && (
              <div className="template-warning">
                This template has no signature block placeholder. Signatures can
                still be collected, but they will not appear inside the
                document.
              </div>
            )}
          </section>
          <TemplatePreview content={content} />
        </div>
        {error && <div className="inline-error">{error}</div>}
        <footer>
          <button
            type="button"
            disabled={busy}
            className="button button-secondary"
            onClick={onClose}
          >
            Cancel
          </button>
          <button disabled={busy} className="button button-accent">
            {busy ? (
              <>
                <BusyMark /> Publishing…
              </>
            ) : (
              <>
                <Save />{" "}
                {base || createsExistingVersion
                  ? "Publish new version"
                  : "Publish template"}
              </>
            )}
          </button>
        </footer>
      </form>
    </Dialog>
  );
}

function AgreementTable({
  agreements,
  externalContracts = [],
  limit,
  onOpen,
  onOpenContract,
  selection,
}: {
  agreements: Agreement[];
  externalContracts?: ExternalContract[];
  limit?: number;
  onOpen: (agreement: Agreement) => void;
  onOpenContract?: (contract: ExternalContract) => void;
  selection?: { selected: ReadonlySet<string>; onChange: (selected: ReadonlySet<string>) => void };
}) {
  const allRows = [
    ...agreements.map((agreement) => ({ updatedAt: agreement.updatedAt, agreement, contract: undefined })),
    ...externalContracts.map((contract) => ({ updatedAt: contract.updatedAt, agreement: undefined, contract })),
  ];
  if (externalContracts.length) allRows.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  const rows = allRows.slice(0, limit);
  const keys = rows.map(({ agreement, contract }) => contract ? contractKey({ kind: "external", id: contract.id }) : contractKey({ kind: "agreement", id: agreement.id }));
  const chosen = selection ? keys.filter((key) => selection.selected.has(key)).length : 0;
  const selectCell = (key: string, title: string) => selection && (
    <td className="select-cell" onClick={(event) => event.stopPropagation()}>
      <label><input type="checkbox" aria-label={`Select ${title}`} checked={selection.selected.has(key)} onChange={(event) => {
        const next = new Set(selection.selected);
        if (event.target.checked) next.add(key); else next.delete(key);
        selection.onChange(next);
      }} /></label>
    </td>
  );
  return (
    <div className="table-wrap">
      <table>
        <thead>
          <tr>
            {selection && <th className="select-cell"><label><input type="checkbox" aria-label="Select all contracts" disabled={!keys.length} checked={chosen > 0 && chosen === keys.length} ref={(input) => { if (input) input.indeterminate = chosen > 0 && chosen < keys.length; }} onChange={(event) => selection.onChange(new Set(event.target.checked ? keys : []))} /></label></th>}
            <th>Agreement</th>
            <th>Status</th>
            <th>Participants</th>
            <th>Revision</th>
            <th>Key date</th>
            <th>Updated</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {rows.map(({ agreement, contract }) => contract ? (
            <tr key={contract.id} onClick={() => onOpenContract?.(contract)}>
              {selectCell(contractKey({ kind: "external", id: contract.id }), contract.title)}
              <td className="title-cell">
                <strong>{contract.title}</strong>
                <span>{contract.counterparty} · {contract.platform}{contract.access.visibility === "restricted" ? " · limited access" : ""}</span>
              </td>
              <td><SignedElsewhereBadge /></td>
              <td>—</td>
              <td>—</td>
              <td><KeyDateCell dates={contract} /></td>
              <td>{new Date(contract.updatedAt).toLocaleDateString()}</td>
              <td><ChevronRight /></td>
            </tr>
          ) : (
            <tr key={agreement.id} onClick={() => onOpen(agreement)}>
              {selectCell(contractKey({ kind: "agreement", id: agreement.id }), agreement.title)}
              <td className="title-cell">
                <strong>{agreement.title}</strong>
                <span>
                  {agreement.templateKey} · v{agreement.templateVersion}{agreement.access.visibility === "restricted" ? " · limited access" : ""}
                </span>
              </td>
              <td>
                <StatusBadge status={agreement.status} />
              </td>
              <td>{agreement.participants.length}</td>
              <td className="mono">
                R{String(agreement.revision).padStart(2, "0")}
              </td>
              <td><KeyDateCell dates={agreement.keyDates} /></td>
              <td>{new Date(agreement.updatedAt).toLocaleDateString()}</td>
              <td>
                <ChevronRight />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function StatusBadge({ status }: { status: Agreement["status"] }) {
  const tone =
    status === "executed"
      ? "success"
      : status.includes("signature") || status === "partially_signed"
        ? "blue"
        : status === "in_review"
          ? "orange"
          : "neutral";
  return (
    <span className={`status-badge ${tone}`}>
      <i />
      {statusLabel(status)}
    </span>
  );
}

function counterpartySignaturesComplete(agreement: Agreement) {
  return agreement.parties.every(
    (party) =>
      agreement.participants.filter(
        (participant) =>
          participant.partyId === party.id &&
          participant.role === "signatory" &&
          participant.status === "signed",
      ).length >= party.minimumSignatures,
  );
}
function nextActionFor(agreement: Agreement, accountId: string): {
  actionable: boolean;
  label: string;
  body: string;
} {
  if (myOpenApproval(agreement, accountId))
    return {
      actionable: true,
      label: "Approve or ask for changes",
      body: `${currentApproval(agreement)!.requestedBy.name} is waiting for your approval.`,
    };
  if (
    ["out_for_signature", "partially_signed"].includes(agreement.status) &&
    mySignerOn(agreement, accountId)
  )
    return {
      actionable: true,
      label: "Sign agreement",
      body: "Your signature is required. Sign now while the other signatures are collected.",
    };
  // The remaining steps belong to the owner. Everyone sees them while there is none.
  if ((ownerAccountIdOf(agreement) ?? accountId) !== accountId)
    return { actionable: false, label: "Waiting", body: "Its owner takes the next step." };
  if (
    agreement.status === "in_review" &&
    agreement.reviewAssignedTo === "sender"
  ) {
    const open =
      agreement.suggestions.filter((item) => item.status === "open").length +
      agreement.documentComments.filter((item) => item.status === "open")
        .length;
    return open
      ? {
          actionable: true,
          label: "Review returned changes",
          body: `${open} item${open === 1 ? "" : "s"} need your decision.`,
        }
      : {
          actionable: true,
          label: "Advance the agreement",
          body: "Review is back with you and ready for its next step.",
        };
  }
  if (agreement.status === "draft")
    return {
      actionable: true,
      label: "Invite the counterparty",
      body: "Send the agreement to begin review.",
    };
  return {
    actionable: false,
    label: "Waiting",
    body: "No action is currently required from you.",
  };
}

function EmptyState({ onCreate }: { onCreate: () => void }) {
  return (
    <div className="empty">
      <FilePlus2 />
      <h3>No agreements yet</h3>
      <p>Create one from a versioned template to start the workflow.</p>
      <button className="button button-accent" onClick={onCreate}>
        Create agreement <ArrowRight />
      </button>
    </div>
  );
}

function AgreementDetail({
  agreement,
  user,
  rules,
  canWrite,
  onBack,
  onUpdate,
  onError,
}: {
  agreement: Agreement;
  user: User;
  rules: ContractRules;
  canWrite: boolean;
  onBack: () => void;
  onUpdate: (agreement: Agreement) => void;
  onError: (message: string) => void;
}) {
  const [selection, setSelection] = useState<TextSelection>();
  const [replacementText, setReplacementText] = useState("");
  const [comment, setComment] = useState("");
  const [documentComment, setDocumentComment] = useState("");
  const [activeRedline, setActiveRedline] = useState<string>();
  const [busy, setBusy] = useState<string>();
  const [signing, setSigning] = useState(false);
  const [finishingReview, setFinishingReview] = useState(false);
  const [ending, setEnding] = useState<EndingAction>();
  const [draftState, setDraftState] = useState<DraftSaveState>("saved");
  const [redlineSource, setRedlineSource] = useState<{ blob: Blob; fileName?: string }>();
  const [wordSource, setWordSource] = useState<{ blob: Blob; sha256: string }>();
  const [editingFields, setEditingFields] = useState<AgreementFields>();
  const [peopleDialog, setPeopleDialog] = useState<PeopleDialogKind>();
  const [blankCheck, setBlankCheck] = useState<{ blanks: string[]; send: () => void }>();
  /** Runs a step that sends the document out, after a warning if something is still blank. */
  function checkBlanks(send: () => void) {
    const blanks = findBlanks(wordFile?.text ?? agreement.content, fields);
    if (blanks.length) setBlankCheck({ blanks, send });
    else send();
  }
  async function openWordEditor() {
    try {
      setBusy("word");
      // Editing starts from the newest saved version, and says which one that was when it is saved.
      const latest = await api.agreement(agreement.id);
      onUpdate(latest);
      const sha256 = (latest.documentDraft ?? latest.document)!.sha256;
      setWordSource({ blob: await api.agreementDocument(agreement.id), sha256 });
    } catch (cause) {
      onError(cause instanceof Error ? cause.message : "Could not open the Word document.");
    } finally {
      setBusy(undefined);
    }
  }
  async function openRedlines() {
    try {
      setBusy("redlines");
      setRedlineSource(await api.agreementRedlines(agreement.id));
    } catch (cause) {
      onError(cause instanceof Error ? cause.message : "Could not open the Word document.");
    } finally {
      setBusy(undefined);
    }
  }
  async function mutate(action: () => Promise<Agreement>, label: string) {
    try {
      setBusy(label);
      onUpdate(await action());
      return true;
    } catch (cause) {
      onError(cause instanceof Error ? cause.message : "Action failed.");
      // Show what the other person saved, so the next step starts from it.
      if (cause instanceof ContractChangedError) await api.agreement(agreement.id).then(onUpdate, () => undefined);
      return false;
    } finally {
      setBusy(undefined);
    }
  }
  async function downloadCompletion() {
    try {
      setBusy("download");
      const artifacts = await api.agreementArtifacts(agreement.id);
      const document = artifacts.find((item) => item.kind === "executed_pdf");
      if (!document) throw new Error("The sealed executed PDF is not available yet.");
      await api.downloadAgreementArtifact(agreement.id, document.id);
    } catch (cause) {
      onError(
        cause instanceof Error
          ? cause.message
          : "Could not download the executed agreement.",
      );
    } finally {
      setBusy(undefined);
    }
  }
  async function suggest(event: FormEvent) {
    event.preventDefault();
    if (!selection) return;
    await mutate(
      () =>
        api.addSuggestion(agreement.id, {
          authorSubjectId: user.id,
          originalText: selection.text,
          replacementText,
          comment,
          anchor: { start: selection.start, end: selection.end },
        }),
      "redline",
    );
    setSelection(undefined);
    setReplacementText("");
    setComment("");
    window.getSelection()?.removeAllRanges();
  }
  const openSuggestions = agreement.suggestions.filter(
    (item) => item.status === "open",
  );
  const canEdit =
    canWrite && agreement.status === "in_review" && agreement.reviewAssignedTo === "sender";
  const incomingOpenSuggestions = openSuggestions.filter(
    (item) => item.reviewRound < agreement.reviewRound,
  );
  const mySigner = mySignerOn(agreement, user.id);
  const approvalNeeded = approvalBlock(agreement, rules);
  const approvalPending = approvalStateOf(agreement) === "pending";
  const signingOpen = ["out_for_signature", "partially_signed"].includes(agreement.status);
  const canSignNow = Boolean(mySigner && signingOpen && !approvalNeeded);
  const [emailStatuses, setEmailStatus] = useEmailStatuses(agreement.id, canWrite);
  const pendingInvitee = agreement.participants.find(
    (participant) =>
      participant.id !== agreement.createdByParticipantId &&
      participant.status === "not_invited",
  );
  const wordFile = agreement.documentDraft ?? agreement.document;
  const fields = agreement.fieldsDraft ?? agreement.fields;
  const documentFields = customFieldsIn(wordFile?.text ?? "");
  const emptyFields = documentFields.filter(({ key }) => !fields[key]).length;
  const hasDraft = Boolean(agreement.documentDraft || agreement.fieldsDraft);
  const canEditWord = Boolean(wordFile) && (canEdit || (canWrite && agreement.status === "draft"));
  const canSuggest = Boolean(wordFile) && canEdit && !agreement.documentDraft;
  const openReviewItems =
    openSuggestions.length +
    (hasDraft ? 1 : 0) +
    agreement.documentComments.filter((item) => item.status === "open").length;
  const closed = closedMessage(agreement);
  const canCancel = canWrite && !["executed", "declined", "voided", "expired"].includes(agreement.status);
  const canTakeBack =
    canWrite &&
    (["ready_for_signature", "out_for_signature", "partially_signed"].includes(agreement.status) ||
      (agreement.status === "in_review" && agreement.reviewAssignedTo === "counterparty"));
  const askApproval = { label: "Ask for approval", onClick: () => setPeopleDialog("approval") };
  const nextBanner =
    closed ? (
      <NextActionBanner eyebrow="// CLOSED" waiting title={closed.title} body={closed.body} />
    ) : myOpenApproval(agreement, user.id) ? (
      <NextActionBanner
        title="Your approval is requested"
        body={`${currentApproval(agreement)!.requestedBy.name} asks you to read this contract and approve it before your company signs.`}
        action={{ label: "Answer request", onClick: () => setPeopleDialog("decision") }}
      />
    ) : approvalNeeded && (signingOpen ? companySignersOf(agreement).some((item) => item.status !== "signed") : canEdit && !openReviewItems) ? (
      <NextActionBanner
        waiting={approvalPending}
        title={approvalPending ? "Waiting for internal approval" : "This contract needs approval"}
        body={approvalNeeded}
        {...(canWrite && !approvalPending ? { action: askApproval } : {})}
      />
    ) : canSignNow ? (
      <NextActionBanner
        title="Your signature is required"
        body="The signing version is ready. You and the other required signatories may sign in any order."
        action={{
          label: "Sign agreement",
          onClick: () => setSigning(true),
          busy: busy === "sign",
        }}
      />
    ) : agreement.status === "draft" && canWrite ? (
      <NextActionBanner
        title="Send this agreement for review"
        body="Invite the first counterparty representative. They’ll confirm their entity and review the document in a secure workspace."
        action={{
          label: pendingInvitee
            ? `Invite ${pendingInvitee.name}`
            : "Start review",
          onClick: () =>
            checkBlanks(() => void mutate(
              pendingInvitee
                ? async () => {
                    await api.invite(agreement.id, pendingInvitee.id);
                    return api.agreement(agreement.id);
                  }
                : () => api.startReview(agreement.id),
              "next-action",
            )),
          busy: busy === "next-action",
        }}
      />
    ) : canEdit ? (
      <NextActionBanner
        title={
          incomingOpenSuggestions.length
            ? `Decide ${incomingOpenSuggestions.length} returned redline${incomingOpenSuggestions.length === 1 ? "" : "s"}`
            : openReviewItems
              ? "Your response is ready"
              : "The document is ready to finish"
        }
        body={
          incomingOpenSuggestions.length
            ? `Accept or keep the original explicitly, or ${wordFile ? "suggest other wording" : "edit the clause directly"} to create a counterproposal.`
            : openReviewItems
              ? hasDraft
                ? "Your changes to the Word document are saved. Send them when ready."
                : "Your counterproposals and new redlines are saved. Send them when ready."
              : "You can sign now and request the remaining signatures, or request signatures and sign later."
        }
        action={
          openReviewItems
            ? {
                label: incomingOpenSuggestions.length
                  ? `Resolve ${incomingOpenSuggestions.length} redline${incomingOpenSuggestions.length === 1 ? "" : "s"}`
                  : draftState === "saved"
                    ? "Send changes"
                    : "Saving edits…",
                onClick: () =>
                  checkBlanks(() => void mutate(() => api.sendReview(agreement.id, agreement.version), "review")),
                busy:
                  busy === "review" ||
                  draftState !== "saved" ||
                  incomingOpenSuggestions.length > 0,
              }
            : {
                label:
                  draftState === "saved" ? "Finish review" : "Saving edits…",
                onClick: () => checkBlanks(() => setFinishingReview(true)),
                busy: draftState !== "saved",
              }
        }
      />
    ) : ["out_for_signature", "partially_signed"].includes(agreement.status) ? (
      <NextActionBanner
        waiting
        title="Waiting for signatures"
        body={`${agreement.participants.filter((item) => item.role === "signatory" && item.status === "signed").length} of ${agreement.participants.filter((item) => item.role === "signatory" && item.required).length} required signatories have signed. Everyone may sign in any order.`}
      />
    ) : agreement.status === "in_review" ? (
      <NextActionBanner
        waiting
        title={agreement.reviewAssignedTo === "sender" ? "Review is with your company" : "Review is with the counterparty"}
        body={agreement.reviewAssignedTo === "sender" ? "A colleague who works on contracts takes the next step." : "Their draft work remains private until they send their review."}
      />
    ) : agreement.status === "executed" ? (
      <NextActionBanner
        eyebrow="// COMPLETE"
        waiting
        title="Agreement executed"
        body={`Every required signature was collected on ${agreement.executedAt ? new Date(agreement.executedAt).toLocaleString() : "the final revision"}.`}
      />
    ) : null;
  return (
    <div className="detail-page">
      <div className="detail-bar">
        <button className="text-button" onClick={onBack}>
          ← Agreements
        </button>
        <div className="detail-actions">
          <StatusBadge status={agreement.status} />
          {agreement.status === "executed" && (
            <button
              disabled={Boolean(busy)}
              className="button button-secondary button-small"
              onClick={() => void downloadCompletion()}
            >
              {busy === "download" ? (
                <>
                  <BusyMark /> Preparing…
                </>
              ) : (
                <>
                  <Download /> Download sealed PDF
                </>
              )}
            </button>
          )}
          {agreement.status === 'executed' && agreement.verificationCode && <a className="button button-secondary button-small" href={`/verify/${agreement.verificationCode}`} target="_blank" rel="noreferrer"><ShieldCheck /> Verify</a>}
          {agreement.status === "draft" && canWrite && (
            <button
              disabled={Boolean(busy)}
              className="button button-secondary button-small"
              onClick={() =>
                checkBlanks(() => void mutate(() => api.startReview(agreement.id), "review"))
              }
            >
              {busy === "review" ? (
                <>
                  <BusyMark /> Sending…
                </>
              ) : (
                "Start review"
              )}
            </button>
          )}
          {canEdit &&
            (openReviewItems > 0 || !approvalNeeded) && (
              <button
                disabled={Boolean(busy) || incomingOpenSuggestions.length > 0}
                className={`button ${openReviewItems ? "button-secondary" : "button-accent"} button-small`}
                onClick={() =>
                  checkBlanks(() =>
                    openReviewItems
                      ? void mutate(() => api.sendReview(agreement.id, agreement.version), "review")
                      : setFinishingReview(true),
                  )
                }
              >
                {busy === "review" ? (
                  <>
                    <BusyMark /> Sending…
                  </>
                ) : incomingOpenSuggestions.length ? (
                  `Resolve ${incomingOpenSuggestions.length}`
                ) : openReviewItems ? (
                  "Send changes"
                ) : (
                  "Finish review"
                )}
              </button>
            )}
          {["out_for_signature", "partially_signed"].includes(
            agreement.status,
          ) && canWrite && !approvalNeeded &&
            !agreement.signatureNotificationsSentAt && (
              <button
                disabled={Boolean(busy)}
                className="button button-secondary button-small"
                onClick={() =>
                  void mutate(
                    () => api.sendForSignature(agreement.id, agreement.version),
                    "signature",
                  )
                }
              >
                {busy === "signature" ? (
                  <>
                    <BusyMark /> Sending…
                  </>
                ) : (
                  "Request signatures"
                )}
              </button>
            )}
          {canCancel && (
            <button disabled={Boolean(busy)} className="button button-secondary button-small" onClick={() => setEnding("cancel")}>
              Cancel agreement
            </button>
          )}
          {canTakeBack && (
            <button disabled={Boolean(busy)} className="button button-secondary button-small" onClick={() => setEnding("take-back")}>
              Take back to correct
            </button>
          )}
          {canSignNow && (
            <button
              disabled={Boolean(busy)}
              className="button button-accent button-small"
              onClick={() => setSigning(true)}
            >
              Sign agreement
            </button>
          )}
        </div>
      </div>
      {nextBanner}
      <div className="contract-layout">
        <article className="document">
          <header>
            <span className="bc-eyebrow">
              // REVISION {String(agreement.revision).padStart(2, "0")}
            </span>
            <h1>{agreement.title}</h1>
            <div className="document-meta">
              <span>
                {agreement.templateKey} · v{agreement.templateVersion}
              </span>
              <span>SHA-256 · {agreement.contentSha256.slice(0, 12)}…</span>
            </div>
          </header>
          {wordFile ? (
            <>
              <div className="word-agreement-bar">
                <span>
                  {hasDraft
                    ? "This preview includes your changes. The counterparty sees them after you send them."
                    : openSuggestions.length
                      ? <RedlineLegend count={openSuggestions.length} />
                      : "This is the document that will be signed."}
                </span>
                {hasDraft && canEdit && (
                  <button className="button button-secondary button-small" disabled={Boolean(busy)} onClick={() => {
                    if (window.confirm("Discard your unsent changes to the Word document?")) void mutate(() => api.discardAgreementDocumentDraft(agreement.id), "discard-word");
                  }}>
                    Discard changes
                  </button>
                )}
                {canEditWord && documentFields.length > 0 && (
                  <button className={`button ${emptyFields ? "button-accent" : "button-secondary"} button-small`} disabled={Boolean(busy)} onClick={() => setEditingFields(fields)}>
                    {emptyFields ? `Fill in ${emptyFields} detail${emptyFields === 1 ? "" : "s"}` : "Edit details"}
                  </button>
                )}
                {canEditWord && (agreement.status === "draft" || !openSuggestions.length) && (
                  <button className={`button ${canSuggest ? "button-secondary" : "button-accent"} button-small`} disabled={Boolean(busy)} title={canSuggest ? "Changes made this way are not marked. The counterparty is only told that the document was updated." : undefined} onClick={() => void openWordEditor()}>
                    {busy === "word" ? <><BusyMark /> Opening…</> : <><FilePenLine /> {canSuggest ? "Edit without redlines" : "Edit document"}</>}
                  </button>
                )}
                {canSuggest && (
                  <button className="button button-accent button-small" disabled={Boolean(busy)} onClick={() => void openRedlines()}>
                    {busy === "redlines" ? <><BusyMark /> Opening…</> : <><FilePenLine /> Suggest changes</>}
                  </button>
                )}
              </div>
              <Suspense fallback={<p className="pdf-preview-status" role="status"><BusyMark /> Preparing the document…</p>}>
                <DocumentPreview load={() => api.agreementPreview(agreement.id)} version={documentPreviewVersion(agreement)} />
              </Suspense>
            </>
          ) : (
          <div className="document-paper">
            {canEdit ? (
              <DirectContractEditor
                agreement={agreement}
                busy={busy === "draft"}
                activeRedlineId={activeRedline}
                onOpenRedline={setActiveRedline}
                onStateChange={setDraftState}
                onSave={(content, base) =>
                  mutate(
                    () => api.saveReviewDraft(agreement.id, content, base),
                    "draft",
                  )
                }
              />
            ) : (
              <SelectableContract
                agreement={agreement}
                onSelect={undefined}
                onOpenRedline={setActiveRedline}
              />
            )}
            {(agreement.content.includes(SIGNATURE_BLOCKS_PLACEHOLDER) ||
              agreement.templateKey === "mutual-nda") && (
              <SignatureBlocks agreement={agreement} />
            )}
          </div>
          )}
        </article>
        <aside className="review-panel">
          <div className="review-heading">
            <span className="bc-eyebrow bc-text-orange">// REVIEW</span>
            <strong>
              {`${openSuggestions.length} open redline${openSuggestions.length === 1 ? "" : "s"}`}
            </strong>
          </div>
          {agreement.status === "in_review" && (
            <div className="review-turn">
              <div>
                <span>With {agreement.reviewAssignedTo}</span>
                <p>
                  {canEdit && wordFile
                    ? "Suggest changes in the document or comment. Your work stays private until you send it."
                    : canEdit
                    ? "Edit directly in the document. Your saved redlines stay private until you send changes."
                    : "Waiting for the counterparty to send their review."}
                </p>
              </div>
            </div>
          )}
          <div className="redline-list">
            {agreement.suggestions.map((suggestion) => {
              const isDraftOwner =
                canEdit &&
                suggestion.status === "open" &&
                suggestion.reviewRound === agreement.reviewRound &&
                suggestion.authorSubjectId === user.id;
              const isIncoming =
                canEdit &&
                suggestion.status === "open" &&
                suggestion.reviewRound < agreement.reviewRound;
              return (
                <RedlineCard
                  key={suggestion.id}
                  suggestion={suggestion}
                  active={activeRedline === suggestion.id}
                  busy={Boolean(busy)}
                  canReply={canEdit}
                  canEdit={isDraftOwner}
                  canResolve={isIncoming}
                  onSelect={() => setActiveRedline(suggestion.id)}
                  onReply={(body) =>
                    void mutate(
                      () =>
                        api.replySuggestion(agreement.id, suggestion.id, body),
                      `reply-${suggestion.id}`,
                    )
                  }
                  onEdit={(nextReplacement, nextComment) =>
                    void mutate(
                      () =>
                        api.updateSuggestion(agreement.id, suggestion.id, {
                          replacementText: nextReplacement,
                          comment: nextComment,
                        }),
                      `edit-${suggestion.id}`,
                    )
                  }
                  onRemove={() =>
                    void mutate(
                      () => api.removeSuggestion(agreement.id, suggestion.id),
                      `remove-${suggestion.id}`,
                    )
                  }
                  onResolve={(resolution) =>
                    void mutate(
                      () =>
                        api.resolveSuggestion(
                          agreement.id,
                          suggestion.id,
                          resolution,
                        ),
                      `resolve-${suggestion.id}`,
                    )
                  }
                />
              );
            })}
          </div>
          <div className="document-comments">
            <span className="bc-eyebrow">// GENERAL FEEDBACK</span>
            {agreement.documentComments.map((item) => {
              const isDraftOwner =
                canEdit &&
                item.status === "open" &&
                item.reviewRound === agreement.reviewRound &&
                item.authorId === user.id;
              return (
                <DocumentCommentCard
                  key={item.id}
                  item={item}
                  busy={Boolean(busy)}
                  canEdit={isDraftOwner}
                  canResolve={
                    canEdit && item.status === "open" && !isDraftOwner
                  }
                  onEdit={(body) =>
                    void mutate(
                      () =>
                        api.updateDocumentComment(agreement.id, item.id, body),
                      `edit-comment-${item.id}`,
                    )
                  }
                  onRemove={() =>
                    void mutate(
                      () => api.removeDocumentComment(agreement.id, item.id),
                      `remove-comment-${item.id}`,
                    )
                  }
                  onResolve={() =>
                    void mutate(
                      () => api.resolveDocumentComment(agreement.id, item.id),
                      `comment-${item.id}`,
                    )
                  }
                />
              );
            })}
            {canEdit && (
              <form
                className="thread-reply-wrap"
                onSubmit={(event) => {
                  event.preventDefault();
                  if (!documentComment.trim()) return;
                  void mutate(
                    () =>
                      api.addDocumentComment(
                        agreement.id,
                        documentComment.trim(),
                      ),
                    "document-comment",
                  ).then((saved) => {
                    if (saved) setDocumentComment("");
                  });
                }}
              >
                <div className="thread-reply">
                  <FilePenLine />
                  <input
                    value={documentComment}
                    onChange={(event) => setDocumentComment(event.target.value)}
                    placeholder="Comment on the document overall…"
                  />
                  <button disabled={Boolean(busy)}>
                    {busy === "document-comment" ? <BusyMark /> : "Add"}
                  </button>
                </div>
              </form>
            )}
          </div>
          <ContractPeoplePanel agreement={agreement} person={personOf(user)} rules={rules} dialog={peopleDialog} onDialog={setPeopleDialog} onUpdate={onUpdate} />
          <KeyDatesPanel
            dates={agreement.keyDates}
            canEdit={canWrite}
            onSave={async (dates) => onUpdate(await api.saveKeyDates(agreement.id, dates))}
          />
          <div className="signatories">
            <span className="bc-eyebrow">// PARTIES & PARTICIPANTS</span>
            {agreement.parties.map((party) => (
              <div className="party-row" key={party.id}>
                <strong>
                  {party.entity.legalName ?? "Counterparty details pending"}
                </strong>
                {party.entity.businessAddress && (
                  <address>{party.entity.businessAddress}</address>
                )}
                <span>
                  {party.role} · {party.minimumSignatures} signature
                  {party.minimumSignatures === 1 ? "" : "s"} required ·{" "}
                  {party.entity.verificationStatus.replace("_", " ")}
                </span>
                {party.entity.proposedDetails && (
                  <span>
                    Proposed: {party.entity.proposedDetails.legalName}
                    {party.entity.proposedDetails.businessAddress
                      ? ` · ${party.entity.proposedDetails.businessAddress}`
                      : ""}
                    {party.entity.proposedDetails.registrationNumber
                      ? ` · ${party.entity.proposedDetails.registrationNumber}`
                      : ""}
                    {party.entity.proposedDetails.jurisdiction
                      ? ` · ${party.entity.proposedDetails.jurisdiction}`
                      : ""}
                  </span>
                )}
                {party.role === "sender" && canWrite && canChooseSigners(agreement) && (
                  <button className="button button-secondary button-small" onClick={() => setPeopleDialog("signers")}>Choose who signs</button>
                )}
                {party.entity.verificationStatus === "change_pending" && (
                  <button
                    disabled={Boolean(busy)}
                    onClick={() =>
                      void mutate(
                        () => api.acceptEntity(agreement.id, party.id),
                        `entity-${party.id}`,
                      )
                    }
                  >
                    {busy === `entity-${party.id}` ? (
                      <>
                        <BusyMark /> Accepting…
                      </>
                    ) : (
                      "Accept proposed details"
                    )}
                  </button>
                )}
              </div>
            ))}
            {agreement.participants.map((participant) => (
              <div className="signatory" key={participant.id}>
                <div>
                  <strong>{participant.name}</strong>
                  <span>
                    {participant.email} · {participant.role} ·{" "}
                    {participant.status.replace("_", " ")}
                  </span>
                  {participant.status !== "signed" && emailNote(emailStatuses[participant.id])}
                </div>
                {participant.status === "signed" ? (
                  <span className="signed">
                    <Check /> Signed
                  </span>
                ) : canWrite &&
                  participant.id !== agreement.createdByParticipantId &&
                  (["draft", "in_review"].includes(agreement.status)
                    ? ["not_invited", "invited"].includes(participant.status)
                    : signingOpen && !companySignersOf(agreement).some((item) => item.id === participant.id) && participant.role === "signatory" && !participant.externalPrincipalId && !participant.externalSubjectId) ? (
                  <button
                    disabled={Boolean(busy)}
                    onClick={() => {
                      const invite = () => void mutate(async () => {
                        setEmailStatus(participant.id, (await api.invite(agreement.id, participant.id)).emailStatus);
                        return api.agreement(agreement.id);
                      }, `invite-${participant.id}`);
                      // After the first invitation the document has already been sent.
                      if (agreement.status === "draft") checkBlanks(invite);
                      else invite();
                    }}
                  >
                    {busy === `invite-${participant.id}` ? (
                      <>
                        <BusyMark />{" "}
                        {participant.status !== "not_invited"
                          ? "Resending…"
                          : "Sending…"}
                      </>
                    ) : participant.status !== "not_invited" ? (
                      "Resend invite"
                    ) : (
                      "Send invite"
                    )}
                  </button>
                ) : canSignNow && participant.id === mySigner?.id ? (
                  <button
                    disabled={Boolean(busy)}
                    onClick={() => setSigning(true)}
                  >
                    Sign
                  </button>
                ) : null}
              </div>
            ))}
          </div>
        </aside>
      </div>
      {blankCheck && (
        <BlanksDialog
          blanks={blankCheck.blanks}
          fixLabel={!canEditWord ? undefined : emptyFields ? "Fill in details" : "Edit document"}
          sendLabel="Continue anyway"
          onClose={() => setBlankCheck(undefined)}
          onFix={() => {
            setBlankCheck(undefined);
            if (emptyFields) setEditingFields(fields);
            else if (openSuggestions.length) void openRedlines();
            else void openWordEditor();
          }}
          onSend={() => {
            setBlankCheck(undefined);
            blankCheck.send();
          }}
        />
      )}
      {editingFields && wordFile && (
        <AgreementFieldsDialog
          text={wordFile.text}
          values={fields}
          busy={busy === "fields"}
          note={agreement.status === "draft" ? "Anything you leave empty stays a blank line in the document." : "Saved changes stay private until you send them to the counterparty."}
          onClose={() => setEditingFields(undefined)}
          onSave={(values) => void mutate(() => api.saveAgreementFields(agreement.id, values, editingFields), "fields").then((ok) => { if (ok) setEditingFields(undefined); })}
        />
      )}
      {wordSource && wordFile && (
        <WordEditorDialog
          eyebrow="EDIT AGREEMENT"
          title={agreement.title}
          source={wordSource.blob}
          text={wordFile.text}
          fileName={wordFile.fileName}
          userName={user.name}
          saveLabel="Save changes"
          note={agreement.status === "draft" ? undefined : "Saved changes stay private until you send them to the counterparty."}
          onClose={() => setWordSource(undefined)}
          onSave={async (document) => {
            onUpdate(await api.saveAgreementDocument(agreement.id, { ...await toUpload(document, wordFile.fileName), basedOnSha256: wordSource.sha256 }));
            setWordSource(undefined);
          }}
        />
      )}
      {ending && (
        <EndAgreementDialog
          action={ending}
          agreement={agreement}
          busy={busy === "ending"}
          onClose={() => setEnding(undefined)}
          onConfirm={(reason) =>
            void mutate(
              () => ending === "take-back" ? api.reopenAgreement(agreement.id) : api.voidAgreement(agreement.id, reason),
              "ending",
            ).then(() => setEnding(undefined))
          }
        />
      )}
      {redlineSource && (
        <Suspense fallback={null}>
          <WordRedlineDialog
            title={agreement.title}
            source={redlineSource.blob}
            fileName={redlineSource.fileName ?? "Agreement - redline.docx"}
            userName={user.name}
            onClose={() => setRedlineSource(undefined)}
            onSave={async (document) => {
              const saved = await api.saveAgreementRedlines(agreement.id, document);
              onUpdate(saved);
              return [agreement, saved].some((item) => item.suggestions.some((suggestion) => isDraftSuggestion(item, suggestion)));
            }}
          />
        </Suspense>
      )}
      {finishingReview && (
        <FinishReviewDialog
          busy={Boolean(busy)}
          signs={Boolean(mySigner)}
          signers={companySignersOf(agreement).map((item) => item.personId === user.id ? "you" : item.name)}
          onClose={() => setFinishingReview(false)}
          onRequest={() =>
            void mutate(
              () => api.sendForSignature(agreement.id, agreement.version),
              "signature",
            ).then((ok) => {
              if (ok) setFinishingReview(false);
            })
          }
          onSign={() =>
            void mutate(
              () => api.prepareForSignature(agreement.id, agreement.version),
              "signature",
            ).then((ok) => {
              if (ok) {
                setFinishingReview(false);
                setSigning(true);
              }
            })
          }
        />
      )}
      {signing && mySigner && (
        <SignatureCeremony
          agreement={agreement}
          signer={mySigner}
          busy={busy === "sign"}
          place="workspace"
          loadPrompt={() => api.signingPrompt(agreement.id)}
          onClose={() => setSigning(false)}
          onDownload={() => void api.downloadSigningPdf(agreement.id).catch((cause) => onError(cause instanceof Error ? cause.message : 'Could not download the frozen PDF.'))}
          onSign={(signature, passkey) =>
            void mutate(
              () => api.sign(agreement.id, mySigner.id, agreement.contentSha256, signature, passkey),
              "sign",
            ).then((signed) => {
              if (signed) setSigning(false);
            })
          }
        />
      )}
    </div>
  );
}

function FinishReviewDialog({
  busy,
  signs,
  signers,
  onClose,
  onRequest,
  onSign,
}: {
  busy: boolean;
  signs: boolean;
  signers: string[];
  onClose: () => void;
  onRequest: () => void;
  onSign: () => void;
}) {
  return (
    <Dialog
      labelledBy="finish-review-title"
      onClose={onClose}
      busy={busy}
      className="modal finish-review"
    >
      <header>
        <div>
          <span className="bc-eyebrow bc-text-orange">// FINISH REVIEW</span>
          <h2 id="finish-review-title">The final revision is ready.</h2>
        </div>
        <IconButton
          disabled={busy}
          label="Close review options"
          onClick={onClose}
        >
          <X />
        </IconButton>
      </header>
      <div className="finish-review-options">
        {signers.length > 0 && <p>Signing for your company: {signers.join(", ")}.</p>}
        {signs && <button disabled={busy} onClick={onSign}>
          <ShieldCheck />
          <span>
            <strong>Sign & request signatures</strong>
            <small>
              Add your signature now, then notify every remaining signatory.
            </small>
          </span>
          <ArrowRight />
        </button>}
        <button disabled={busy} onClick={onRequest}>
          <FileCheck2 />
          <span>
            <strong>Request signatures</strong>
            <small>
              {signs ? "Open signing for everyone and add your own signature later." : "Open signing and notify everyone who signs."}
            </small>
          </span>
          <ArrowRight />
        </button>
      </div>
      {busy && (
        <div className="finish-review-busy">
          <BusyMark /> Preparing the signing version…
        </div>
      )}
    </Dialog>
  );
}

function CreateAgreementModal({
  templates,
  onClose,
  onCreated,
  onError,
}: {
  templates: Template[];
  onClose: () => void;
  onCreated: (agreement: Agreement) => void;
  onError: (message: string) => void;
}) {
  type Invitee = {
    id: string;
    name: string;
    email: string;
    role: "reviewer" | "signatory";
  };
  const [title, setTitle] = useState("");
  const [templateKey, setTemplateKey] = useState(templates[0]?.key ?? "");
  const [externalId, setExternalId] = useState("");
  const [busy, setBusy] = useState(false);
  const [entityName, setEntityName] = useState("");
  const [businessAddress, setBusinessAddress] = useState("");
  const [registration, setRegistration] = useState("");
  const [jurisdiction, setJurisdiction] = useState("");
  const [invitees, setInvitees] = useState<Invitee[]>([
    { id: crypto.randomUUID(), name: "", email: "", role: "signatory" },
  ]);
  const [minimumSignatures, setMinimumSignatures] = useState(1);
  const [fields, setFields] = useState<AgreementFields>({});
  const selectedTemplate = templates.find((template) => template.key === templateKey);
  const hasFields = customFieldsIn(selectedTemplate?.content ?? "").length > 0;
  const counterpartyAddressRequired = requiredEntityFieldsForTemplate(selectedTemplate?.content ?? "", "counterparty").includes("businessAddress");
  const updateInvitee = (id: string, patch: Partial<Invitee>) =>
    setInvitees((items) =>
      items.map((item) => (item.id === id ? { ...item, ...patch } : item)),
    );
  async function submit(event: FormEvent) {
    event.preventDefault();
    try {
      setBusy(true);
      const signerCount = invitees.filter(
        (item) => item.role === "signatory",
      ).length;
      if (minimumSignatures > signerCount)
        throw new Error(
          "Required signatures cannot exceed the number of signatories.",
        );
      const input: CreateAgreement = {
        title,
        templateKey,
        participants: [],
        parties: [
          {
            role: "counterparty",
            entity: {
              ...(entityName ? { legalName: entityName } : {}),
              ...(businessAddress ? { businessAddress } : {}),
              ...(registration ? { registrationNumber: registration } : {}),
              ...(jurisdiction ? { jurisdiction } : {}),
            },
            minimumSignatures,
            participants: invitees.map(({ id: _, name, ...person }) => ({
              ...person,
              ...(name ? { name } : {}),
              required: person.role === "signatory",
              permissions:
                person.role === "signatory"
                  ? ["read", "comment", "suggest", "sign", "nominate_signatory"]
                  : ["read", "comment", "suggest", "nominate_signatory"],
            })),
          },
        ],
        metadata: {},
        fields: fieldValues(selectedTemplate?.content ?? "", fields),
        ...(externalId ? { externalId } : {}),
      };
      onCreated(await api.createAgreement(input));
    } catch (cause) {
      onError(
        cause instanceof Error ? cause.message : "Could not create agreement.",
      );
    } finally {
      setBusy(false);
    }
  }
  return (
    <Dialog labelledBy="create-heading" onClose={onClose} busy={busy}>
      <header>
        <div>
          <span className="bc-eyebrow bc-text-orange">// NEW WORKFLOW</span>
          <h2 id="create-heading">Create agreement</h2>
        </div>
        <IconButton
          disabled={busy}
          label="Close agreement form"
          onClick={onClose}
        >
          <X />
        </IconButton>
      </header>
      <form onSubmit={(event) => void submit(event)}>
        <label>
          Agreement title
          <input
            required
            value={title}
            onChange={(event) => setTitle(event.target.value)}
            placeholder="Acme mutual NDA"
          />
        </label>
        <label>
          Template
          <select
            required
            value={templateKey}
            onChange={(event) => setTemplateKey(event.target.value)}
          >
            {templates.map((template) => (
              <option key={template.id} value={template.key}>
                {template.name} · v{template.version}
              </option>
            ))}
          </select>
        </label>
        <label>
          Internal reference
          <input
            value={externalId}
            onChange={(event) => setExternalId(event.target.value)}
            placeholder="deal_123 (optional)"
          />
        </label>
        {hasFields && (
          <>
            <div className="form-divider">
              <span className="bc-eyebrow">// AGREEMENT DETAILS</span>
              <p className="dialog-note">{selectedTemplate?.document ? "This template asks for these. You can leave any empty and fill them in before sending." : "This template asks for these. Any you leave empty become blank lines in the text."}</p>
            </div>
            <FieldInputs text={selectedTemplate!.content} values={fields} onChange={setFields} />
          </>
        )}
        <div className="form-divider">
          <span className="bc-eyebrow">
            // EXPECTED COUNTERPARTY (OPTIONAL)
          </span>
        </div>
        <label>
          Legal entity name
          <input
            value={entityName}
            onChange={(event) => setEntityName(event.target.value)}
            placeholder="Let the counterparty provide this"
          />
          <small>
            The recipient confirms their legal entity during onboarding.
            Material changes to prefilled details require your approval.
          </small>
        </label>
        <label>
          Business address
          <textarea
            value={businessAddress}
            onChange={(event) => setBusinessAddress(event.target.value)}
            placeholder={counterpartyAddressRequired ? "Prefill now or let the recipient provide it" : "Street, city, postal code, country (optional)"}
            rows={3}
          />
          {counterpartyAddressRequired && <small>This template includes the counterparty address. You may prefill it now; otherwise the recipient must provide it during onboarding.</small>}
        </label>
        <div className="form-split">
          <label>
            Registration number
            <input
              value={registration}
              onChange={(event) => setRegistration(event.target.value)}
              placeholder="Optional"
            />
          </label>
          <label>
            Jurisdiction
            <input
              value={jurisdiction}
              onChange={(event) => setJurisdiction(event.target.value)}
              placeholder="Optional"
            />
          </label>
        </div>
        <div className="form-divider">
          <span className="bc-eyebrow">// PARTICIPANTS</span>
        </div>
        {invitees.map((invitee, index) => (
          <div className="participant-editor" key={invitee.id}>
            <div className="form-split">
              <label>
                Name
                <input
                  value={invitee.name}
                  onChange={(event) =>
                    updateInvitee(invitee.id, { name: event.target.value })
                  }
                  placeholder="Optional"
                />
              </label>
              <label>
                Email
                <input
                  required
                  type="email"
                  value={invitee.email}
                  onChange={(event) =>
                    updateInvitee(invitee.id, { email: event.target.value })
                  }
                />
              </label>
            </div>
            <div className="form-split">
              <label>
                Role
                <select
                  value={invitee.role}
                  onChange={(event) =>
                    updateInvitee(invitee.id, {
                      role: event.target.value as Invitee["role"],
                    })
                  }
                >
                  <option value="signatory">Signatory</option>
                  <option value="reviewer">Reviewer</option>
                </select>
              </label>
              {invitees.length > 1 && (
                <button
                  type="button"
                  className="text-button"
                  onClick={() =>
                    setInvitees((items) =>
                      items.filter((item) => item.id !== invitee.id),
                    )
                  }
                >
                  Remove participant {index + 1}
                </button>
              )}
            </div>
          </div>
        ))}
        <button
          type="button"
          className="button button-secondary button-small"
          onClick={() =>
            setInvitees((items) => [
              ...items,
              {
                id: crypto.randomUUID(),
                name: "",
                email: "",
                role: "reviewer",
              },
            ])
          }
        >
          <Plus /> Add participant
        </button>
        <label>
          Signatures required
          <input
            type="number"
            min="0"
            max={invitees.filter((item) => item.role === "signatory").length}
            value={minimumSignatures}
            onChange={(event) =>
              setMinimumSignatures(Number(event.target.value))
            }
          />
          <small>
            Any required number of this counterparty’s signatories may complete
            the entity’s signature requirement.
          </small>
        </label>
        <footer>
          <button
            type="button"
            className="button button-secondary"
            onClick={onClose}
          >
            Cancel
          </button>
          <button
            disabled={busy || templates.length === 0}
            className="button button-accent"
          >
            {busy ? (
              <>
                <BusyMark /> Creating…
              </>
            ) : (
              <>
                Create agreement <ArrowRight />
              </>
            )}
          </button>
        </footer>
      </form>
    </Dialog>
  );
}

const entityRoles: EntityRole[] = [
  "administrator",
  "template_manager",
  "contract_manager",
  "signatory",
  "viewer",
];
const entityRoleLabel = (role: EntityRole) => role.replace("_", " ");

function MemberSettings({
  user,
  onError,
}: {
  user: User;
  onError: (message: string) => void;
}) {
  const [data, setData] = useState<EntityMemberList>();
  const [loading, setLoading] = useState(true);
  const [email, setEmail] = useState("");
  const [inviteRoles, setInviteRoles] = useState<EntityRole[]>([
    "contract_manager",
  ]);
  const [busy, setBusy] = useState<string>();
  const entityName =
    user.entities.find((item) => item.entityId === user.activeEntityId)?.entity
      .legalName ?? "this company";
  async function refreshMembers() {
    try {
      setLoading(true);
      setData(await api.entityMembers());
    } catch (cause) {
      onError(
        cause instanceof Error
          ? cause.message
          : "Could not load members.",
      );
    } finally {
      setLoading(false);
    }
  }
  useEffect(() => {
    void refreshMembers();
  }, [user.activeEntityId]);
  async function invite(event: FormEvent) {
    event.preventDefault();
    try {
      setBusy("invite");
      await api.inviteEntityMember({ email, roles: inviteRoles });
      setEmail("");
      await refreshMembers();
    } catch (cause) {
      onError(
        cause instanceof Error
          ? cause.message
          : "Could not invite this person.",
      );
    } finally {
      setBusy(undefined);
    }
  }
  async function updateMember(id: string, roles: EntityRole[]) {
    try {
      setBusy(id);
      await api.updateEntityMember(id, roles);
      await refreshMembers();
    } catch (cause) {
      onError(
        cause instanceof Error
          ? cause.message
          : "Could not update this member.",
      );
    } finally {
      setBusy(undefined);
    }
  }
  const strongSigning = user.entities.find((item) => item.entityId === user.activeEntityId)?.entity.requireStrongSigning;
  async function resetPasskeys(id: string, name: string) {
    if (!window.confirm(`Remove every signing passkey ${name} has? Do this if they lost their device. They add a new one the next time they sign in.`)) return;
    try {
      setBusy(`passkeys-${id}`);
      await api.resetMemberPasskeys(id, await confirmItsMe());
    } catch (cause) {
      onError(cause instanceof Error ? cause.message : "Could not reset these passkeys.");
    } finally {
      setBusy(undefined);
    }
  }
  async function suspendMember(id: string) {
    if (
      !window.confirm(
        `Suspend this person’s access to ${entityName}? Their account stays active.`,
      )
    )
      return;
    try {
      setBusy(`suspend-${id}`);
      await api.suspendEntityMember(id);
      await refreshMembers();
    } catch (cause) {
      onError(
        cause instanceof Error
          ? cause.message
          : "Could not suspend this member.",
      );
    } finally {
      setBusy(undefined);
    }
  }
  return (
    <div className="page">
      <div className="page-heading">
        <div>
          <span className="bc-eyebrow bc-text-blue">
            // PEOPLE & PERMISSIONS
          </span>
          <h1>{entityName}</h1>
          <p>
            Manage who can create templates, run agreements, and sign for the
            company.
          </p>
        </div>
      </div>
      <section className="member-admin-grid">
        <form
          className="member-invite-card"
          onSubmit={(event) => void invite(event)}
        >
          <UserPlus />
          <span className="bc-eyebrow bc-text-orange">// INVITE MEMBER</span>
          <h2>Add someone to the company</h2>
          <label>
            Email address
            <input
              required
              type="email"
              value={email}
              onChange={(event) => setEmail(event.target.value)}
              placeholder="colleague@example.com"
            />
          </label>
          <RolePicker roles={inviteRoles} onChange={setInviteRoles} />
          <button
            disabled={busy === "invite" || inviteRoles.length === 0}
            className="button button-accent"
          >
            {busy === "invite" ? (
              <>
                <BusyMark /> Sending…
              </>
            ) : (
              <>
                Send invitation <ArrowRight />
              </>
            )}
          </button>
        </form>
        <div className="member-list-card">
          <div className="section-title">
            <div>
              <span className="bc-eyebrow">// ACTIVE MEMBERS</span>
              <h2>Who has access</h2>
            </div>
            <b className="attention-count">
              {String(
                data?.members.filter(
                  (item) => item.membership.status === "active",
                ).length ?? 0,
              ).padStart(2, "0")}
            </b>
          </div>
          {loading && !data ? (
            <div className="member-loading">
              <BusyMark /> Loading members…
            </div>
          ) : (
            data?.members.map((item) => (
              <MemberRow
                key={item.membership.id}
                item={item}
                currentAccountId={user.id}
                busy={busy}
                onSave={updateMember}
                onSuspend={suspendMember}
                onResetPasskeys={strongSigning ? resetPasskeys : undefined}
              />
            ))
          )}
        </div>
      </section>
      {data?.invitations.some((item) => item.status === "pending") && (
        <section className="section-block pending-member-invites">
          <div className="section-title">
            <div>
              <span className="bc-eyebrow bc-text-orange">// PENDING</span>
              <h2>Membership invitations</h2>
            </div>
          </div>
          {data.invitations
            .filter((item) => item.status === "pending")
            .map((invitation) => (
              <div key={invitation.id}>
                <span>
                  <strong>{invitation.email}</strong>
                  <small>
                    {invitation.roles.map(entityRoleLabel).join(", ")} · expires{" "}
                    {new Date(invitation.expiresAt).toLocaleDateString()}
                  </small>
                  {emailNote(invitation.emailStatus)}
                </span>
                <b>invited</b>
              </div>
            ))}
        </section>
      )}
    </div>
  );
}

function MemberRow({
  item,
  currentAccountId,
  busy,
  onSave,
  onSuspend,
  onResetPasskeys,
}: {
  item: EntityMemberList["members"][number];
  currentAccountId: string;
  busy: string | undefined;
  onSave: (id: string, roles: EntityRole[]) => void;
  onSuspend: (id: string) => void;
  onResetPasskeys: ((id: string, name: string) => void) | undefined;
}) {
  const [roles, setRoles] = useState<EntityRole[]>(item.membership.roles);
  const changed =
    [...roles].sort().join() !== [...item.membership.roles].sort().join();
  return (
    <article className={`member-row ${item.membership.status}`}>
      <div className="member-identity">
        <CircleUserRound />
        <span>
          <strong>
            {item.account.displayName}
            {item.account.id === currentAccountId ? " · You" : ""}
          </strong>
          <small>
            {item.account.email} · {item.membership.status}
          </small>
        </span>
      </div>
      <RolePicker roles={roles} onChange={setRoles} compact />
      <div className="member-row-actions">
        {changed && (
          <button
            disabled={busy === item.membership.id || roles.length === 0}
            className="button button-accent button-small"
            onClick={() => onSave(item.membership.id, roles)}
          >
            {busy === item.membership.id ? <BusyMark /> : "Save roles"}
          </button>
        )}
        {onResetPasskeys && item.account.id !== currentAccountId && (
          <button
            disabled={Boolean(busy)}
            className="button button-secondary button-small"
            onClick={() => onResetPasskeys(item.membership.id, item.account.displayName)}
          >
            {busy === `passkeys-${item.membership.id}` ? <><BusyMark /> Resetting…</> : "Reset passkeys"}
          </button>
        )}
        <button
          disabled={Boolean(busy) || item.membership.status === "suspended"}
          className="button button-secondary button-small"
          onClick={() => onSuspend(item.membership.id)}
        >
          {busy === `suspend-${item.membership.id}` ? (
            <>
              <BusyMark /> Suspending…
            </>
          ) : (
            "Suspend access"
          )}
        </button>
      </div>
    </article>
  );
}

function RolePicker({
  roles,
  onChange,
  compact = false,
}: {
  roles: EntityRole[];
  onChange: (roles: EntityRole[]) => void;
  compact?: boolean;
}) {
  return (
    <fieldset className={`role-picker ${compact ? "compact" : ""}`}>
      <legend>Roles</legend>
      {entityRoles.map((role) => (
        <label key={role}>
          <input
            type="checkbox"
            checked={roles.includes(role)}
            onChange={(event) =>
              onChange(
                event.target.checked
                  ? [...roles, role]
                  : roles.filter((item) => item !== role),
              )
            }
          />
          <span>{entityRoleLabel(role)}</span>
        </label>
      ))}
    </fieldset>
  );
}

function CreateEntityModal({
  onClose,
  onCreated,
  onError,
}: {
  onClose: () => void;
  onCreated: (entityId: string) => void;
  onError: (message: string) => void;
}) {
  const [legalName, setLegalName] = useState("");
  const [slug, setSlug] = useState("");
  const [businessAddress, setBusinessAddress] = useState("");
  const [registrationNumber, setRegistrationNumber] = useState("");
  const [jurisdiction, setJurisdiction] = useState("");
  const [busy, setBusy] = useState(false);
  const suggestedSlug = (value: string) =>
    value
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "");
  async function submit(event: FormEvent) {
    event.preventDefault();
    try {
      setBusy(true);
      const entity = await api.createEntity({
        legalName,
        slug,
        ...(businessAddress ? { businessAddress } : {}),
        ...(registrationNumber ? { registrationNumber } : {}),
        ...(jurisdiction ? { jurisdiction } : {}),
      });
      onCreated(entity.id);
    } catch (cause) {
      onError(
        cause instanceof Error
          ? cause.message
          : "Could not create the company.",
      );
    } finally {
      setBusy(false);
    }
  }
  return (
    <Dialog labelledBy="create-entity-heading" onClose={onClose} busy={busy}>
      <header>
        <div>
          <span className="bc-eyebrow bc-text-orange">// COMPANY</span>
          <h2 id="create-entity-heading">Add another company</h2>
        </div>
        <IconButton disabled={busy} label="Close company form" onClick={onClose}>
          <X />
        </IconButton>
      </header>
      <form onSubmit={(event) => void submit(event)}>
        <label>
          Legal name
          <input
            required
            value={legalName}
            onChange={(event) => {
              const previousSuggestion = suggestedSlug(legalName);
              setLegalName(event.target.value);
              if (!slug || slug === previousSuggestion)
                setSlug(suggestedSlug(event.target.value));
            }}
            placeholder="Example ApS"
          />
        </label>
        <label>
          Workspace identifier
          <input
            required
            pattern="[a-z0-9]+(?:-[a-z0-9]+)*"
            value={slug}
            onChange={(event) => setSlug(event.target.value.toLowerCase())}
            placeholder="example-aps"
          />
          <small>
            Used in URLs and API context. It cannot be changed in this version.
          </small>
        </label>
        <label>
          Business address
          <textarea
            value={businessAddress}
            onChange={(event) => setBusinessAddress(event.target.value)}
            rows={3}
          />
        </label>
        <div className="form-split">
          <label>
            Registration number
            <input
              value={registrationNumber}
              onChange={(event) => setRegistrationNumber(event.target.value)}
            />
          </label>
          <label>
            Jurisdiction
            <input
              value={jurisdiction}
              onChange={(event) => setJurisdiction(event.target.value)}
              placeholder="e.g. DK"
            />
          </label>
        </div>
        <footer>
          <button
            type="button"
            className="button button-secondary"
            onClick={onClose}
          >
            Cancel
          </button>
          <button disabled={busy} className="button button-accent">
            {busy ? (
              <>
                <BusyMark /> Adding…
              </>
            ) : (
              <>
                Add company <ArrowRight />
              </>
            )}
          </button>
        </footer>
      </form>
    </Dialog>
  );
}

function OnboardingIntegrationSetup({ entity, onError, onComplete, error }: { entity: CustomerEntity; onError: (message: string) => void; onComplete: () => void; error?: string }) {
  const [revision, setRevision] = useState(0); const changed = () => setRevision((value) => value + 1);
  return <div className="entity-onboarding-form onboarding-integrations">
    <IntegrationSetupGuide entity={entity} refreshKey={revision} compact />
    <PluginManager entity={entity} canManage onError={onError} onboarding onChanged={changed} />
    <IntegrationClientManager entity={entity} onError={onError} onChanged={changed} />
    {error && <div className="inline-error">{error}</div>}
    <footer className="onboarding-integration-footer"><button className="button button-secondary" onClick={onComplete}>Skip integrations for now</button><button className="button button-accent" onClick={onComplete}>Finish company setup <ArrowRight /></button></footer>
  </div>;
}

type IntegrationSetupPath = 'standalone' | 'workforce' | 'embedded' | 'export';

const scrollToSection = (id: string) => document.getElementById(id)?.scrollIntoView({ behavior: 'smooth', block: 'start' });

function IntegrationSetupGuide({ entity, refreshKey, compact = false, onNavigate }: { entity: CustomerEntity; refreshKey: number; compact?: boolean; onNavigate?: (id: string) => void }) {
  const [path, setPath] = useState<IntegrationSetupPath>('standalone'); const [installations, setInstallations] = useState<PluginInstallation[]>([]); const [clients, setClients] = useState<Integration[]>([]); const [loading, setLoading] = useState(true); const [loadError, setLoadError] = useState<string>(); const [copied, setCopied] = useState(false);
  useEffect(() => { setLoading(true); setLoadError(undefined); Promise.all([api.pluginInstallations(), api.integrations()]).then(([nextInstallations, nextClients]) => { setInstallations(nextInstallations); setClients(nextClients); }).catch((cause) => setLoadError(cause instanceof Error ? cause.message : 'Readiness could not be loaded.')).finally(() => setLoading(false)); }, [entity.id, refreshKey]);
  const configured = (key: PluginManifest['key']) => installations.some((item) => item.pluginKey === key && ['configured', 'enabled'].includes(item.status)); const tested = (key: PluginManifest['key']) => installations.some((item) => item.pluginKey === key && item.status === 'enabled' && item.lastCheckedAt !== null && item.lastError === null); const sharedClient = clients.find((item) => item.mappingStrategy === 'shared_oidc');
  const participantCallback = api.participantOidcCallbackUrl(); const workforceCallback = new URL('/auth/entity-callback', api.entitySsoUrl(entity.slug)).toString();
  const backendExample = `# Exchange the entity-owned credentials on your backend only\ncurl -u '${sharedClient?.clientId ?? '<client-id>'}:$BYTECRUNCH_CLIENT_SECRET' \\\n  -H 'Content-Type: application/x-www-form-urlencoded' \\\n  --data 'grant_type=client_credentials&scope=conditions%3Aread%20signing_sessions%3Awrite' \\\n  '${new URL('/oauth/token', participantCallback).toString()}'\n\n# Ask for contract facts using sub from your verified OIDC session\ncurl -H 'Authorization: Bearer <access-token>' \\\n  -H 'Content-Type: application/json' \\\n  --data '{"integrationKey":"${sharedClient?.key ?? '<integration-key>'}","subject":"<oidc-sub>","operator":"all","conditions":[{"kind":"agreement_executed","templateKey":"mutual-nda","minimumVersion":1}]}' \\\n  '${new URL('/integration/v1/conditions/evaluate', participantCallback).toString()}'`;
  const copyExample = async () => { await navigator.clipboard.writeText(backendExample); setCopied(true); window.setTimeout(() => setCopied(false), 1800); };
  const scrollTo = onNavigate ?? scrollToSection;
  const pathReady = path === 'standalone' || path === 'workforce' && tested('enterprise-oidc') || path === 'embedded' && tested('participant-oidc') && Boolean(sharedClient) || path === 'export' && tested('google-drive');
  return <section className={`integration-setup-guide ${compact ? 'compact' : ''}`}>
    <div className="setup-guide-heading"><div><span className="bc-eyebrow bc-text-orange">// GUIDED SETUP</span><h2>What do you want to connect?</h2><p>Choose a path and we’ll show only the identity boundary, callback, and credentials that use case needs.</p></div><span className={`setup-readiness ${pathReady ? 'ready' : ''}`}>{loading ? 'checking…' : pathReady ? 'ready' : 'setup needed'}</span></div>
    <div className="setup-paths" role="radiogroup" aria-label="Integration use case">
      {([
        ['standalone', 'Standalone contracts', 'Invite, review, and sign without another system.'],
        ['workforce', 'Employee SSO', 'Let company staff manage contracts through their own identity provider.'],
        ['embedded', 'Product + signing', 'Check conditions and send authenticated product users into a signing flow.'],
        ['export', 'Executed PDF export', 'Copy completed agreements into a document system.'],
      ] as const).map(([value, label, description]) => <button type="button" role="radio" aria-checked={path === value} className={path === value ? 'active' : ''} key={value} onClick={() => setPath(value)}><strong>{label}</strong><small>{description}</small></button>)}
    </div>
    {loadError && <div className="inline-error">{loadError}</div>}
    {path === 'standalone' && <div className="setup-explanation"><Check /><div><h3>No integration required</h3><p>Your entity is ready to create templates, invite counterparties, collect signatures, and let recipients return through email codes or passkeys. You can add connections later.</p></div></div>}
    {path === 'workforce' && <div className="setup-journey"><SetupStep number="01" complete={configured('enterprise-oidc')} title="Create a dedicated workforce OIDC client"><p>Use Authorization Code flow with <code>openid profile email</code>. Register this exact callback:</p><code>{workforceCallback}</code></SetupStep><SetupStep number="02" complete={tested('enterprise-oidc')} title="Configure and test Enterprise SSO"><p>Enter the exact token issuer, browser authorization endpoint, client ID and secret, and the verified email domains allowed to join this entity.</p><button className="button button-secondary button-small" onClick={() => scrollTo('identity-connections')}>{configured('enterprise-oidc') ? 'Review connection' : 'Configure connection'}</button></SetupStep><SetupStep number="03" complete={tested('enterprise-oidc')} title="Test the company login"><p>After the connection test succeeds, sign out and use this entity’s company-login URL.</p><code>{api.entitySsoUrl(entity.slug)}</code></SetupStep></div>}
    {path === 'embedded' && <div className="setup-journey"><SetupStep number="01" complete={configured('participant-oidc')} title="Create a dedicated participant OIDC client"><p>This is separate from workforce SSO and from your website’s browser client. Register:</p><code>{participantCallback}</code></SetupStep><SetupStep number="02" complete={tested('participant-oidc')} title="Configure and test Customer identity (OIDC)"><p>Contracts will verify the provider’s signed ID token and require the exact subject requested by your backend.</p><button className="button button-secondary button-small" onClick={() => scrollTo('identity-connections')}>{configured('participant-oidc') ? 'Review identity provider' : 'Configure identity provider'}</button></SetupStep><SetupStep number="03" complete={Boolean(sharedClient)} title="Create the backend API client"><p>Choose Customer OIDC mode, allowlist the exact return URL, and store the one-time secret in your backend secret manager.</p><button className="button button-secondary button-small" onClick={() => scrollTo('api-clients')}>{sharedClient ? 'Review API client' : 'Create API client'}</button></SetupStep><SetupStep number="04" complete={Boolean(sharedClient) && tested('participant-oidc')} title="Connect and test your backend"><p>Use the verified <code>sub</code> from your product session. Never send the machine secret to the browser.</p><div className="setup-code"><button className="text-button" onClick={() => void copyExample()}>{copied ? <><Check /> Copied</> : <><Copy /> Copy example</>}</button><pre>{backendExample}</pre></div><p className="setup-test-note">Acceptance test: unknown subject → unmet; start handoff → authenticate the same subject → sign → condition becomes met. A different signed-in subject must be rejected.</p></SetupStep></div>}
    {path === 'export' && <div className="setup-journey"><SetupStep number="01" complete={configured('google-drive')} title="Prepare the destination"><p>Create a restricted destination folder and a service identity with access only to that folder.</p></SetupStep><SetupStep number="02" complete={tested('google-drive')} title="Configure and test the export"><p>Credentials are encrypted and never returned by the API. A failed export never reverses contract execution.</p><button className="button button-secondary button-small" onClick={() => scrollTo('identity-connections')}>{configured('google-drive') ? 'Review export' : 'Configure export'}</button></SetupStep></div>}
  </section>;
}

function SetupStep({ number, complete, title, children }: { number: string; complete: boolean; title: string; children: ReactNode }) {
  return <article className={complete ? 'complete' : ''}><div className="setup-step-number">{complete ? <Check /> : number}</div><div><h3>{title}</h3>{children}</div></article>;
}

const settingsTabs = [['company', 'Company'], ['brand', 'Brand'], ['contracts', 'Contract rules'], ['positions', 'Positions'], ['reminders', 'Reminders'], ['signing', 'Signing'], ['integrations', 'Integrations'], ['developers', 'Developers'], ['deletions', 'Deleted contracts']] as const;
type SettingsTab = typeof settingsTabs[number][0];

function CompanySettings({ entity, canManage, onAddCompany, onSaved, onError }: { entity: CustomerEntity; canManage: boolean; onAddCompany: () => void; onSaved: (entity: CustomerEntity) => void; onError: (message: string | undefined) => void }) {
  const [branding, setBranding] = useState<EntityBranding>(entity.branding);
  const [busy, setBusy] = useState(false);
  const [integrationRevision, setIntegrationRevision] = useState(0);
  const [tab, setTab] = useState<SettingsTab>(() => new URLSearchParams(window.location.search).get('settings') === 'signing' ? 'signing' : 'company');
  const [target, setTarget] = useState<string>();
  const tabs = settingsTabs.filter(([key]) => canManage || key === 'company' || key === 'brand' || key === 'contracts' || key === 'positions' || key === 'reminders' || key === 'signing');
  // The link that opened this tab has done its job; a reload should not keep coming back here.
  useEffect(() => { if (new URLSearchParams(window.location.search).has('settings')) window.history.replaceState({}, '', window.location.pathname); }, []);
  const navigate = (id: string) => { setTab(id === 'api-clients' ? 'developers' : 'integrations'); setTarget(id); };
  // Runs after the new tab is shown: a hidden section cannot be scrolled to.
  useEffect(() => { if (target) { scrollToSection(target); setTarget(undefined); } }, [target]);
  const moveTab = (event: ReactKeyboardEvent<HTMLButtonElement>, index: number) => {
    const next = { ArrowRight: index + 1, ArrowLeft: index - 1 + tabs.length, Home: 0, End: tabs.length - 1 }[event.key];
    if (next === undefined) return;
    event.preventDefault();
    const key = tabs[next % tabs.length]![0]; setTab(key); document.getElementById(`settings-tab-${key}`)?.focus();
  };
  const panel = (key: SettingsTab) => ({ id: `settings-panel-${key}`, role: 'tabpanel', 'aria-labelledby': `settings-tab-${key}`, hidden: tab !== key });
  const readImage = (file: File, field: "logoDataUrl" | "markDataUrl") => {
    readBrandImage(file).then((image) => setBranding((value) => ({ ...value, [field]: image })), (cause: unknown) => onError(cause instanceof Error ? cause.message : 'This image could not be read.'));
  };
  const save = async (event: FormEvent) => {
    event.preventDefault(); setBusy(true);
    try { onSaved(await api.updateEntityBranding(branding)); }
    catch (cause) { onError(cause instanceof Error ? cause.message : 'Could not save the branding.'); }
    finally { setBusy(false); }
  };
  return (
    <div className="page">
      <div className="page-heading">
        <div>
          <span className="bc-eyebrow bc-text-blue">// SETTINGS</span>
          <h1>Company settings</h1>
          <p>These settings apply to {entity.legalName}.</p>
        </div>
      </div>
      <div className="settings-tabs" role="tablist" aria-label="Company settings">{tabs.map(([key, label], index) => <button key={key} type="button" role="tab" id={`settings-tab-${key}`} aria-controls={`settings-panel-${key}`} aria-selected={tab === key} tabIndex={tab === key ? 0 : -1} onKeyDown={(event) => moveTab(event, index)} onClick={() => setTab(key)}>{label}</button>)}</div>
      <div {...panel('company')}><CompanyDetails entity={entity} canManage={canManage} onSaved={onSaved} onError={onError} />
        {canManage && <section className="settings-form">
          <h2>Another company</h2>
          <p>Only needed if you also sign contracts for a separate legal entity. It gets its own agreements, templates, people and branding, and a menu to switch between companies appears.</p>
          <footer><button type="button" className="button button-secondary" onClick={onAddCompany}><Plus /> Add another company</button></footer>
        </section>}
      </div>
      <div {...panel('brand')}>
      <form className="branding-settings" onSubmit={(event) => void save(event)}>
        <div className="branding-preview" style={{ '--preview-primary': branding.primaryColor, '--preview-secondary': branding.secondaryColor } as CSSProperties}>
          <div className="branding-preview-logo">{branding.logoDataUrl ? <img src={branding.logoDataUrl} alt="Square symbol preview" /> : <ProductLogo compact />}</div>
          {branding.markDataUrl ? <img className="branding-preview-lockup" src={branding.markDataUrl} alt={`${branding.displayName ?? entity.legalName} horizontal logo preview`} /> : <strong>{branding.displayName ?? entity.legalName}</strong>}
          <span>CONTRACTS</span>
        </div>
        <div className="branding-fields">
          <span className="bc-eyebrow bc-text-orange">// BRANDING</span>
          <h2>Make the workspace recognisably yours.</h2>
          <p>Your brand appears in the workspace and on the pages the other party sees.</p>
          <label>Display name<input disabled={!canManage} value={branding.displayName ?? ''} onChange={(event) => setBranding((value) => ({ ...value, displayName: event.target.value || null }))} /></label>
          <div className="form-split">
            <label>Primary colour<input disabled={!canManage} type="color" value={branding.primaryColor} onChange={(event) => setBranding((value) => ({ ...value, primaryColor: event.target.value }))} /></label>
            <label>Secondary colour<input disabled={!canManage} type="color" value={branding.secondaryColor} onChange={(event) => setBranding((value) => ({ ...value, secondaryColor: event.target.value }))} /></label>
          </div>
          <div className="form-split">
            <div className="installation-image"><label>Square symbol<input disabled={!canManage} type="file" accept="image/png,image/jpeg,image/webp,image/svg+xml" onChange={(event) => { const file = event.target.files?.[0]; if (file) readImage(file, 'logoDataUrl'); event.target.value = ''; }} /><small>The symbol alone, without the company name. Used as the browser tab icon and in small spaces. SVG or raster, up to 300 KB.</small></label>{branding.logoDataUrl && canManage && <div><img src={branding.logoDataUrl} alt="Square symbol preview" /><button type="button" className="button button-secondary button-small" onClick={() => setBranding((value) => ({ ...value, logoDataUrl: null }))}>Remove symbol</button></div>}</div>
            <div className="installation-image"><label>Horizontal logo<input disabled={!canManage} type="file" accept="image/png,image/jpeg,image/webp,image/svg+xml" onChange={(event) => { const file = event.target.files?.[0]; if (file) readImage(file, 'markDataUrl'); event.target.value = ''; }} /><small>The full logo with the company name. Used in the workspace, in emails and on signed PDFs. SVG or raster, up to 300 KB.</small></label>{branding.markDataUrl && canManage && <div><img src={branding.markDataUrl} alt="Horizontal logo preview" /><button type="button" className="button button-secondary button-small" onClick={() => setBranding((value) => ({ ...value, markDataUrl: null }))}>Remove logo</button></div>}</div>
          </div>
          {canManage && <button className="button button-accent" disabled={busy}>{busy ? <><BusyMark /> Saving…</> : <><Save /> Save branding</>}</button>}
        </div>
      </form>
      </div>
      <div {...panel('contracts')}><ContractRulesSettings entity={entity} canManage={canManage} onSaved={onSaved} onError={onError} /></div>
      <div {...panel('positions')}><PositionSettings canManage={canManage} onError={onError} /></div>
      <div {...panel('reminders')}><ReminderSettings entity={entity} canManage={canManage} onSaved={onSaved} onError={onError} /><SignerReminderSettings entity={entity} canManage={canManage} onSaved={onSaved} onError={onError} /></div>
      <div {...panel('signing')}><SigningSettings entity={entity} canManage={canManage} onSaved={onSaved} onError={onError} /></div>
      {canManage && <div {...panel('deletions')}><DeletionLog onError={onError} /></div>}
      {canManage && <div {...panel('integrations')}>
      <IntegrationSetupGuide entity={entity} refreshKey={integrationRevision} onNavigate={navigate} />
      <PluginManager entity={entity} canManage onError={onError} onChanged={() => setIntegrationRevision((value) => value + 1)} />
      </div>}
      {canManage && <div {...panel('developers')}>
      <IntegrationClientManager entity={entity} onError={onError} onChanged={() => setIntegrationRevision((value) => value + 1)} />
      <WebhookManager onError={onError} />
      <div className="integration-grid">
        <article>
          <ShieldCheck />
          <span className="bc-eyebrow">// SECURE HANDOFF</span>
          <h3>Host-mediated sessions</h3>
          <p>
            Your backend authenticates the visitor, creates a short-lived
            handoff, and redirects them to Contracts. No external ID is entered
            in the browser.
          </p>
          <code>POST /integration/v1/signing-sessions</code>
        </article>
      </div>
      <div className="api-call">
        <div>
          <span className="method">POST</span>
          <code>/integration/v1/conditions/evaluate</code>
        </div>
        <pre>{`{
  "integrationKey": "customer-portal",
  "subject": "user_01JXYZ",
  "operator": "all",
  "conditions": [{
    "kind": "agreement_executed",
    "templateKey": "mutual-nda",
    "minimumVersion": 1
  }]
}`}</pre>
      </div>
      </div>}
    </div>
  );
}

function IntegrationClientManager({ entity, onError, onChanged }: { entity: CustomerEntity; onError: (message: string) => void; onChanged?: () => void }) {
  const [clients, setClients] = useState<Integration[]>([]); const [creating, setCreating] = useState(false); const [busy, setBusy] = useState<string>(); const [revealed, setRevealed] = useState<{ clientId: string; clientSecret: string; name: string }>();
  const [name, setName] = useState(''); const [key, setKey] = useState(''); const [redirectUri, setRedirectUri] = useState(''); const [strategy, setStrategy] = useState<'shared_oidc' | 'host_asserted'>('shared_oidc');
  const load = () => api.integrations().then(setClients).catch((cause) => onError(cause instanceof Error ? cause.message : 'Could not load API clients.'));
  useEffect(() => { void load(); }, [entity.id]);
  const create = async (event: FormEvent) => { event.preventDefault(); setBusy('create'); try { const result = await api.createIntegration({ name, key, mappingStrategy: strategy, allowedRedirectUris: [redirectUri], ...(strategy === 'shared_oidc' ? { identityProviderKey: 'participant-oidc' as const } : {}) }); setClients((items) => [...items, result.integration]); setRevealed({ clientId: result.integration.clientId!, clientSecret: result.clientSecret, name: result.integration.name }); setCreating(false); setName(''); setKey(''); setRedirectUri(''); onChanged?.(); } catch (cause) { onError(cause instanceof Error ? cause.message : 'Could not create API client.'); } finally { setBusy(undefined); } };
  const rotate = async (client: Integration) => { if (!window.confirm(`Rotate the client secret for ${client.name}? The current secret will stop working immediately.`)) return; setBusy(`rotate-${client.key}`); try { const result = await api.rotateIntegrationSecret(client.key); setClients((items) => items.map((item) => item.id === result.integration.id ? result.integration : item)); setRevealed({ clientId: result.integration.clientId!, clientSecret: result.clientSecret, name: result.integration.name }); onChanged?.(); } catch (cause) { onError(cause instanceof Error ? cause.message : 'Could not rotate the client secret.'); } finally { setBusy(undefined); } };
  return <section id="api-clients" className="plugin-manager integration-client-manager">
    <div className="plugin-manager-heading"><div><span className="bc-eyebrow bc-text-orange">// API CLIENTS</span><h2>Connect an entity-owned product.</h2><p>These credentials belong in the integrating backend only. A client can check contract conditions and create short-lived signing handoffs for stable user subjects.</p></div><button className="button button-accent" onClick={() => setCreating(true)}><Plus /> Add API client</button></div>
    <div className="plugin-catalog">{clients.length === 0 ? <article className="plugin-card"><div className="plugin-icon"><KeyRound /></div><h3>No API clients yet</h3><p>Create one when you are ready to connect a product backend. Ordinary standalone agreements do not need one.</p></article> : clients.map((client) => <article className="plugin-card" key={client.id}><div className="plugin-icon"><KeyRound /></div><span className="plugin-status enabled">active</span><h3>{client.name}</h3><p>{client.mappingStrategy === 'shared_oidc' ? 'Participants prove their identity directly with the configured customer OIDC provider.' : 'The trusted backend asserts participant identity. Use only when the integration owns the complete authentication boundary.'}</p><code>{client.clientId}</code><small>{client.scopes.join(' · ')}</small><div className="plugin-actions"><button className="button button-secondary button-small" disabled={Boolean(busy)} onClick={() => void rotate(client)}>{busy === `rotate-${client.key}` ? <><BusyMark /> Rotating…</> : 'Rotate secret'}</button></div></article>)}</div>
    {creating && <Dialog labelledBy="integration-client-heading" onClose={() => setCreating(false)} busy={Boolean(busy)}><header><div><span className="bc-eyebrow bc-text-orange">// MACHINE ACCESS</span><h2 id="integration-client-heading">Add API client</h2></div><IconButton label="Close API client form" onClick={() => setCreating(false)}><X /></IconButton></header><form onSubmit={(event) => void create(event)}><label>Name<input required value={name} onChange={(event) => { setName(event.target.value); if (!key) setKey(event.target.value.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')); }} /><small>A recognisable name, such as FiftySixty website.</small></label><label>Key<input required pattern="[a-z0-9]+(?:-[a-z0-9]+)*" value={key} onChange={(event) => setKey(event.target.value)} /><small>A stable identifier used in API requests.</small></label><label>Participant identity<select value={strategy} onChange={(event) => setStrategy(event.target.value as typeof strategy)}><option value="shared_oidc">Customer OIDC — recommended</option><option value="host_asserted">Trusted backend assertion</option></select><small>Customer OIDC keeps Cognito or another provider as the source of truth and verifies the user before signing.</small></label><label>Allowed return URL<input required type="url" placeholder={`${window.location.origin}/contracts/complete`} value={redirectUri} onChange={(event) => setRedirectUri(event.target.value)} /><small>The exact URL to which a completed signing journey may return.</small></label>{strategy === 'shared_oidc' && <div className="inline-note"><strong>Prerequisite</strong><span>Enable Customer identity (OIDC) for this entity and register this callback with the provider:</span><code>{api.participantOidcCallbackUrl()}</code></div>}<footer><button type="button" className="button button-secondary" onClick={() => setCreating(false)}>Cancel</button><button className="button button-accent" disabled={Boolean(busy)}>{busy ? <><BusyMark /> Creating…</> : <><KeyRound /> Create client</>}</button></footer></form></Dialog>}
    {revealed && <Dialog labelledBy="integration-secret-heading" onClose={() => setRevealed(undefined)}><header><div><span className="bc-eyebrow bc-text-orange">// SAVE THIS NOW</span><h2 id="integration-secret-heading">{revealed.name} credentials</h2></div><IconButton label="Close credentials" onClick={() => setRevealed(undefined)}><X /></IconButton></header><div className="modal-body"><div className="inline-note"><strong>The client secret is shown once.</strong><span>Store it in the integrating backend’s secret manager. Never put it in browser code, logs, or source control.</span></div><label>Client ID<input readOnly value={revealed.clientId} onFocus={(event) => event.currentTarget.select()} /></label><label>Client secret<textarea readOnly rows={3} value={revealed.clientSecret} onFocus={(event) => event.currentTarget.select()} /></label><footer><button className="button button-accent" onClick={() => setRevealed(undefined)}><Check /> I have stored it</button></footer></div></Dialog>}
  </section>;
}

function PluginManager({ entity, canManage, onError, onboarding = false, onContinue, onChanged }: { entity: CustomerEntity; canManage: boolean; onError: (message: string) => void; onboarding?: boolean; onContinue?: () => void; onChanged?: () => void }) {
  const [catalog, setCatalog] = useState<PluginManifest[]>([]); const [installations, setInstallations] = useState<PluginInstallation[]>([]); const [editing, setEditing] = useState<PluginManifest>(); const [values, setValues] = useState<Record<string, string>>({}); const [busy, setBusy] = useState<string>();
  const load = () => Promise.all([api.pluginCatalog(), api.pluginInstallations()]).then(([nextCatalog, nextInstallations]) => { setCatalog(nextCatalog); setInstallations(nextInstallations); }).catch((cause) => onError(cause instanceof Error ? cause.message : 'Could not load integrations.'));
  useEffect(() => { void load(); }, [entity.id]);
  const installationFor = (key: PluginManifest['key']) => installations.find((item) => item.pluginKey === key);
  const open = (manifest: PluginManifest) => { const installation = installationFor(manifest.key); const initial: Record<string, string> = {}; for (const field of manifest.fields) { const stored = installation?.configuration[field.key]; initial[field.key] = Array.isArray(stored) ? stored.join(', ') : typeof stored === 'string' ? stored : ''; } setValues(initial); setEditing(manifest); };
  const savePlugin = async (event: FormEvent) => { event.preventDefault(); if (!editing) return; setBusy(`save-${editing.key}`); try { const configuration: Record<string, unknown> = {}; for (const field of editing.fields) { if (field.secret && !values[field.key]) continue; configuration[field.key] = field.kind === 'string_list' ? values[field.key]?.split(',').map((item) => item.trim()).filter(Boolean) : values[field.key] ?? ''; } const saved = await api.configurePlugin(editing.key, configuration); setInstallations((items) => [...items.filter((item) => item.pluginKey !== saved.pluginKey), saved]); setEditing(undefined); onChanged?.(); } catch (cause) { onError(cause instanceof Error ? cause.message : 'Could not configure integration.'); } finally { setBusy(undefined); } };
  const test = async (key: PluginManifest['key']) => { setBusy(`test-${key}`); try { const result = await api.testPlugin(key); setInstallations((items) => [...items.filter((item) => item.pluginKey !== key), result]); onChanged?.(); } catch (cause) { onError(cause instanceof Error ? cause.message : 'Could not test integration.'); } finally { setBusy(undefined); } };
  const remove = async (key: PluginManifest['key']) => { if (!window.confirm('Disconnect this integration and remove its stored credentials?')) return; setBusy(`remove-${key}`); try { await api.removePlugin(key); setInstallations((items) => items.filter((item) => item.pluginKey !== key)); onChanged?.(); } catch (cause) { onError(cause instanceof Error ? cause.message : 'Could not disconnect integration.'); } finally { setBusy(undefined); } };
  return <section id="identity-connections" className={`plugin-manager ${onboarding ? 'onboarding' : ''}`}>
    <div className="plugin-manager-heading"><div><span className="bc-eyebrow bc-text-blue">// AVAILABLE INTEGRATIONS</span><h2>{onboarding ? 'Connect the tools your company uses.' : 'Connect your tools.'}</h2><p>The operators of this installation make trusted plugins available. Entity administrators control their configuration and credentials.</p></div>{onContinue && <button className="button button-accent" onClick={onContinue}>Finish setup <ArrowRight /></button>}</div>
    <div className="plugin-catalog">{catalog.map((manifest) => { const installation = installationFor(manifest.key); return <article key={manifest.key} className="plugin-card"><div className="plugin-icon">{manifest.key === 'google-drive' ? <Cloud /> : <ShieldCheck />}</div><span className={`plugin-status ${installation?.status ?? 'available'}`}>{installation?.status ?? 'available'}</span><h3>{manifest.name}</h3><p>{manifest.description}</p>{manifest.key === 'enterprise-oidc' && installation && <code>{api.entitySsoUrl(entity.slug)}</code>}<div className="plugin-actions"><button disabled={!canManage || Boolean(busy)} className="button button-secondary button-small" onClick={() => open(manifest)}>{installation ? 'Configure' : 'Set up'}</button>{installation && <button disabled={Boolean(busy)} className="button button-secondary button-small" onClick={() => void test(manifest.key)}>{busy === `test-${manifest.key}` ? <><BusyMark /> Testing…</> : 'Test connection'}</button>}{installation && <button disabled={Boolean(busy)} className="icon-button" aria-label={`Disconnect ${manifest.name}`} onClick={() => void remove(manifest.key)}>{busy === `remove-${manifest.key}` ? <BusyMark /> : <Trash2 />}</button>}</div>{installation?.lastError && <small className="plugin-error">{installation.lastError}</small>}</article>; })}</div>
    {editing && <Dialog labelledBy="plugin-config-heading" onClose={() => setEditing(undefined)} busy={Boolean(busy)}><header><div><span className="bc-eyebrow bc-text-orange">// {editing.capability.replaceAll('_', ' ')}</span><h2 id="plugin-config-heading">Configure {editing.name}</h2></div><IconButton label="Close integration form" onClick={() => setEditing(undefined)}><X /></IconButton></header><form onSubmit={(event) => void savePlugin(event)}>{editing.key === 'enterprise-oidc' && <div className="inline-note"><strong>Callback URL</strong><code>{new URL('/auth/entity-callback', api.entitySsoUrl(entity.slug)).toString()}</code></div>}{editing.key === 'participant-oidc' && <div className="inline-note"><strong>Callback URL</strong><code>{api.participantOidcCallbackUrl()}</code><span>Register this as an authorization-code callback in the participant identity provider.</span></div>}{editing.fields.map((field) => <label key={field.key}>{field.label}{field.kind === 'textarea' ? <textarea required={field.required && !(field.secret && installationFor(editing.key)?.configuredSecretFields.includes(field.key))} rows={7} value={values[field.key] ?? ''} placeholder={field.secret && installationFor(editing.key) ? 'Configured — leave blank to keep it' : ''} onChange={(event) => setValues((current) => ({ ...current, [field.key]: event.target.value }))} /> : <input required={field.required && !(field.secret && installationFor(editing.key)?.configuredSecretFields.includes(field.key))} type={field.kind === 'password' ? 'password' : field.kind === 'email' ? 'email' : field.kind === 'url' ? 'url' : 'text'} value={values[field.key] ?? ''} placeholder={field.secret && installationFor(editing.key) ? 'Configured — leave blank to keep it' : ''} onChange={(event) => setValues((current) => ({ ...current, [field.key]: event.target.value }))} />}<small>{field.help}</small></label>)}<footer><button type="button" className="button button-secondary" onClick={() => setEditing(undefined)}>Cancel</button><button className="button button-accent" disabled={Boolean(busy)}>{busy ? <><BusyMark /> Saving…</> : <><Save /> Save and enable</>}</button></footer></form></Dialog>}
  </section>;
}

export default App;
