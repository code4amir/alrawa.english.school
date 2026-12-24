import { useEffect, useState, Suspense, lazy } from 'react';
import { useSearchParams, useNavigate } from 'react-router-dom';
import { useUIStore, useSchoolStore, useAuthStore } from '../store';
import { api } from '../store';
import Layout from '../components/Layout';
import Toast, { toast } from '../components/Toast';
import Skeleton from '../components/Skeleton';
// One lazy import per mode tab — heavy section code (react-to-print,
// html2pdf, jspdf-backed pdf builders) stays out of the Dashboard chunk and
// its preload graph until the tab is actually opened.
const IdCardSection = lazy(() => import('./IdCardSection'));
const AccessoriesSection = lazy(() => import('./AccessoriesSection'));
const ResultSection = lazy(() => import('./ResultSection'));
const FinanceSection = lazy(() => import('./FinanceSection'));
const AttendanceSection = lazy(() => import('./AttendanceSection'));
const AdminRoutine = lazy(() => import('./AdminRoutine'));
const ExamRoutineAdmin = lazy(() => import('./ExamRoutineAdmin'));
const SessionYearSection = lazy(() => import('./SessionYearSection'));
const AdminAnnouncements = lazy(() => import('./AdminAnnouncements'));
const ServiceTypeManager = lazy(() => import('./admin/ServiceTypeManager'));
const SchedulerSection = lazy(() => import('./admin/SchedulerSection'));
import EngagementWidget, { QuizPanel, RiddlePanel, MoodPanel, ChallengePanel, TipsPanel, PlannerPanel } from './engagement/EngagementWidget';
import { CreditCard, BookOpen, BarChart3, Wallet, Users, GraduationCap, Building2, Sparkles, ArrowRight, Clock, MailCheck, CalendarCheck, UserCheck, ClipboardList, Calendar, CalendarDays, Megaphone, Settings } from 'lucide-react';
import { SCHOOL_LOGO } from '../lib/logo';
import { canUseModule, MODULE_ROLES } from '../lib/permissions';
import type { ModuleKey } from '../lib/permissions';

type ModeParam = 'idcard' | 'accessories' | 'result' | 'finance' | 'attendance' | 'routine' | 'exam-routine' | 'session-year' | 'announcements' | 'services' | 'scheduler';

const isModuleKey = (m: ModeParam): m is ModuleKey => m in MODULE_ROLES;

function TodaysGreeting() {
  const h = new Date().getHours();
  if (h < 12) return 'Good Morning';
  if (h < 17) return 'Good Afternoon';
  return 'Good Evening';
}

