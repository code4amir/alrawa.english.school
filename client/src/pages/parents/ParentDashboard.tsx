import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { api } from '../../store';
import {
  ChevronRight, GraduationCap, Megaphone, BookOpen, BookText,
  ClipboardList, Calendar, Wallet, Bell, Users,
} from 'lucide-react';
import ParentLayout from './ParentLayout';
import Toast, { toast } from '../../components/Toast';

interface Student {
  id: string;
  studentId: string;
  name: string;
  roll: string;
  className: string;
  session: string;
  photoUrl: string | null;
}

interface Announcement {
  id: string;
  title: string;
  body: string;
  createdAt: string;
}

interface HomeworkItem {
  id: string; subject_name: string; topic: string; due_date: string; date: string;
}

interface DiaryItem {
  id: string; subject_name: string; topic: string; date: string;
}

interface ExamItem {
  id: string; exam_name: string; subject_name: string; date: string; start_time: string;
}

interface NoticeItem {
  id: string;
  title: string;
  body: string;
  eventType: string;
  sentAt: string;
  payload?: { url?: string } | null;
}

interface Sibling {
  id: string;
  studentId: string;
  name: string;
  roll: string;
  className: string;
}

export default function ParentDashboard() {
  const navigate = useNavigate();
  const [students, setStudents] = useState<Student[]>([]);
  const [announcements, setAnnouncements] = useState<Announcement[]>([]);
  const [homeworks, setHomeworks] = useState<HomeworkItem[]>([]);
  const [diaries, setDiaries] = useState<DiaryItem[]>([]);
  const [exams, setExams] = useState<ExamItem[]>([]);
  const [todayRoutine, setTodayRoutine] = useState<string[]>([]);
  const [notices, setNotices] = useState<NoticeItem[]>([]);
  const [siblings, setSiblings] = useState<Sibling[]>([]);
  const [linking, setLinking] = useState<string | null>(null);
  const [linked, setLinked] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    const dayName = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'][new Date().getDay()];

    const labels = ['students', 'announcements', 'homework', 'diary', 'exams', 'routine', 'notices', 'family'];
    Promise.allSettled([
      api.get('/parents/my-students/'),
      api.get('/parents/announcements/', { params: { limit: '3' } }),
      api.get('/parents/homework/', { params: { limit: '3' } }),
      api.get('/parents/diary/', { params: { limit: '3' } }),
      api.get('/parents/exam-routine/', { params: { limit: '5' } }),
      // ?day= is passed unconditionally: backends that support it return
      // only today's periods; older backends ignore unknown params and
      // return the full week, which the client-side filter below handles.
      api.get('/parents/routine/', { params: { day: dayName } }),
      api.get('/parents/notifications/'),
      api.get('/parents/family-siblings/'),
    ])
      .then((results) => {
        const failed: string[] = [];
        const value = (i: number) => {
          const r = results[i];
          if (r.status === 'fulfilled') return (r.value as any).data;
          failed.push(labels[i]);
          return null;
        };
        const stu = value(0); if (stu) setStudents(stu);
        const ann = value(1); if (ann) setAnnouncements(ann.slice(0, 3));
        const hw = value(2); if (hw) setHomeworks(hw.slice(0, 3));
        const di = value(3); if (di) setDiaries(di.slice(0, 3));
        const ex = value(4); if (ex) setExams(ex.slice(0, 5));
        const rt = value(5);
        if (rt) {
          // Backend may already filter by ?day= (items lack a day field) or
          // ignore it (full week). Handle both: filter when day is present.
          const list = Array.isArray(rt) && rt.length > 0 && rt.every((p: any) => p.day === undefined)
            ? rt
            : rt.filter((p: any) => p.day === dayName);
          setTodayRoutine(
            list
              .sort((a: any, b: any) => a.period_number - b.period_number)
              .map((p: any) => p.subject_name)
          );
        }
        const not = value(6); if (not) setNotices(not.slice(0, 6));
        const fam = value(7); if (fam) setSiblings(fam);
        if (failed.length > 0) toast(`Couldn't load: ${failed.join(', ')}`, 'error');
      })
      .finally(() => setLoading(false));
  }, []);

  const claimSibling = async (s: Sibling) => {
    if (linking) return;
    setLinking(s.id);
    try {
      const res = await api.post('/parents/family-claim/', { studentId: s.id });
      if (res.data?.status === 'linked' || res.data?.status === 'already_linked') {
        setLinked((l) => [...l, s.id]);
        toast(`${s.name} linked to your account`, 'success');
      } else {
        toast(res.data?.error || 'Could not link this child', 'error');
      }
    } catch (e: any) {
      toast(e?.response?.data?.error || 'Could not link this child', 'error');
    } finally {
      setLinking(null);
    }
  };

  if (loading) {
    return (
      <ParentLayout>
        <div className="space-y-3">
          {[1, 2, 3].map((i) => (
            <div key={i} className="animate-pulse bg-white rounded-xl p-5 border border-school-border">
              <div className="h-5 bg-gray-200 rounded w-3/4 mb-2" />
              <div className="h-4 bg-gray-100 rounded w-1/2" />
            </div>
          ))}
        </div>
      </ParentLayout>
    );
  }

  return (
    <ParentLayout>
      <Toast />
      <div className="space-y-4">
        <div className="bg-gradient-to-br from-school-primary to-school-secondary rounded-2xl p-5 text-white">
          <h2 className="font-serif text-xl">My Children</h2>
          <p className="text-sm text-white/70 mt-1">Select a student to view details</p>
        </div>

        {students.length === 0 && (
          <div className="bg-white rounded-xl border border-school-border p-8 text-center">
            <GraduationCap size={40} className="mx-auto text-school-muted mb-3" />
            <p className="text-school-muted font-medium">No students linked to your account</p>
            <p className="text-sm text-school-muted mt-1">Contact the school admin to link your children.</p>
          </div>
        )}

        {students.map((s) => (
          <div
            key={s.id}
            role="button"
            tabIndex={0}
            onClick={() => navigate(`/parent/attendance/${s.id}`)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                navigate(`/parent/attendance/${s.id}`);
              }
            }}
            className="bg-white rounded-xl border border-school-border p-4 card-shadow hover:shadow-md transition-shadow cursor-pointer"
          >
            <div className="flex items-center gap-4">
              <div className="w-12 h-12 bg-gradient-to-br from-school-accent to-school-accent2 rounded-full flex items-center justify-center text-white font-bold text-lg flex-shrink-0">
                {s.name.charAt(0).toUpperCase()}
              </div>
              <div className="flex-1 min-w-0">
                <h3 className="font-bold text-school-primary truncate">{s.name}</h3>
                <p className="text-xs text-school-muted mt-0.5">
                  {s.className} · Roll: {s.roll} · ID: {s.studentId}
                </p>
              </div>
              <ChevronRight size={20} className="text-school-muted flex-shrink-0" />
            </div>
          </div>
        ))}

        {siblings.filter((s) => !linked.includes(s.id)).length > 0 && (
          <div className="bg-white rounded-xl border border-school-border overflow-hidden card-shadow">
            <div className="px-4 py-3 bg-gray-50 border-b border-school-border flex items-center gap-2">
              <Users size={16} className="text-school-accent" />
              <span className="font-bold text-sm text-school-primary">Other Children in Your Family</span>
            </div>
            {siblings.filter((s) => !linked.includes(s.id)).map((s) => (
              <div key={s.id} className="px-4 py-3 border-b border-school-border last:border-0 flex items-center gap-3">
                <div className="w-9 h-9 rounded-full bg-school-paper dark:bg-white/10 flex items-center justify-center text-school-primary font-bold text-sm flex-shrink-0">
                  {s.name.charAt(0).toUpperCase()}
                </div>
                <div className="flex-1 min-w-0">
                  <p className="font-semibold text-sm text-school-primary truncate">{s.name}</p>
                  <p className="text-[10px] text-school-muted mt-0.5">
                    {s.className} · Roll: {s.roll} · ID: {s.studentId}
                  </p>
                </div>
                <button
                  onClick={() => claimSibling(s)}
                  disabled={linking !== null}
                  className="text-[11px] font-bold text-white bg-school-accent hover:bg-school-accent/90 disabled:opacity-50 px-3 py-1.5 rounded-full transition-colors flex-shrink-0"
                >
                  {linking === s.id ? 'Linking…' : 'Link'}
                </button>
              </div>
            ))}
            <div className="px-4 py-2 bg-gray-50 border-t border-school-border">
              <p className="text-[10px] text-school-muted">
                Matched by family contact or guardian name. Not your child? Ignore this.
              </p>
            </div>
          </div>
        )}

        <div className="grid grid-cols-2 gap-2">
          <button onClick={() => navigate('/parent/homework')}
            className="bg-white rounded-xl border border-school-border p-4 text-left card-shadow hover:shadow-md transition-shadow">
            <div className="w-9 h-9 rounded-xl bg-green-100 dark:bg-green-500/20 flex items-center justify-center mb-2">
              <BookOpen size={18} className="text-green-600" />
            </div>
            <div className="text-lg font-bold text-school-primary">{homeworks.length}</div>
            <div className="text-[10px] text-school-muted font-semibold uppercase tracking-wider">Homework</div>
          </button>
          <button onClick={() => navigate('/parent/diary')}
            className="bg-white rounded-xl border border-school-border p-4 text-left card-shadow hover:shadow-md transition-shadow">
            <div className="w-9 h-9 rounded-xl bg-amber-100 dark:bg-amber-500/20 flex items-center justify-center mb-2">
              <BookText size={18} className="text-amber-600" />
            </div>
            <div className="text-lg font-bold text-school-primary">{diaries.length}</div>
            <div className="text-[10px] text-school-muted font-semibold uppercase tracking-wider">Diary</div>
          </button>
          <button onClick={() => navigate('/parent/routine')}
            className="bg-white rounded-xl border border-school-border p-4 text-left card-shadow hover:shadow-md transition-shadow">
            <div className="w-9 h-9 rounded-xl bg-purple-100 dark:bg-purple-500/20 flex items-center justify-center mb-2">
              <ClipboardList size={18} className="text-purple-600" />
            </div>
            <div className="text-lg font-bold text-school-primary">{todayRoutine.length}</div>
            <div className="text-[10px] text-school-muted font-semibold uppercase tracking-wider">Today's Classes</div>
          </button>
          <button onClick={() => navigate('/parent/exam-routine')}
            className="bg-white rounded-xl border border-school-border p-4 text-left card-shadow hover:shadow-md transition-shadow">
            <div className="w-9 h-9 rounded-xl bg-blue-100 dark:bg-blue-500/20 flex items-center justify-center mb-2">
              <Calendar size={18} className="text-blue-600" />
            </div>
            <div className="text-lg font-bold text-school-primary">{exams.length}</div>
            <div className="text-[10px] text-school-muted font-semibold uppercase tracking-wider">Upcoming Exams</div>
          </button>
        </div>

        {todayRoutine.length > 0 && (
          <div className="bg-white rounded-xl border border-school-border p-4 card-shadow">
            <div className="flex items-center gap-2 mb-2">
              <ClipboardList size={16} className="text-school-accent" />
              <span className="font-bold text-sm text-school-primary">Today's Classes</span>
            </div>
            <div className="flex flex-wrap gap-1.5">
              {todayRoutine.map((subj, i) => (
                <span key={i} className="px-2.5 py-1 bg-school-paper dark:bg-[#2a2a3e] rounded-lg text-[10px] font-semibold text-school-primary">
                  {subj}
                </span>
              ))}
            </div>
          </div>
        )}

        {homeworks.length > 0 && (
          <div className="bg-white rounded-xl border border-school-border overflow-hidden card-shadow">
            <div className="px-4 py-3 bg-gray-50 border-b border-school-border flex items-center justify-between">
              <div className="flex items-center gap-2">
                <BookOpen size={16} className="text-green-600" />
                <span className="font-bold text-sm text-school-primary">Recent Homework</span>
              </div>
              <button onClick={() => navigate('/parent/homework')} className="text-[11px] font-semibold text-school-accent hover:underline">See all</button>
            </div>
            {homeworks.map((hw) => (
              <div key={hw.id} className="px-4 py-3 border-b border-school-border last:border-0">
                <div className="flex items-center gap-2">
                  <span className="text-[10px] font-bold uppercase text-green-600 bg-green-50 dark:bg-green-500/10 px-1.5 py-0.5 rounded">{hw.subject_name}</span>
                  <span className="text-[10px] text-school-muted">{hw.date}</span>
                </div>
                <p className="font-semibold text-sm text-school-primary mt-0.5">{hw.topic}</p>
                <p className="text-[10px] text-school-muted mt-0.5">Due: {hw.due_date}</p>
              </div>
            ))}
          </div>
        )}

        {diaries.length > 0 && (
          <div className="bg-white rounded-xl border border-school-border overflow-hidden card-shadow">
            <div className="px-4 py-3 bg-gray-50 border-b border-school-border flex items-center justify-between">
              <div className="flex items-center gap-2">
                <BookText size={16} className="text-amber-600" />
                <span className="font-bold text-sm text-school-primary">Latest Diary</span>
              </div>
              <button onClick={() => navigate('/parent/diary')} className="text-[11px] font-semibold text-school-accent hover:underline">See all</button>
            </div>
            {diaries.map((d) => (
              <div key={d.id} className="px-4 py-3 border-b border-school-border last:border-0">
                <div className="flex items-center gap-2">
                  <span className="text-[10px] font-bold uppercase text-amber-600 bg-amber-50 dark:bg-amber-500/10 px-1.5 py-0.5 rounded">{d.subject_name}</span>
                  <span className="text-[10px] text-school-muted">{d.date}</span>
                </div>
                <p className="font-semibold text-sm text-school-primary mt-0.5">{d.topic}</p>
              </div>
            ))}
          </div>
        )}

        {exams.length > 0 && (
          <div className="bg-white rounded-xl border border-school-border overflow-hidden card-shadow">
            <div className="px-4 py-3 bg-gray-50 border-b border-school-border flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Calendar size={16} className="text-blue-600" />
                <span className="font-bold text-sm text-school-primary">Upcoming Exams</span>
              </div>
              <button onClick={() => navigate('/parent/exam-routine')} className="text-[11px] font-semibold text-school-accent hover:underline">See all</button>
            </div>
            {exams.map((ex) => (
              <div key={ex.id} className="px-4 py-3 border-b border-school-border last:border-0 flex items-center gap-3">
                <div className="w-8 h-8 rounded-lg bg-blue-50 dark:bg-blue-500/10 flex items-center justify-center">
                  <Calendar size={14} className="text-blue-600" />
                </div>
                <div className="flex-1 min-w-0">
                  <p className="font-semibold text-sm text-school-primary">{ex.subject_name}</p>
                  <p className="text-[10px] text-school-muted">{ex.date} · {ex.start_time}</p>
                </div>
              </div>
            ))}
          </div>
        )}

        <div className="flex gap-2">
          <button onClick={() => navigate('/parent/attendance')}
            className="flex-1 bg-white rounded-xl border border-school-border p-3 text-center card-shadow hover:shadow-md transition-shadow">
            <span className="text-[10px] font-bold uppercase text-school-muted">Attendance</span>
          </button>
          <button onClick={() => navigate('/parent/fees')}
            className="flex-1 bg-white rounded-xl border border-school-border p-3 text-center card-shadow hover:shadow-md transition-shadow">
            <Wallet size={16} className="mx-auto text-school-accent mb-0.5" />
            <span className="text-[10px] font-bold uppercase text-school-muted">Fees</span>
          </button>
          <button onClick={() => navigate('/parent/results')}
            className="flex-1 bg-white rounded-xl border border-school-border p-3 text-center card-shadow hover:shadow-md transition-shadow">
            <span className="text-[10px] font-bold uppercase text-school-muted">Results</span>
          </button>
        </div>

        {notices.length > 0 && (
          <div className="bg-white rounded-xl border border-school-border overflow-hidden card-shadow">
            <div className="px-4 py-3 bg-gray-50 border-b border-school-border flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Bell size={16} className="text-school-accent" />
                <span className="font-bold text-sm text-school-primary">Recent Notices</span>
              </div>
              <button onClick={() => navigate('/parent/notifications')} className="text-[11px] font-semibold text-school-accent hover:underline">See all</button>
            </div>
            {notices.map((n) => {
              const url = (n as any).payload?.url as string | undefined;
              const openNotice = () => {
                if (!url) return;
                if (/^https?:\/\//i.test(url)) { window.open(url, '_blank', 'noopener'); return; }
                const hashIdx = url.indexOf('#');
                navigate(hashIdx >= 0 ? url.slice(hashIdx + 1) || '/' : url);
              };
              return (
              <div key={n.id} onClick={url ? openNotice : undefined} className={`px-4 py-3 border-b border-school-border last:border-0 ${url ? 'cursor-pointer hover:bg-school-paper/50' : ''}`} role={url ? 'button' : undefined} tabIndex={url ? 0 : undefined}
                onKeyDown={url ? (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openNotice(); } } : undefined}>
                <div className="flex items-start justify-between gap-3">
                  <h3 className="font-bold text-sm text-school-primary">{n.title || 'Notice'}</h3>
                  <span className="text-[10px] text-school-muted whitespace-nowrap shrink-0">
                    {n.sentAt ? new Date(n.sentAt).toLocaleDateString() : ''}
                  </span>
                </div>
                {n.body && <p className="text-xs text-school-muted mt-1 whitespace-pre-line">{n.body}</p>}
                {n.eventType === 'dues_reminder' && (
                  <span className="inline-block text-[10px] font-semibold text-rose-700 bg-rose-50 rounded-full px-2 py-0.5 mt-1">
                    Dues Reminder
                  </span>
                )}
                {n.eventType === 'fee_reversal' && (
                  <span className="inline-block text-[10px] font-semibold text-amber-700 bg-amber-50 rounded-full px-2 py-0.5 mt-1">
                    Payment Reversed
                  </span>
                )}
              </div>
              );
            })}
          </div>
        )}

        {announcements.length > 0 && (
          <div className="bg-white rounded-xl border border-school-border overflow-hidden card-shadow">
            <div className="px-4 py-3 bg-gray-50 border-b border-school-border flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Megaphone size={16} className="text-school-accent" />
                <span className="font-bold text-sm text-school-primary">Recent Updates</span>
              </div>
              <button onClick={() => navigate('/parent/announcements')} className="text-[11px] font-semibold text-school-accent hover:underline">See all</button>
            </div>
            {announcements.map((a) => (
              <div key={a.id} className="px-4 py-3 border-b border-school-border last:border-0">
                <p className="font-semibold text-sm text-school-primary">{a.title}</p>
                {a.body && <p className="text-xs text-school-muted mt-0.5 line-clamp-2">{a.body}</p>}
                <p className="text-[10px] text-school-muted/60 mt-1">{new Date(a.createdAt).toLocaleDateString()}</p>
              </div>
            ))}
          </div>
        )}
      </div>
    </ParentLayout>
  );
}
