import { lazy, Suspense, type ReactNode } from 'react';
import { Navigate, Route, Routes, useLocation, useParams } from 'react-router';
import { useWorkspace } from './layouts/workspaceContext';
import { TeamPage } from './pages/TeamPage';
import { ChoosePanelPage } from './pages/ChoosePanelPage';
import type { Panel } from './lib/api';
import { useAuth } from './auth/AuthContext';
import { Spinner } from './components/ui';
import { ZetaLoader } from './components/ZetaLoader';
import { loadFlowBuilder, loadPage } from './lib/lazyPage';
import { WorkspaceLayout } from './layouts/WorkspaceLayout';
import { AcceptInvitePage } from './pages/AcceptInvitePage';
import { AdminLoginPage } from './pages/AdminLoginPage';
import { AdminActivityPage, AdminBusinessesPage, AdminDashboardPage, AdminOperationsPage, AdminPlansPage, AdminSettingsPage, AdminUsersPage } from './pages/AdminPage';
import { AdminLayout } from './layouts/AdminLayout';
import { AdminContentPage } from './pages/admin/AdminContentPage';
import { PublicPage } from './pages/PublicPage';
import { AdminWorkspacePage } from './pages/admin/AdminWorkspacePage';
import { AdminRevenuePage } from './pages/admin/AdminRevenuePage';
import { AdminRatesPage } from './pages/admin/AdminRatesPage';
import { AdminConfigPage } from './pages/admin/AdminConfigPage';
import { AdminSecurityPage } from './pages/admin/AdminSecurityPage';
import { AdminBrandingPage } from './pages/admin/AdminBrandingPage';
import { AuditLogPage } from './pages/AuditLogPage';
import { DashboardPage } from './pages/DashboardPage';
import { LoginPage } from './pages/LoginPage';
import { ForgotPasswordPage } from './pages/ForgotPasswordPage';
import { NotFoundPage } from './pages/NotFoundPage';
import { OnboardingPage } from './pages/OnboardingPage';
import { HelpPage } from './pages/HelpPage';
import { SettingsPage } from './pages/settings/SettingsPage';
import { SignupPage } from './pages/SignupPage';
import { ContactProfilePage } from './pages/ContactProfilePage';
import { ContactsPage } from './pages/ContactsPage';
import { CampaignPage } from './pages/CampaignPage';
import { FlowsPage } from './pages/FlowsPage';
import { AiAgentPage } from './pages/AiAgentPage';
import { DeveloperPage } from './pages/DeveloperPage';
import { BillingPage } from './pages/BillingPage';
import { AnalyticsPage } from './pages/AnalyticsPage';
import { MessagePricingPage } from './pages/reports/MessagePricingPage';
import { SequenceBuilderPage } from './pages/sequences/SequenceBuilderPage';
import { FacebookLayout } from './pages/facebook/FacebookLayout';
import { AdsReportPage } from './pages/facebook/AdsReportPage';
import { OnlineLeadsPage } from './pages/facebook/OnlineLeadsPage';
import { LeadSyncPage } from './pages/facebook/LeadSyncPage';
import { AdTestsPage } from './pages/facebook/AdTestsPage';
import { RetargetingPage } from './pages/facebook/RetargetingPage';
import { CostAlertsPage } from './pages/facebook/CostAlertsPage';
import { SocialCalendarPage } from './pages/social/SocialCalendarPage';
import { SocialRepliesPage } from './pages/social/SocialRepliesPage';
import { SocialActivityPage } from './pages/social/SocialActivityPage';
import { BrandKitPage } from './pages/social/BrandKitPage';
import { SocialSetupPage } from './pages/social/SocialSetupPage';
import { AdsHomePage } from './pages/facebook/AdsHomePage';
import { AdsListPage } from './pages/facebook/AdsListPage';
import { NewAdSetPage, NewCampaignPage, NewCreativePage } from './pages/facebook/AdsCreatePages';
import { InsightsPage } from './pages/facebook/InsightsPage';
import { SetupPage } from './pages/facebook/SetupPage';
import { QuickAdPage } from './pages/facebook/QuickAdPage';
import { GoogleCampaignsPage } from './pages/googleads/GoogleCampaignsPage';
import { GoogleLeadsPage } from './pages/googleads/GoogleLeadsPage';
import { GoogleSetupPage } from './pages/googleads/GoogleSetupPage';
import { NewGoogleAdPage } from './pages/googleads/NewGoogleAdPage';
import { LeadFormsPage } from './pages/facebook/LeadFormsPage';
import { LeadsPage } from './pages/facebook/LeadsPage';
import { SequenceContactsPage } from './pages/sequences/SequenceContactsPage';
import { SequenceGuidePage } from './pages/sequences/SequenceGuidePage';
import { SequencesLayout } from './pages/sequences/SequencesLayout';
import { SequencesListPage } from './pages/sequences/SequencesListPage';
import { FormBuilderPage } from './pages/forms/FormBuilderPage';
import { FormsListPage } from './pages/forms/FormsListPage';
import { CampaignsPage } from './pages/CampaignsPage';
import { InboxPage } from './pages/inbox/InboxPage';
import { AudienceLayout } from './pages/audience/AudienceLayout';
import { AudiencePage } from './pages/audience/AudiencePage';
import { FollowUpsPage } from './pages/audience/FollowUpsPage';
import { AppointmentsPage } from './pages/audience/AppointmentsPage';
import { PipelinePage } from './pages/audience/PipelinePage';
import { TaskBoardPage } from './pages/audience/TaskBoardPage';
import { SegmentsPage } from './pages/audience/SegmentsPage';
import { BroadcastLayout } from './pages/broadcast/BroadcastLayout';
import { CatalogPage } from './pages/catalog/CatalogPage';
import { OrdersPage } from './pages/catalog/OrdersPage';
import { CallingLayout } from './pages/calling/CallingLayout';
import { CallingDashboardPage } from './pages/calling/CallingDashboardPage';
import { LeadsPage as CallingLeadsPage } from './pages/calling/LeadsPage';
import { CallLogsPage } from './pages/calling/CallLogsPage';
import { CallingFollowUpsPage } from './pages/calling/CallingFollowUpsPage';
import { MyBookingPage } from './pages/book/MyBookingPage';
import { FrontDeskPage } from './pages/calling/FrontDeskPage';
import { RecordingsPage } from './pages/calling/RecordingsPage';
import { CallingReportsPage } from './pages/calling/CallingReportsPage';
import { CallersPage } from './pages/calling/CallersPage';
import { AutomationsPage } from './pages/calling/AutomationsPage';
import { ClinicSetupPage } from './pages/calling/ClinicSetupPage';
import { CallingSettingsPage } from './pages/calling/CallingSettingsPage';
import { BookingPage } from './pages/book/BookingPage';
import { ContactListsPage } from './pages/broadcast/ContactListsPage';
import { BroadcastGuidePage } from './pages/broadcast/BroadcastGuidePage';
import { RetargetPage } from './pages/broadcast/RetargetPage';
import { CreateCampaignPage } from './pages/broadcast/CreateCampaignPage';
import { AutoRepliesPage } from './pages/autoreplies/AutoRepliesPage';
import { AutoReplyEditorPage } from './pages/autoreplies/AutoReplyEditorPage';
import { AllTemplatesPage } from './pages/templates/AllTemplatesPage';
import { CommunityLibraryPage } from './pages/templates/CommunityLibraryPage';
import { CreateTemplatePage } from './pages/templates/CreateTemplatePage';
import { MetaLibraryPage } from './pages/templates/MetaLibraryPage';
import { ReadyTemplatesPage } from './pages/templates/ReadyTemplatesPage';
import { TemplatesLayout } from './pages/templates/TemplatesLayout';
import { WhatsAppPage } from './pages/WhatsAppPage';
import { IntegrationsPage } from './pages/integrations/IntegrationsPage';
import { GoogleCalendarPage } from './pages/integrations/GoogleCalendarPage';
import { SheetCampaignsPage } from './pages/integrations/SheetCampaignsPage';
import { SheetSetupPage } from './pages/integrations/SheetSetupPage';
import { SheetDataPage } from './pages/integrations/SheetDataPage';
import { ReminderFlowPage } from './pages/reminderflow/ReminderFlowPage';
import { RemindersPage } from './pages/reminders/RemindersPage';
import { ScheduledPage } from './pages/ScheduledPage';
import { ReminderTypePage } from './pages/reminders/ReminderTypePage';
import { ReminderSetupPage } from './pages/reminders/ReminderSetupPage';
import { SessionReplacedDialog, SingleTabGuard } from './auth/SessionGuards';
import { UpdateWatcher } from './components/UpdateWatcher';