const Dashboard = () => {
  const { activeMode, setMode } = useUIStore();
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();
  const { studentTotal, teacherTotal, staffTotal, academicYears, fetchBootstrap } = useSchoolStore();
  const activeYearName = academicYears.find((y) => y.isActive)?.name;
  const user = useAuthStore((s) => s.user);
  const isTeacher = user?.role === 'teacher';
  const isMonitor = user?.role === 'monitor';
  const isAdmin = user?.role === 'admin';
  const isPendingViewer = user?.role === 'viewer';
  const urlMode = searchParams.get('mode') as ModeParam | null;
  // Legacy guards kept verbatim: pending viewers get nothing, and a
  // teacher/monitor hitting ?mode=finance falls back to the tile grid.
  const legacyMode =
    isPendingViewer || ((urlMode === 'finance') && (isTeacher || isMonitor)) ? null : (activeMode ?? urlMode);
  // Plus the MODULE_ROLES map, so a hand-typed ?mode= can't reach a module the
  // role has no backend permission for (this is what closes the accountant's
  // attendance/result/routine/exam/session/scheduler deep links).
  const effectiveMode: ModeParam | null =
    legacyMode && isModuleKey(legacyMode) && !canUseModule(user?.role, legacyMode) ? null : legacyMode;
  const handleSetMode = (mode: ModeParam | null) => {
    setMode(mode);
    if (mode) window.location.hash = '#/?mode=' + mode;
    else window.location.hash = '#/';
  };
  const [verifying, setVerifying] = useState(false);
  const [verifySent, setVerifySent] = useState(false);
  const [engagementPanel, setEngagementPanel] = useState<string | null>(null);
  const [countsReady, setCountsReady] = useState(false);

  const handleResendVerification = async () => {
    setVerifying(true);
    try {
      await api.post('/auth/send-verification/');
      setVerifySent(true);
      toast('Verification email sent.', 'success');
    } catch (e) {
      toast('Failed to send verification email. Please try again.', 'error');
      if (import.meta.env.DEV) console.warn('[Dashboard] verification resend failed', e);
    }
    setVerifying(false);
  };

  useEffect(() => { document.title = 'Dashboard - AL RAWA English School'; }, []);
  useEffect(() => {
    // Single bootstrap request (counts + classes + academic years +
    // settings + expense categories) instead of parallel fetches.
    fetchBootstrap().then(() => setCountsReady(true));
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // Role gating lives in lib/permissions.ts (MODULE_ROLES) — mirrors the
  // backend ROLE_PERMISSIONS map. Grouped by workflow so daily actions stay
  // prominent and setup/admin tools stay organized.
  type TileItem =
    | { kind: 'mode'; key: ModeParam; label: string; desc: string; color: string; icon: typeof CreditCard }
    | { kind: 'route'; key: string; to: string; label: string; desc: string; color: string; icon: typeof CreditCard };

  const MODULE_GROUPS: { title: string; items: TileItem[] }[] = [
    {
      title: 'Daily Operations',
      items: [
        { kind: 'mode', key: 'attendance', label: 'Attendance', desc: 'Daily marking & monthly view', color: 'purple', icon: CalendarCheck },
        { kind: 'mode', key: 'result', label: 'Result', desc: 'Marks & report cards', color: 'green', icon: BarChart3 },
        { kind: 'mode', key: 'idcard', label: 'ID Card', desc: 'Students, Teachers & Staff', color: 'blue', icon: CreditCard },
        { kind: 'mode', key: 'announcements', label: 'Announcements', desc: 'Create & manage notices', color: 'indigo', icon: Megaphone },
      ],
    },
    {
      title: 'Finance & Resources',
      items: [
        { kind: 'mode', key: 'finance', label: 'Finance', desc: 'Accounting & fees', color: 'rose', icon: Wallet },
        { kind: 'mode', key: 'accessories', label: 'Fee & Book List', desc: 'Fee structure & book list', color: 'amber', icon: BookOpen },
        { kind: 'mode', key: 'services', label: 'Services', desc: 'Service types & auto-fee setup', color: 'sky', icon: Settings },
      ],
    },
    {
      title: 'Academic Planning',
      items: [
        { kind: 'mode', key: 'routine', label: 'Routine', desc: 'Weekly class schedule', color: 'indigo', icon: ClipboardList },
        { kind: 'mode', key: 'exam-routine', label: 'Exam Schedule', desc: 'Exam timetable management', color: 'cyan', icon: Calendar },
        { kind: 'mode', key: 'session-year', label: 'Session Year', desc: 'Academic years & promotion', color: 'amber', icon: CalendarDays },
      ],
    },
    {
      title: 'System & Portals',
      items: [
        { kind: 'mode', key: 'scheduler', label: 'Scheduling', desc: 'Dues reminders & cron jobs', color: 'cyan', icon: Clock },
        ...(isAdmin
          ? [
              { kind: 'route' as const, key: 'parent-portal', to: '/parent', label: 'Parent Portal', desc: 'Preview attendance, fees, results', color: 'blue', icon: UserCheck },
              { kind: 'route' as const, key: 'teacher-portal', to: '/teacher', label: 'Teacher Portal', desc: 'Preview routine, homework, diary', color: 'green', icon: GraduationCap },
            ]
          : []),
      ],
    },
  ];

  const visibleGroups = MODULE_GROUPS.map((g) => ({
    ...g,
    items: g.items.filter((item) => item.kind === 'route' || canUseModule(user?.role, item.key as ModuleKey)),
  })).filter((g) => g.items.length > 0);

  const bgMap: Record<string, string> = {
    blue: 'from-blue-500 to-blue-700',
    amber: 'from-amber-500 to-orange-700',
    green: 'from-green-500 to-emerald-700',
    rose: 'from-rose-500 to-rose-700',
    purple: 'from-purple-500 to-purple-700',
    indigo: 'from-indigo-500 to-indigo-700',
    cyan: 'from-cyan-500 to-cyan-700',
    sky: 'from-sky-500 to-sky-700',
  };

  return (
    <Layout>
      <Toast />

      {!effectiveMode ? (
        <div className="space-y-5 animate-fade-in">
          {/* Welcome Banner */}
          <div className="relative overflow-hidden rounded-2xl bg-gradient-to-br from-school-primary via-school-secondary to-school-accent2 p-6 text-white">
            <div className="absolute inset-0 bg-white/5 [mask-image:radial-gradient(ellipse_at_top_right,black_30%,transparent_70%)]" />
            <div className="absolute top-0 right-0 w-40 h-40 bg-white/5 rounded-full -translate-y-1/2 translate-x-1/4" />
            <div className="relative flex items-center gap-4">
              <button type="button" onClick={() => handleSetMode(null)} aria-label="Dashboard home" className="hidden sm:block">
                <img src={SCHOOL_LOGO} alt="School logo" className="w-14 h-14 rounded-full border-2 border-white/20 shadow-lg object-cover cursor-pointer hover:scale-105 transition-transform" />
              </button>
              <div className="flex-1">
                <p className="text-sm text-white/70 font-medium">{TodaysGreeting()}{user?.name ? `, ${user.name.split(' ')[0]}` : ''}</p>
                <h1 className="font-serif text-xl sm:text-2xl mt-0.5">AL RAWA English School</h1>
              </div>
              <div className="hidden sm:flex items-center gap-1 text-[10px] text-white/50 uppercase tracking-wider bg-white/10 px-3 py-1.5 rounded-full">
                <Sparkles size={12} />
                <span>{activeYearName || `${new Date().getFullYear()} Session`}</span>
              </div>
            </div>
          </div>

          {/* Email verification notice */}
          {user && !user.emailVerified && !isPendingViewer && (
            <div className="bg-blue-50 border border-blue-200 rounded-2xl p-4 flex items-center gap-4">
              <div className="w-10 h-10 bg-blue-100 rounded-full flex items-center justify-center flex-shrink-0">
                <MailCheck size={20} className="text-blue-500" />
              </div>
              <div className="flex-1">
                <p className="text-sm font-semibold text-blue-800">Verify your email address</p>
                <p className="text-xs text-blue-600">Check your inbox or resend the verification link.</p>
              </div>
              {verifySent ? (
                <span className="text-xs text-green-600 font-semibold">Sent!</span>
              ) : (
                <button onClick={handleResendVerification} disabled={verifying}
                  className="px-3 py-1.5 bg-blue-500 text-white text-xs font-semibold rounded-lg hover:bg-blue-600 disabled:opacity-50 transition-colors">
                  {verifying ? 'Sending...' : 'Resend'}
                </button>
              )}
            </div>
          )}

          {/* Pending viewer notice */}
          {isPendingViewer && (
            <div className="bg-amber-50 border border-amber-200 rounded-2xl p-6 text-center">
              <div className="w-16 h-16 bg-amber-100 rounded-full flex items-center justify-center mx-auto mb-4">
                <Clock size={32} className="text-amber-500" />
              </div>
              <h3 className="font-serif text-lg font-bold text-amber-800 mb-2">Account Pending</h3>
              <p className="text-sm text-amber-700 max-w-sm mx-auto">
                Your account is awaiting role assignment. Please contact an admin to get access to the system.
              </p>
            </div>
          )}

          {/* Quick Stats */}
          {!isPendingViewer && (
          <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
            {countsReady
              ? ([
                  { icon: GraduationCap, value: studentTotal, label: 'Students', color: 'text-blue-500', bg: 'bg-blue-50 dark:bg-blue-500/10' },
                  { icon: Users, value: teacherTotal, label: 'Teachers', color: 'text-amber-500', bg: 'bg-amber-50 dark:bg-amber-500/10' },
                  { icon: Building2, value: staffTotal, label: 'Staff', color: 'text-green-500', bg: 'bg-green-50 dark:bg-green-500/10' },
                ].map((s) => (
                  <div key={s.label} className="bg-white dark:bg-[#1a1a2e] rounded-xl border border-school-border dark:border-[#2a2a3e] p-4 card-shadow">
                    <div className={`w-9 h-9 ${s.bg} rounded-xl flex items-center justify-center mb-2`}>
                      <s.icon size={18} className={s.color} />
                    </div>
                    <div className="font-bold text-lg text-school-primary dark:text-[#e0e0e8]">{s.value}</div>
                    <div className="text-[10px] text-school-muted uppercase tracking-wider font-bold">{s.label}</div>
                  </div>
                )))
              : <Skeleton type="card" rows={3} className="col-span-full grid-cols-3" />
            }
          </div>
          )}

          {/* Categorized Module Tiles */}
          {!isPendingViewer && (
            <div className="space-y-6">
              {visibleGroups.map((group) => (
                <section key={group.title} aria-label={group.title}>
                  <h2 className="text-[11px] font-bold uppercase tracking-widest text-school-muted mb-2.5 px-0.5">
                    {group.title}
                  </h2>
                  <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-3">
                    {group.items.map((m) => {
                      const Icon = m.icon;
                      return (
                        <button
                          key={m.key}
                          type="button"
                          onClick={() => (m.kind === 'route' ? navigate(m.to) : handleSetMode(m.key))}
                          className="group relative bg-white dark:bg-[#1a1a2e] p-4 rounded-2xl border border-school-border dark:border-[#2a2a3e] text-left card-shadow overflow-hidden hover:border-school-accent/40 transition-colors"
                        >
                          <div className={`w-10 h-10 bg-gradient-to-br ${bgMap[m.color]} text-white rounded-xl flex items-center justify-center mb-3 group-hover:scale-110 transition-transform shadow-sm`}>
                            <Icon size={20} />
                          </div>
                          <div className="font-bold text-sm text-school-primary dark:text-[#e0e0e8]">{m.label}</div>
                          <div className="text-[11px] text-school-muted mt-0.5 leading-snug">{m.desc}</div>
                          <ArrowRight size={14} className="absolute bottom-3.5 right-3.5 text-school-muted opacity-0 group-hover:opacity-100 transition-all translate-x-2 group-hover:translate-x-0" />
                        </button>
                      );
                    })}
                  </div>
                </section>
              ))}
            </div>
          )}

          {/* Engagement Widget — teachers & admins */}
          {(isTeacher || isAdmin) && !isPendingViewer && (
            <EngagementWidget onOpenPanel={(p) => setEngagementPanel(p)} />
          )}
        </div>
      ) : (
        <div className="animate-fade-in">
          <Suspense fallback={<Skeleton type="card" rows={3} />}>
          {effectiveMode === 'idcard' && <IdCardSection />}
          {effectiveMode === 'accessories' && <AccessoriesSection />}
          {effectiveMode === 'result' && <ResultSection />}
          {effectiveMode === 'finance' && <FinanceSection />}
          {effectiveMode === 'attendance' && <AttendanceSection />}
          {effectiveMode === 'routine' && <AdminRoutine />}
          {effectiveMode === 'exam-routine' && <ExamRoutineAdmin />}
          {effectiveMode === 'session-year' && <SessionYearSection />}
          {effectiveMode === 'announcements' && <AdminAnnouncements />}
          {effectiveMode === 'services' && <ServiceTypeManager />}
          {effectiveMode === 'scheduler' && isAdmin && <SchedulerSection />}
          </Suspense>
        </div>
      )}

      {/* Engagement Panels */}
      {engagementPanel === 'quiz' && <QuizPanel onClose={() => setEngagementPanel(null)} />}
      {engagementPanel === 'riddle' && <RiddlePanel onClose={() => setEngagementPanel(null)} />}
      {engagementPanel === 'mood' && <MoodPanel onClose={() => setEngagementPanel(null)} />}
      {engagementPanel === 'challenge' && <ChallengePanel onClose={() => setEngagementPanel(null)} />}
      {engagementPanel === 'tips' && <TipsPanel onClose={() => setEngagementPanel(null)} />}
      {engagementPanel === 'planner' && <PlannerPanel onClose={() => setEngagementPanel(null)} />}
    </Layout>
  );
};

export default Dashboard;