// Industry panels: loaded only in a workspace that has them.
const EducationToday = lazy(() => loadPage(() => import('./modules/education')).then((m) => ({ default: m.EducationToday })));
const EducationPages = lazy(() => loadPage(() => import('./modules/education')).then((m) => ({ default: m.EducationPages })));
const ClinicToday = lazy(() => loadPage(() => import('./modules/clinic')).then((m) => ({ default: m.ClinicToday })));
const ClinicPages = lazy(() => loadPage(() => import('./modules/clinic')).then((m) => ({ default: m.ClinicPages })));
const AiCallsPage = lazy(() => loadPage(() => import('./pages/aicalls')).then((m) => ({ default: m.AiCallsPage })));
const PortalPage = lazy(() => loadPage(() => import('./pages/portal/PortalPage')).then((m) => ({ default: m.PortalPage })));
const FeesPages = lazy(() => loadPage(() => import('./modules/fees')).then((m) => ({ default: m.FeesPages })));

// The flow builder pulls in React Flow; load it only when opened.
const FlowBuilderPage = lazy(() => loadFlowBuilder().then((m) => ({ default: m.FlowBuilderPage })));

export function App() {
  const { status } = useAuth();
  if (status === 'loading') return <ZetaLoader onRetry={() => window.location.reload()} />;

  return (
    <>
    <UpdateWatcher />
    <SingleTabGuard />
    <SessionReplacedDialog />
    <Routes>
      <Route path="/login" element={<GuestOnly><LoginPage /></GuestOnly>} />
      <Route path="/signup" element={<GuestOnly><SignupPage /></GuestOnly>} />
      <Route path="/forgot-password" element={<GuestOnly><ForgotPasswordPage /></GuestOnly>} />
      <Route path="/invite/:token" element={<AcceptInvitePage />} />

      <Route path="/" element={<RequireAuth><HomeRedirect /></RequireAuth>} />
      <Route path="/panels" element={<RequireAuth><ChoosePanelPage /></RequireAuth>} />
      <Route path="/onboarding" element={<RequireAuth><OnboardingPage /></RequireAuth>} />
      <Route path="/admin/login" element={<AdminGuestOnly><AdminLoginPage /></AdminGuestOnly>} />
      <Route path="/admin" element={<RequireAuth><AdminLayout /></RequireAuth>}>
        <Route index element={<AdminDashboardPage />} />
        <Route path="businesses" element={<AdminBusinessesPage />} />
        <Route path="workspaces/:id" element={<AdminWorkspacePage />} />
        <Route path="users" element={<AdminUsersPage />} />
        <Route path="security" element={<AdminSecurityPage />} />
        <Route path="revenue" element={<AdminRevenuePage />} />
        <Route path="plans" element={<AdminPlansPage />} />
        <Route path="rates" element={<AdminRatesPage />} />
        <Route path="operations" element={<AdminOperationsPage />} />
        <Route path="activity" element={<AdminActivityPage />} />
        <Route path="settings" element={<AdminSettingsPage />} />
        <Route path="configurations" element={<AdminConfigPage />} />
        <Route path="branding" element={<AdminBrandingPage />} />
        <Route path="content/:slug" element={<AdminContentPage />} />
      </Route>
      <Route path="/privacy" element={<PublicPage slug="privacy" />} />
      <Route path="/terms" element={<PublicPage slug="terms" />} />
      <Route path="/support" element={<PublicPage slug="support" />} />
      <Route path="/portal/:workspaceId/:page?" element={<Suspense fallback={<Spinner />}><PortalPage /></Suspense>} />
      <Route path="/book/:workspaceId" element={<BookingPage />} />
      <Route path="/book/:workspaceId/my/:token?" element={<MyBookingPage />} />

      <Route path="/w/:workspaceId" element={<RequireAuth><WorkspaceLayout /></RequireAuth>}>
        <Route index element={<PanelHome />} />
        <Route path="overview" element={<DashboardPage />} />
        <Route path="team" element={<TeamPage />} />
        <Route path="education/*" element={<PanelOnly panels={['education']}><EducationPages /></PanelOnly>} />
        <Route path="practice/*" element={<PanelOnly panels={['clinic']}><ClinicPages /></PanelOnly>} />
        <Route path="fees/*" element={<PanelOnly panels={['education', 'clinic']}><FeesPages /></PanelOnly>} />
        <Route path="ai-calls" element={<PanelOnly panels={['education', 'clinic']}><AiCallsPage /></PanelOnly>} />
        <Route path="settings" element={<SettingsPage />} />
        <Route path="audit" element={<AuditLogPage />} />
        <Route path="help" element={<HelpPage />} />
        <Route path="whatsapp" element={<WhatsAppPage />} />
        <Route path="inbox" element={<InboxPage />} />
        <Route path="contacts" element={<ContactsPage />} />
        <Route path="contacts/:contactId" element={<ContactProfilePage />} />
        <Route path="audience" element={<AudienceLayout />}>
          <Route index element={<AudiencePage />} />
          <Route path="segments" element={<SegmentsPage />} />
          <Route path="follow-ups" element={<FollowUpsPage />} />
          <Route path="pipeline" element={<PipelinePage />} />
          <Route path="tasks" element={<TaskBoardPage />} />
          <Route path="appointments" element={<AppointmentsPage />} />
          <Route path="appointments/desk" element={<FrontDeskPage />} />
          <Route
            path="appointments/setup"
            element={
              <div className="min-h-0 flex-1 overflow-y-auto px-4 py-5 sm:px-6 lg:px-8">
                <ClinicSetupPage />
              </div>
            }
          />
        </Route>
        <Route path="catalog" element={<CatalogPage />} />
        <Route path="orders" element={<OrdersPage />} />
        <Route path="calling" element={<CallingLayout />}>
          <Route index element={<CallingDashboardPage />} />
          <Route path="leads" element={<CallingLeadsPage />} />
          <Route path="calls" element={<CallLogsPage />} />
          <Route path="followups" element={<CallingFollowUpsPage />} />
          <Route path="front-desk" element={<FrontDeskPage />} />
          <Route path="recordings" element={<RecordingsPage />} />
          <Route path="reports" element={<CallingReportsPage />} />
          <Route path="team" element={<CallersPage />} />
          <Route path="automations" element={<AutomationsPage />} />
          <Route path="clinic" element={<ClinicSetupPage />} />
          <Route path="settings" element={<CallingSettingsPage />} />
        </Route>
        <Route element={<BroadcastLayout />}>
          <Route path="broadcast" element={<ContactListsPage />} />
          <Route path="broadcast/guide" element={<BroadcastGuidePage />} />
          <Route path="broadcast/retarget" element={<RetargetPage />} />
          <Route path="broadcast/campaigns" element={<CampaignsPage />} />
          <Route path="broadcast/campaigns/new" element={<CreateCampaignPage />} />
          <Route path="broadcast/campaigns/:campaignId" element={<CampaignPage />} />
        </Route>
        {/* Old campaign links keep working. */}
        <Route path="campaigns" element={<Navigate to="../broadcast/campaigns" replace />} />
        <Route path="campaigns/:campaignId" element={<LegacyCampaignRedirect />} />
        <Route path="auto-replies" element={<AutoRepliesPage />} />
        <Route path="auto-replies/new" element={<AutoReplyEditorPage />} />
        <Route path="auto-replies/:autoReplyId" element={<AutoReplyEditorPage />} />
        <Route path="flows" element={<FlowsPage />} />
        <Route path="facebook/*" element={<LegacyAdsRedirect />} />
        <Route path="ads-manager" element={<FacebookLayout />}>
          <Route index element={<Navigate to="meta" replace />} />
          <Route path="setup" element={<SetupPage />} />
          <Route path="lead-forms" element={<LeadFormsPage />} />
          <Route path="meta" element={<AdsHomePage />} />
          <Route path="meta/create" element={<QuickAdPage />} />
          <Route path="meta/campaigns/new" element={<NewCampaignPage />} />
          <Route path="meta/adsets/new" element={<NewAdSetPage />} />
          <Route path="meta/creatives/new" element={<NewCreativePage />} />
          <Route path="meta/leads" element={<LeadsPage />} />
          <Route path="meta/insights" element={<InsightsPage />} />
          <Route path="meta/:section" element={<AdsListPage />} />
          <Route path="all" element={<AdsReportPage />} />
          <Route path="all/leads" element={<OnlineLeadsPage />} />
          <Route path="all/sync" element={<LeadSyncPage />} />
          <Route path="all/alerts" element={<CostAlertsPage />} />
          <Route path="all/tests" element={<AdTestsPage />} />
          <Route path="all/retargeting" element={<RetargetingPage />} />
          <Route path="social" element={<SocialCalendarPage />} />
          <Route path="social/replies" element={<SocialRepliesPage />} />
          <Route path="social/activity" element={<SocialActivityPage />} />
          <Route path="social/brand" element={<BrandKitPage />} />
          <Route path="social/setup" element={<SocialSetupPage />} />
          <Route path="google" element={<GoogleCampaignsPage />} />
          <Route path="google/new" element={<NewGoogleAdPage />} />
          <Route path="google/leads" element={<GoogleLeadsPage />} />
          <Route path="google/setup" element={<GoogleSetupPage />} />
        </Route>
        <Route path="sequences" element={<SequencesLayout />}>
          <Route index element={<SequencesListPage />} />
          <Route path="guide" element={<SequenceGuidePage />} />
          <Route path=":sequenceId" element={<SequenceBuilderPage />} />
          <Route path=":sequenceId/contacts" element={<SequenceContactsPage />} />
        </Route>
        <Route path="reminder-flow" element={<ReminderFlowPage />} />
        <Route path="reminders" element={<RemindersPage />} />
        <Route path="scheduled" element={<ScheduledPage />} />
        <Route path="reminders/type/:categoryKey" element={<ReminderTypePage />} />
        <Route path="reminders/:setupId" element={<ReminderSetupPage />} />
        <Route path="forms" element={<FormsListPage />} />
        <Route path="forms/:formId" element={<FormBuilderPage />} />
        <Route path="ai" element={<AiAgentPage />} />
        <Route path="integrations" element={<IntegrationsPage />} />
        <Route path="integrations/google-sheets" element={<SheetCampaignsPage />} />
        <Route path="integrations/google-calendar" element={<GoogleCalendarPage />} />
        <Route path="integrations/google-sheets/new" element={<SheetSetupPage />} />
        <Route path="integrations/google-sheets/:campaignId/setup" element={<SheetSetupPage />} />
        <Route path="integrations/google-sheets/:campaignId/data" element={<SheetDataPage />} />
        <Route path="developer" element={<DeveloperPage />} />
        <Route path="billing" element={<BillingPage />} />
        <Route path="analytics" element={<AnalyticsPage />} />
        <Route path="reports/message-pricing" element={<MessagePricingPage />} />
        <Route
          path="flows/:flowId"
          element={
            <Suspense fallback={<Spinner label="Loading builder…" />}>
              <FlowBuilderPage />
            </Suspense>
          }
        />
        <Route path="templates" element={<TemplatesLayout />}>
          <Route index element={<AllTemplatesPage />} />
          <Route path="new" element={<CreateTemplatePage />} />
          <Route path=":templateId/edit" element={<CreateTemplatePage />} />
          <Route path="ready" element={<ReadyTemplatesPage />} />
          <Route path="library" element={<MetaLibraryPage />} />
          <Route path="community" element={<CommunityLibraryPage />} />
        </Route>
      </Route>

      <Route path="*" element={<NotFoundPage />} />
    </Routes>
    </>
  );
}

/** The first screen of a workspace: its panel's day, or the dashboard. */
function PanelHome() {
  const { workspace } = useWorkspace();
  if (workspace.panel === 'general') return <DashboardPage />;
  return <Suspense fallback={<Spinner />}>{workspace.panel === 'education' ? <EducationToday /> : <ClinicToday />}</Suspense>;
}

function PanelOnly({ panels, children }: { panels: Panel[]; children: ReactNode }) {
  const { workspace } = useWorkspace();
  if (!panels.includes(workspace.panel)) return <NotFoundPage message="This page is not part of this panel." />;
  return <Suspense fallback={<Spinner />}>{children}</Suspense>;
}

/** Old Facebook Ads addresses. */
function LegacyAdsRedirect() {
  const { workspaceId, '*': rest = '' } = useParams();
  const { search } = useLocation();
  return <Navigate to={`/w/${workspaceId}/ads-manager/${rest.replace(/^ads(?=\/|$)/, 'meta')}${search}`} replace />;
}

function LegacyCampaignRedirect() {
  const { workspaceId, campaignId } = useParams();
  return <Navigate to={`/w/${workspaceId}/broadcast/campaigns/${campaignId}`} replace />;
}

function RequireAuth({ children }: { children: ReactNode }) {
  const { status } = useAuth();
  const location = useLocation();
  if (status !== 'authenticated') {
    const path = location.pathname + location.search;
    // The Super Admin panel has its own login page.
    if (location.pathname.startsWith('/admin')) return <Navigate to="/admin/login" replace />;
    return <Navigate to={path === '/' ? '/login' : `/login?next=${encodeURIComponent(path)}`} replace />;
  }
  return children;
}

function GuestOnly({ children }: { children: ReactNode }) {
  const { status } = useAuth();
  const location = useLocation();
  if (status === 'authenticated') {
    const next = new URLSearchParams(location.search).get('next');
    return <Navigate to={safeNext(next)} replace />;
  }
  return children;
}

/** Signed-in admins skip the admin login; other signed-in users go to their app. */
function AdminGuestOnly({ children }: { children: ReactNode }) {
  const { status, user } = useAuth();
  if (status === 'authenticated') return <Navigate to={user?.isPlatformAdmin ? '/admin' : '/'} replace />;
  return children;
}

/**
 * Opens the workspace used last. Someone with industry panels who has not opened any yet
 * chooses first. Without a workspace, platform admins go to the
 * Super Admin panel and everyone else to onboarding (create a business).
 */
function HomeRedirect() {
  const { user, workspaces } = useAuth();
  const used = workspaces.filter((w) => w.lastUsedAt).sort((a, b) => b.lastUsedAt!.localeCompare(a.lastUsedAt!))[0];
  if (!used && workspaces.length > 1 && workspaces.some((w) => w.panel !== 'general')) return <Navigate to="/panels" replace />;
  const first = used ?? workspaces[0];
  return <Navigate to={first ? `/w/${first.id}` : user?.isPlatformAdmin ? '/admin' : '/onboarding'} replace />;
}

/** Only allow same-app relative redirects (no `//evil.com`). */
export function safeNext(next: string | null): string {
  return next && next.startsWith('/') && !next.startsWith('//') ? next : '/';
}
