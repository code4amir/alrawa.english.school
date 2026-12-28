import { create } from 'zustand';
import { api, dedupedFetch } from './api';
import { ACCOUNT_IDS } from '../lib/accounts';
import type {
  Student, Teacher, Staff, Transaction, SchoolClass, Subject,
  FeeSchedule, SchoolSettings, AcademicYear, ServiceType,
  OpeningBalanceHistory, Book, Result,
} from '../lib/types';

const CACHE_TTL = 60_000;

// Bumped on every successful result save. fetchClassResults snapshots this
// when it starts and discards its response if a save landed mid-flight.
let classResultsEpoch = 0;

/* ---- Result-save resilience -------------------------------------------
   Saves are subject-delta payloads, so re-sending them is idempotent:
   transport failures (dropped connection, timeout, 5xx from a cold/waking
   backend) are retried with backoff, and payloads that still fail are
   persisted to a localStorage queue flushed on reconnect. 4xx validation
   responses are never retried. */
type BulkResultItem = { student: string; marks?: Record<string, number | null>; attendance?: { days: number; present: number } | null; comment?: string };
type BulkResultResponse = { saved: string[]; skipped: string[]; failed: { student: string; error: string }[] };
interface PendingResultEntry { term: string; session?: string; items: BulkResultItem[] }

const PENDING_QUEUE_KEY = 'alrawa-pending-result-saves-v1';

function loadPendingQueue(): PendingResultEntry[] {
  try {
    const raw = JSON.parse(localStorage.getItem(PENDING_QUEUE_KEY) || '[]');
    return Array.isArray(raw) ? raw : [];
  } catch { return []; }
}

function storePendingQueue(q: PendingResultEntry[]) {
  try {
    if (q.length) localStorage.setItem(PENDING_QUEUE_KEY, JSON.stringify(q));
    else localStorage.removeItem(PENDING_QUEUE_KEY);
  } catch { /* private mode / quota — drafts still protect the page */ }
}

function enqueuePendingResultSave(term: string, session: string | undefined, items: BulkResultItem[]) {
  if (!items.length) return;
  const q = loadPendingQueue();
  for (const item of items) {
    let entry = q.find((e) => String(e.term) === String(term) && (e.session || '') === (session || ''));
    if (!entry) { entry = { term, session, items: [] }; q.push(entry); }
    const existing = entry.items.find((i) => i.student === item.student);
    if (existing) {
      if (item.marks) existing.marks = { ...(existing.marks || {}), ...item.marks };
      if ('attendance' in item) existing.attendance = item.attendance;
      if ('comment' in item) existing.comment = item.comment;
    } else {
      entry.items.push({ ...item });
    }
  }
  storePendingQueue(q);
}

function isTransportError(e: any): boolean {
  const st = e?.response?.status;
  if (st === undefined || st === null) return true;
  return st === 429 || st >= 500;
}

async function retryTransport<T>(fn: () => Promise<T>, attempts = 4): Promise<T> {
  let lastErr: any;
  for (let i = 0; i < attempts; i++) {
    try { return await fn(); } catch (e: any) {
      lastErr = e;
      if (!isTransportError(e) || i === attempts - 1) throw e;
      await new Promise((r) => setTimeout(r, [1000, 3000, 8000][i] || 8000));
    }
  }
  throw lastErr;
}

async function sendBulkChunk(term: string, items: BulkResultItem[], session?: string): Promise<BulkResultResponse> {
  const res = await retryTransport(() => api.post('/results/bulk/', { term, session, items }));
  return res.data;
}

const BULK_CHUNK_SIZE = 20;

async function sendBulkChunked(term: string, items: BulkResultItem[], session: string | undefined, enqueueOnFail: boolean): Promise<BulkResultResponse> {
  const saved: string[] = [], skipped: string[] = [], failed: { student: string; error: string }[] = [];
  for (let i = 0; i < items.length; i += BULK_CHUNK_SIZE) {
    const chunk = items.slice(i, i + BULK_CHUNK_SIZE);
    try {
      const r = await sendBulkChunk(term, chunk, session);
      saved.push(...(r.saved || []));
      skipped.push(...(r.skipped || []));
      failed.push(...(r.failed || []));
    } catch {
      if (enqueueOnFail) enqueuePendingResultSave(term, session, chunk);
      for (const it of chunk) failed.push({ student: it.student, error: 'Network error — queued for retry when connection returns' });
    }
  }
  return { saved, skipped, failed };
}

let flushingPending: Promise<number> | null = null;
export async function flushPendingResultSaves(): Promise<number> {
  if (flushingPending) return flushingPending;
  flushingPending = (async () => {
    const q = loadPendingQueue();
    if (!q.length) return 0;
    let flushed = 0;
    const remaining: PendingResultEntry[] = [];
    for (const entry of q) {
      const r = await sendBulkChunked(entry.term, entry.items, entry.session, false);
      const failedIds = new Set((r.failed || []).map((f) => String(f.student)));
      const remainingItems = entry.items.filter((it) => failedIds.has(it.student));
      flushed += entry.items.length - remainingItems.length;
      if (remainingItems.length) remaining.push({ ...entry, items: remainingItems });
    }
    storePendingQueue(remaining);
    return flushed;
  })().finally(() => { flushingPending = null; });
  return flushingPending;
}

if (typeof window !== 'undefined') {
  window.addEventListener('online', () => { flushPendingResultSaves().catch(() => {}); });
}

interface SchoolState {
  classes: SchoolClass[];
  students: Student[];
  teachers: Teacher[];
  staff: Staff[];
  books: Book[];
  subjects: Subject[];
  transactions: Transaction[];
  balances: Record<string, number>;
  settings: SchoolSettings;
  feeSchedules: FeeSchedule[];
  openingBalances: Record<string, number>;
  openingBalancesHistory: OpeningBalanceHistory[];
  studentTotal: number;
  teacherTotal: number;
  staffTotal: number;
  bookTotal: number;
  bookPage: number;
  transactionTotal: number;
  transactionPage: number;
  transactionTotalPages: number;
  lastFetched: number | null;
  _fetchedAt: Record<string, number>;
  loading: Record<string, boolean>;
  loadError: Record<string, boolean>;

  fetchDashboardCounts: () => Promise<void>;
  fetchBootstrap: (force?: boolean) => Promise<void>;
  fetchClasses: (force?: boolean) => Promise<void>;
  fetchStudents: (params?: Record<string, string>, force?: boolean) => Promise<void>;
  fetchTeachers: (params?: Record<string, string>, force?: boolean) => Promise<void>;
  fetchStaff: (params?: Record<string, string>, force?: boolean) => Promise<void>;
  fetchBooks: (params?: Record<string, string>, force?: boolean) => Promise<void>;
  setBookPage: (page: number) => void;
  fetchSubjects: (classId: string) => Promise<void>;
  fetchFinance: (force?: boolean) => Promise<void>;
  fetchTransactions: (params?: Record<string, string>) => Promise<void>;
  dashboardSummary: { totalIncome: number; totalDepositedToBank: number; depositRemaining: number; totalExpense?: number; net?: number; totals?: { income: number; expense: number }; fiscalYear?: number | string; voids?: { count: number; amount: number }; refunds?: { count: number; amount: number } };
  fetchDashboardSummary: (fiscalYear?: string, force?: boolean) => Promise<void>;
  fetchFeeSchedules: (force?: boolean) => Promise<void>;
  fetchOpeningBalances: (year?: string) => Promise<void>;
  setOpeningBalances: (year: string, balances: Record<string, number>) => Promise<void>;
  fetchOpeningBalanceHistory: (year?: string) => Promise<void>;
  revertOpeningBalance: (historyId: string) => Promise<void>;
  fetchSettings: () => Promise<void>;
  updateSettings: (data: Partial<SchoolSettings>) => Promise<void>;

  createClass: (name: string) => Promise<SchoolClass>;
  deleteClass: (id: string) => Promise<void>;
  reorderClasses: (orderedIds: string[]) => Promise<void>;

  createSubject: (classId: string, name: string, fullMarks: number) => Promise<Subject>;
  updateSubject: (id: string, data: Partial<Subject>) => Promise<void>;
  deleteSubject: (id: string) => Promise<void>;

  saveStudentResult: (studentId: string, term: string, marks: Record<string, number | null>, attendance?: { days: number; present: number } | null, comment?: string, session?: string, existingRow?: any) => Promise<void>;
  saveBulkResults: (term: string, items: { student: string; marks?: Record<string, number | null>; attendance?: { days: number; present: number } | null; comment?: string }[], session?: string) => Promise<{ saved: string[]; skipped: string[]; failed: { student: string; error: string }[] }>;
  studentResultsCache: Record<string, { data: Result[]; ts: number }>;
  getStudentResults: (studentId: string, session?: string) => Promise<Result[]>;

  academicYears: AcademicYear[];
  fetchAcademicYears: (force?: boolean) => Promise<void>;
  serviceTypes: ServiceType[];
  fetchServiceTypes: (force?: boolean) => Promise<void>;
  classResults: Record<string, Result[]>;
  fetchClassResults: (classId: string, session: string, term?: string) => Promise<void>;
  resultLocks: any[];
  fetchResultLocks: (session: string) => Promise<void>;
  lockResults: (classId: string, session: string, term: string) => Promise<void>;
  unlockResults: (lockId: string) => Promise<void>;
  expenseCategories: string[];
  fetchExpenseCategories: () => Promise<void>;
  invalidateCache: (key: string) => void;
  invalidatePattern: (prefix: string) => void;

  fetchTodayQuiz: () => Promise<any>;
  fetchTodayRiddle: () => Promise<any>;
  fetchTodayTips: () => Promise<any[]>;
  fetchActiveChallenge: () => Promise<any[]>;
  fetchMyStreak: () => Promise<any>;
  fetchMoodHistory: (days?: number) => Promise<any[]>;
  fetchLessonPlans: (dateStr?: string) => Promise<any[]>;
}

export const useSchoolStore = create<SchoolState>((set, get) => ({
  classes: [],
  students: [],
  teachers: [],
  staff: [],
  books: [],
  subjects: [],
  transactions: [],
  balances: Object.fromEntries(ACCOUNT_IDS.map(id => [id, 0])),
  settings: { school_name: 'AL RAWA English School', address: '', phone: '', email: '', website: '' },
  feeSchedules: [],
  openingBalances: Object.fromEntries(ACCOUNT_IDS.map(id => [id, 0])),
  openingBalancesHistory: [],
  studentTotal: 0,
  teacherTotal: 0,
  staffTotal: 0,
  bookTotal: 0,
  bookPage: 1,
  transactionTotal: 0,
  transactionPage: 1,
  transactionTotalPages: 1,
  lastFetched: null,
  _fetchedAt: {},
  academicYears: [],
  serviceTypes: [],
  classResults: {},
  resultLocks: [],
  studentResultsCache: {},
  expenseCategories: [],
  dashboardSummary: { totalIncome: 0, totalDepositedToBank: 0, depositRemaining: 0 },
  loading: {},
  loadError: {},

  invalidateCache: (key) => set((s) => ({ _fetchedAt: { ...s._fetchedAt, [key]: 0 } })),
  invalidatePattern: (prefix) => set((s) => {
    const next = { ...s._fetchedAt };
    for (const k of Object.keys(next)) {
      if (k.startsWith(prefix)) next[k] = 0;
    }
    return { _fetchedAt: next };
  }),

  fetchDashboardCounts: async () => {
    const key = 'dashboardCounts';
    const now = Date.now();
    if (now - (get()._fetchedAt[key] || 0) < CACHE_TTL) return;
    try {
      const res = await dedupedFetch(key, () => api.get('/dashboard-summary/'));
      set((s) => ({
        studentTotal: res.data.studentCount,
        teacherTotal: res.data.teacherCount,
        staffTotal: res.data.staffCount,
        bookTotal: res.data.bookCount,
        _fetchedAt: { ...s._fetchedAt, [key]: Date.now() },
      }));
    } catch (e) { if (import.meta.env.DEV) console.warn("[store] fetchDashboardCounts failed", e); }
  },

  // One-shot bootstrap: counts + classes + academic years + settings +
  // expense categories in a SINGLE request (was: dashboard-summary +
  // classes + academic-years + settings + categories = 5). Populates the
  // same _fetchedAt keys so later lazy fetches hit cache instead of
  // re-firing. Falls back to the legacy two fetches if the endpoint is
  // unavailable, so Dashboard still renders during backend rollout.
  fetchBootstrap: async (force?: boolean) => {
    const key = 'bootstrap';
    const now = Date.now();
    if (!force && now - (get()._fetchedAt[key] || 0) < CACHE_TTL) return;
    try {
      const res = await dedupedFetch(key, () => api.get('/bootstrap/'));
      const d = res.data || {};
      const stamp = Date.now();
      set((s) => {
        const patch: Record<string, any> = {
          _fetchedAt: {
            ...s._fetchedAt,
            [key]: stamp,
            dashboardCounts: stamp,
            academicYears: stamp,
            settings: stamp,
            expenseCategories: stamp,
          },
        };
        if (d.counts && typeof d.counts === 'object') {
          patch.studentTotal = d.counts.students ?? s.studentTotal;
          patch.teacherTotal = d.counts.teachers ?? s.teacherTotal;
          patch.staffTotal = d.counts.staff ?? s.staffTotal;
          patch.bookTotal = d.counts.books ?? s.bookTotal;
        }
        if (Array.isArray(d.classes)) patch.classes = d.classes;
        if (Array.isArray(d.academicYears)) patch.academicYears = d.academicYears;
        if (d.settings && typeof d.settings === 'object') {
          patch.settings = { ...s.settings, ...d.settings };
        }
        if (Array.isArray(d.expenseCategories)) {
          const names = d.expenseCategories
            .map((c: any) => (typeof c === 'string' ? c : c?.name))
            .filter(Boolean);
          patch.expenseCategories = names;
        }
        return patch;
      });
    } catch (e) {
      if (import.meta.env.DEV) console.warn('[store] fetchBootstrap failed, falling back', e);
      await Promise.all([get().fetchDashboardCounts(), get().fetchClasses()]);
      set((s) => ({ _fetchedAt: { ...s._fetchedAt, [key]: Date.now() } }));
    }
  },

  fetchClasses: async (force) => {
    const key = 'classes';
    const now = Date.now();
    if (!force && now - (get()._fetchedAt[key] || 0) < CACHE_TTL && get().classes.length > 0) return;
    set((s) => ({ loading: { ...s.loading, classes: true }, loadError: { ...s.loadError, classes: false } }));
    try {
      const res = await dedupedFetch(key, () => api.get('/classes/'));
      set((s) => ({ classes: res.data.results || res.data.data || res.data, lastFetched: Date.now(), _fetchedAt: { ...s._fetchedAt, [key]: Date.now() } }));
    } catch (e) {
      if (import.meta.env.DEV) console.warn("[store]", e);
      set((s) => ({ loadError: { ...s.loadError, classes: true } }));
    }
    finally { set((s) => ({ loading: { ...s.loading, classes: false } })); }
  },
  fetchStudents: async (params, force) => {
    const hasParams = !!params && Object.keys(params).length > 0;
    const now = Date.now();
    if (!force && !hasParams && get().students.length > 0 && now - (get()._fetchedAt['students'] || 0) < CACHE_TTL) return;
    // Per-class filtered fetches are keyed by params and honored against
    // TTL, so switching classes back and forth within a minute reuses the
    // merged global array instead of refetching.
    const paramKey = hasParams ? `students_${JSON.stringify(params)}` : 'students';
    if (!force && hasParams && now - (get()._fetchedAt[paramKey] || 0) < CACHE_TTL) return;
    set((s) => ({ loading: { ...s.loading, students: true } }));
    try {
      const res = await api.get('/students/', { params: { limit: '2000', ...params } });
      const raw = res.data.results || res.data.data || res.data;
      const normalized = Array.isArray(raw) ? raw.map((s: any) => ({
              ...s,
              // Every consumer (class filter, edit-prefill) treats `student.class`
              // as the class NAME. The serializer exposes the name via `className`;
              // `schoolClass` is the UUID. Prefer the name so `s.class === activeClass`
              // matches. (Removing `schoolClass` here fixed students not showing in
              // the ID Card section.)
              class: s.className || s.schoolClass || s.class,
            })) : [];
      if (hasParams) {
        // Merge into the global array (upsert by id) — a class-filtered
        // fetch must NOT replace (clobber) the global list, or every other
        // class filter re-renders empty and the dashboard total is lost.
        const byId = new Map(get().students.map((s: any) => [String(s.id), s]));
        for (const s of normalized) byId.set(String((s as any).id), s);
        set((s) => ({
          students: [...byId.values()],
          lastFetched: Date.now(),
          _fetchedAt: { ...s._fetchedAt, [paramKey]: Date.now() },
        }));
        return;
      }
      set((s) => ({
        students: normalized,
        // Only an UNFILTERED fetch (no params) reflects the school-wide total.
        // Class-filtered fetches (e.g. visiting a class in the ID Card section)
        // must NOT clobber the dashboard's global studentTotal with a
        // single-class count.
        studentTotal: res.data.count ?? res.data.total ?? 0,
        lastFetched: Date.now(),
        _fetchedAt: { ...s._fetchedAt, students: Date.now() },
      }));
    } catch (e) { if (import.meta.env.DEV) console.warn("[store]", e); }
    finally { set((s) => ({ loading: { ...s.loading, students: false } })); }
  },
  fetchTeachers: async (params, force) => {
    const hasParams = !!params && Object.keys(params).length > 0;
    if (!force && !hasParams && get().teachers.length > 0 && Date.now() - (get()._fetchedAt['teachers'] || 0) < CACHE_TTL) return;
    set((s) => ({ loading: { ...s.loading, teachers: true }, loadError: { ...s.loadError, teachers: false } }));
    try {
      const res = await api.get('/teachers/', { params: { limit: '2000', ...params } });
      set((s) => ({
        teachers: res.data.results || res.data.data || res.data,
        teacherTotal: res.data.count ?? res.data.total ?? 0,
        lastFetched: Date.now(),
        ...(!hasParams ? { _fetchedAt: { ...s._fetchedAt, teachers: Date.now() } } : {})
      }));
    } catch (e) {
      if (import.meta.env.DEV) console.warn("[store]", e);
      set((s) => ({ loadError: { ...s.loadError, teachers: true } }));
    }
    finally { set((s) => ({ loading: { ...s.loading, teachers: false } })); }
  },
  fetchStaff: async (params, force) => {
    const hasParams = !!params && Object.keys(params).length > 0;
    if (!force && !hasParams && get().staff.length > 0 && Date.now() - (get()._fetchedAt['staff'] || 0) < CACHE_TTL) return;
    set((s) => ({ loading: { ...s.loading, staff: true } }));
    try {
      const res = await api.get('/staff/', { params: { limit: '2000', ...params } });
      set((s) => ({
        staff: res.data.results || res.data.data || res.data,
        staffTotal: res.data.count ?? res.data.total ?? 0,
        lastFetched: Date.now(),
        ...(!hasParams ? { _fetchedAt: { ...s._fetchedAt, staff: Date.now() } } : {})
      }));
    } catch (e) { if (import.meta.env.DEV) console.warn("[store]", e); }
    finally { set((s) => ({ loading: { ...s.loading, staff: false } })); }
  },
  fetchBooks: async (params, force) => {
    const page = get().bookPage;
    const hasParams = !!params && Object.keys(params).length > 0;
    if (!force && !hasParams && get().books.length > 0 && Date.now() - (get()._fetchedAt['books'] || 0) < CACHE_TTL) return;
    set((s) => ({ loading: { ...s.loading, books: true } }));
    try {
      // DRF paginates at 50/page — accumulate ALL pages so every class's
      // books appear in the table (otherwise later classes silently drop).
      let offset = (page - 1) * 50;
      let all: any[] = [];
      let total = 0;
      let next: string | null = 'https://placeholder';
      while (next !== null) {
        const res = await api.get('/books/', { params: { offset: String(offset), limit: '50', ...params } });
        const results: any[] = res.data.results || res.data.data || res.data;
        all = all.concat(results);
        total = res.data.count ?? res.data.total ?? total;
        // DRF LimitOffsetPagination: res.data.next is a full URL or null.
        next = res.data.next ?? null;
        offset += 50;
      }
      set((s) => ({ books: all, bookTotal: total, lastFetched: Date.now(), ...(!hasParams ? { _fetchedAt: { ...s._fetchedAt, books: Date.now() } } : {}) }));
    } catch (e) { if (import.meta.env.DEV) console.warn("[store]", e); }
    finally { set((s) => ({ loading: { ...s.loading, books: false } })); }
  },
  setBookPage: (page: number) => {
    set({ bookPage: page });
    get().fetchBooks(undefined, true);
  },
  fetchSubjects: async (classId: string) => {
    const key = `subjects_${classId}`;
    const now = Date.now();
    if (get().subjects.length > 0 && get().subjects[0]?.classId === classId && now - (get()._fetchedAt[key] || 0) < CACHE_TTL) return;
    try {
      const res = await dedupedFetch(key, () => api.get(`/classes/${classId}/subjects/`));
      set((s) => ({ subjects: res.data.results || res.data.data || res.data, _fetchedAt: { ...s._fetchedAt, [key]: Date.now() } }));
    } catch (e) { if (import.meta.env.DEV) console.warn("[store]", e); }
  },
  fetchFinance: async (force?: boolean) => {
    const key = 'finance';
    const now = Date.now();
    if (!force && now - (get()._fetchedAt[key] || 0) < CACHE_TTL) return;
    set((s) => ({ loading: { ...s.loading, finance: true } }));
    try { const res = await dedupedFetch(key, () => api.get('/finance/balances/')); set((s) => ({ balances: res.data, _fetchedAt: { ...s._fetchedAt, [key]: Date.now() } })); } catch (e) { if (import.meta.env.DEV) console.warn("[store]", e); }
    finally { set((s) => ({ loading: { ...s.loading, finance: false } })); }
  },
  fetchTransactions: async (params?: Record<string, string>) => {
    const key = 'transactions';
    const hasParams = Boolean(params && Object.keys(params).length > 0);
    const now = Date.now();
    if (!hasParams && now - (get()._fetchedAt[key] || 0) < CACHE_TTL) return;
    set((s) => ({ loading: { ...s.loading, transactions: true } }));
    try {
      // DRF paginates at 50/page — accumulate ALL pages: income/expense/
      // audit totals are computed client-side from this array (same
      // truncation bug as books had).
      let offset = 0;
      let all: any[] = [];
      let total = 0;
      let next: string | null = 'https://placeholder';
      while (next !== null) {
        const res = await api.get('/finance/transactions/', { params: { offset: String(offset), limit: '50', ...params } });
        if (Array.isArray(res.data)) {
          all = res.data;
          total = res.data.length;
          next = null;
        } else if (res.data?.data) {
          all = res.data.data;
          total = res.data.total ?? all.length;
          set({ transactionTotal: total, transactionPage: res.data.page ?? 1, transactionTotalPages: res.data.totalPages ?? 1 });
          next = null;
        } else {
          const results: any[] = res.data.results || res.data || [];
          all = all.concat(results);
          total = res.data.count ?? total;
          // DRF LimitOffsetPagination: res.data.next is a full URL or null.
          next = res.data.next ?? null;
          offset += 50;
        }
      }
      set((s) => ({
        transactions: all,
        transactionTotal: total || all.length,
        ...(!hasParams ? { _fetchedAt: { ...s._fetchedAt, [key]: Date.now() } } : {}),
      }));
    } catch (e) { if (import.meta.env.DEV) console.warn("[store]", e); }
    finally { set((s) => ({ loading: { ...s.loading, transactions: false } })); }
  },

  fetchDashboardSummary: async (fiscalYear?: string, force?: boolean) => {
    const key = `dashboardSummary_${fiscalYear || ''}`;
    const now = Date.now();
    if (!force && now - (get()._fetchedAt[key] || 0) < CACHE_TTL) return;
    try {
      const res = await dedupedFetch(key, () => api.get('/finance/dashboard-summary/', { params: { fiscalYear } }));
      set((s) => ({ dashboardSummary: res.data, _fetchedAt: { ...s._fetchedAt, [key]: Date.now() } }));
    } catch (e) { if (import.meta.env.DEV) console.warn("[store]", e); }
  },

  fetchFeeSchedules: async (force?: boolean) => {
    const key = 'feeSchedules';
    const now = Date.now();
    if (!force && now - (get()._fetchedAt[key] || 0) < CACHE_TTL) return;
    try { const res = await dedupedFetch(key, () => api.get('/finance/fee-schedules/')); set((s) => ({ feeSchedules: (res.data?.results || res.data || []), _fetchedAt: { ...s._fetchedAt, [key]: Date.now() } })); } catch (e) { if (import.meta.env.DEV) console.warn("[store]", e); }
  },
  fetchOpeningBalances: async (year) => {
    const key = `openingBalances_${year || ''}`;
    const now = Date.now();
    if (now - (get()._fetchedAt[key] || 0) < CACHE_TTL) return;
    try {
      const res = await dedupedFetch(key, () => api.get('/finance/opening-balances/', { params: year ? { fiscal_year: year } : undefined }));
      // Normalize the record list into the account->amount map the modal reads.
      const rows = res.data.results || res.data.data || res.data;
      if (Array.isArray(rows)) {
        const map: Record<string, number> = {};
        ACCOUNT_IDS.forEach(id => { map[id] = 0; });
        rows.forEach((r: any) => { const name = r.account?.name || r.account; if (name) map[name] = Number(r.amount) || 0; });
        set((s) => ({ openingBalances: map, _fetchedAt: { ...s._fetchedAt, [key]: Date.now() } }));
      } else {
        set((s) => ({ openingBalances: rows, _fetchedAt: { ...s._fetchedAt, [key]: Date.now() } }));
      }
    } catch (e) { if (import.meta.env.DEV) console.warn("[store]", e); }
  },

  setOpeningBalances: async (year, balances) => {
    const res = await api.post('/finance/opening-balances/bulk/', { fiscal_year: year, balances });
    const key = `openingBalances_${year || ''}`;
    set((s) => ({ _fetchedAt: { ...s._fetchedAt, [key]: 0 } }));
    await get().fetchOpeningBalances(year);
    return res.data;
  },
  fetchOpeningBalanceHistory: async (year) => {
    const key = `openingBalanceHistory_${year || ''}`;
    const now = Date.now();
    if (now - (get()._fetchedAt[key] || 0) < CACHE_TTL) return;
    try {
      const res = await dedupedFetch(key, () => api.get('/finance/opening-balances/history/', { params: year ? { fiscal_year: year } : undefined }));
      set((s) => ({ openingBalancesHistory: res.data.results || res.data.data || res.data, _fetchedAt: { ...s._fetchedAt, [key]: Date.now() } }));
    } catch (e) { if (import.meta.env.DEV) console.warn("[store]", e); }
  },
  revertOpeningBalance: async (historyId) => {
    await api.post(`/finance/opening-balances/revert/${historyId}/`);
    set((s) => {
      const newFetchedAt = { ...s._fetchedAt };
      for (const key of Object.keys(newFetchedAt)) {
        if (key.startsWith('openingBalances_') || key.startsWith('openingBalanceHistory_')) {
          newFetchedAt[key] = 0;
        }
      }
      return { _fetchedAt: newFetchedAt };
    });
    await get().fetchOpeningBalances();
    await get().fetchOpeningBalanceHistory();
  },

  fetchSettings: async () => {
    const key = 'settings';
    const now = Date.now();
    if (now - (get()._fetchedAt[key] || 0) < CACHE_TTL) return;
    try { const res = await dedupedFetch(key, () => api.get('/settings/')); set((s) => ({ settings: res.data, _fetchedAt: { ...s._fetchedAt, [key]: Date.now() } })); } catch (e) { if (import.meta.env.DEV) console.warn("[store]", e); }
  },
  updateSettings: async (data) => {
    const res = await api.put('/settings/', data);
    set((s) => ({ settings: res.data, _fetchedAt: { ...s._fetchedAt, settings: Date.now() } }));
  },

  createClass: async (name: string) => {
    const res = await api.post('/classes/', { name });
    await get().fetchClasses(true);
    return res.data;
  },
  deleteClass: async (id: string) => {
    await api.delete(`/classes/${id}/`);
    await get().fetchClasses(true);
  },
  reorderClasses: async (orderedIds: string[]) => {
    await api.post('/classes/reorder/', { order: orderedIds });
    await get().fetchClasses(true);
  },

  createSubject: async (classId: string, name: string, fullMarks: number) => {
    const res = await api.post(`/classes/${classId}/subjects/`, { name, fullMarks });
    set((s) => ({ _fetchedAt: { ...s._fetchedAt, [`subjects_${classId}`]: 0 } }));
    await get().fetchSubjects(classId);
    return res.data;
  },
  updateSubject: async (id: string, data: Partial<Subject>) => {
    await api.put(`/subjects/${id}/`, data);
    const currentSubjects = get().subjects;
    const updated = currentSubjects.find((s) => s.id === id);
    if (updated) {
      set((s) => ({ _fetchedAt: { ...s._fetchedAt, [`subjects_${updated.classId}`]: 0 } }));
      await get().fetchSubjects(updated.classId);
    }
  },
  deleteSubject: async (id: string) => {
    const currentSubjects = get().subjects;
    const deleted = currentSubjects.find((s) => s.id === id);
    await api.delete(`/subjects/${id}/`);
    if (deleted) {
      set((s) => ({ _fetchedAt: { ...s._fetchedAt, [`subjects_${deleted.classId}`]: 0 } }));
      await get().fetchSubjects(deleted.classId);
    }
  },

  fetchAcademicYears: async (force?: boolean) => {
    const key = 'academicYears';
    const now = Date.now();
    if (!force && get().academicYears.length > 0 && now - (get()._fetchedAt[key] || 0) < CACHE_TTL) return;
    set((s) => ({ loading: { ...s.loading, academicYears: true } }));
    try {
      const res = await dedupedFetch(key, () => api.get('/academic-years/'));
      set((s) => ({ academicYears: res.data.results || res.data.data || res.data, _fetchedAt: { ...s._fetchedAt, [key]: Date.now() } }));
    } catch (e) { if (import.meta.env.DEV) console.warn("[store]", e); }
    finally { set((s) => ({ loading: { ...s.loading, academicYears: false } })); }
  },
  fetchServiceTypes: async (force?: boolean) => {
    const key = 'serviceTypes';
    const now = Date.now();
    if (!force && get().serviceTypes.length > 0 && now - (get()._fetchedAt[key] || 0) < CACHE_TTL) return;
    try {
      const res = await dedupedFetch(key, () => api.get('/service-types/'));
      set((s) => ({ serviceTypes: res.data.results || res.data.data || res.data, _fetchedAt: { ...s._fetchedAt, [key]: Date.now() } }));
    } catch (e) { if (import.meta.env.DEV) console.warn("[store]", e); }
  },
  fetchClassResults: async (classId: string, session: string, term?: string) => {
    const cacheKey = `${classId}-${session}${term ? '-' + term : ''}`;
    const key = `classResults_${cacheKey}`;
    const now = Date.now();
    if (get().classResults[cacheKey] && now - (get()._fetchedAt[key] || 0) < CACHE_TTL) return;
    // Generation guard: a save that lands while this fetch is in flight
    // makes the response a pre-save snapshot — discarding it protects both
    // the store and components that already merged the saved values locally.
    const epoch = classResultsEpoch;
    set((s) => ({ loading: { ...s.loading, classResults: true } }));
    try {
      const params: Record<string, string> = { session };
      if (term) params.term = term;
      const res = await dedupedFetch(key, () => api.get(`/classes/${classId}/results/`, { params }));
      if (epoch !== classResultsEpoch) return;
      set((s) => ({ classResults: { ...s.classResults, [cacheKey]: res.data.results || res.data.data || res.data }, _fetchedAt: { ...s._fetchedAt, [key]: Date.now() } }));
    } catch (e) { if (import.meta.env.DEV) console.warn("[store]", e); }
    finally { set((s) => ({ loading: { ...s.loading, classResults: false } })); }
  },
  // C3 finalize switch: lock rows readable by all result viewers; only
  // admins create/delete (backend enforces results:admin).
  fetchResultLocks: async (session: string) => {
    const key = `resultLocks_${session}`;
    const now = Date.now();
    if (now - (get()._fetchedAt[key] || 0) < CACHE_TTL) return;
    try {
      const res = await dedupedFetch(key, () => api.get('/result-locks/', { params: { session } }));
      set((s) => ({ resultLocks: res.data.results || res.data.data || res.data, _fetchedAt: { ...s._fetchedAt, [key]: Date.now() } }));
    } catch (e) { if (import.meta.env.DEV) console.warn("[store]", e); }
  },
  lockResults: async (classId: string, session: string, term: string) => {
    await api.post('/result-locks/', { school_class: classId, session, term });
    set((s) => ({ _fetchedAt: { ...s._fetchedAt, [`resultLocks_${session}`]: 0 } }));
    await get().fetchResultLocks(session);
  },
  unlockResults: async (lockId: string) => {
    await api.delete(`/result-locks/${lockId}/`);
    set((s) => {
      const fetchedAt = { ...s._fetchedAt };
      for (const key of Object.keys(fetchedAt)) {
        if (key.startsWith('resultLocks_')) fetchedAt[key] = 0;
      }
      return { _fetchedAt: fetchedAt };
    });
  },
  fetchExpenseCategories: async () => {
    const key = 'expenseCategories';
    const now = Date.now();
    if (get().expenseCategories.length > 0 && now - (get()._fetchedAt[key] || 0) < CACHE_TTL) return;
    set((s) => ({ loading: { ...s.loading, expenseCategories: true } }));
    try { const res = await dedupedFetch(key, () => api.get('/categories/?type=EXPENSE')); set((s) => ({ expenseCategories: (res.data?.results || res.data || []).map((c: { name: string }) => c.name), _fetchedAt: { ...s._fetchedAt, [key]: Date.now() } })); } catch (e) { if (import.meta.env.DEV) console.warn("[store]", e); }
    finally { set((s) => ({ loading: { ...s.loading, expenseCategories: false } })); }
  },

  saveStudentResult: async (studentId: string, term: string, marks: Record<string, number | null>, attendance?: { days: number; present: number } | null, comment?: string, session?: string, existingRow?: any) => {
    // Delta protocol: send ONLY what the caller provides. The backend PATCH
    // atomically merges marks (missing key = keep, explicit null = delete),
    // so re-adding the page's stale snapshot here would overwrite a
    // colleague's concurrent save of a different subject — the exact
    // "numbers not saved though it said Saved" bug. attendance/comment are
    // likewise sent only when the caller explicitly provides them.
    let existing: any = (existingRow && String(existingRow.term) === String(term)) ? existingRow : null;
    const payload: any = { term, marks: marks || {}, session };
    if (attendance !== undefined) payload.attendance = attendance;
    if (comment !== undefined) payload.comment = comment;

    // Upsert: Result has UniqueConstraint(student, term, session). The
    // server now merges duplicates on POST (200), but older responses may
    // still 400 with "unique set" — fall back to GET + PATCH for those.
    // Transport failures retry with backoff, then queue for auto-flush.
    const pendingItem: BulkResultItem = { student: studentId, marks: marks || {} };
    if (attendance !== undefined) pendingItem.attendance = attendance;
    if (comment !== undefined) pendingItem.comment = comment;
    try {
      await retryTransport(() => api.post(`/students/${studentId}/results/`, payload));
    } catch (e: any) {
      const errs = e?.response?.data?.non_field_errors;
      const isDup = e?.response?.status === 400 && Array.isArray(errs) && errs.some((m: string) => String(m).includes('unique set'));
      if (!isDup) {
        if (isTransportError(e)) enqueuePendingResultSave(term, session, [pendingItem]);
        throw e;
      }
      if (!existing) {
        try {
          const ex = await retryTransport(() => api.get(`/students/${studentId}/results/`, { params: session ? { session } : {} }));
          const rows = ex.data.results || ex.data.data || ex.data || [];
          existing = rows.find((r: any) => String(r.term) === String(term)) || null;
        } catch (ge: any) {
          if (isTransportError(ge)) enqueuePendingResultSave(term, session, [pendingItem]);
          throw ge;
        }
      }
      if (!existing) throw e;
      try {
        await retryTransport(() => api.patch(`/results/${existing.id}/`, payload));
      } catch (pe: any) {
        if (isTransportError(pe)) enqueuePendingResultSave(term, session, [pendingItem]);
        throw pe;
      }
    }
    classResultsEpoch++;
    set((s) => {
      const next = { ...s.studentResultsCache };
      for (const key of Object.keys(next)) {
        if (key.startsWith(studentId)) delete next[key];
      }
      const fetchedAt = { ...s._fetchedAt };
      for (const key of Object.keys(fetchedAt)) {
        if (key.startsWith('classResults')) fetchedAt[key] = 0;
      }
      return { studentResultsCache: next, _fetchedAt: fetchedAt };
    });
  },
  // Bulk grid save: ONE request for the whole class (POST /results/bulk/).
  // The old per-student loop fired 60+ rapid requests per save — the pattern
  // that trips edge firewalls into IP bans. Partial success by design: the
  // server returns per-student failed[] and the caller names them.
  saveBulkResults: async (term, items, session) => {
    // Chunked + retried + queued on transport failure (see helpers above).
    // Small grids still send exactly one request.
    const data = await sendBulkChunked(term, items, session, true);
    classResultsEpoch++;
    set((s) => {
      const next = { ...s.studentResultsCache };
      for (const item of items) {
        for (const key of Object.keys(next)) {
          if (key.startsWith(item.student)) delete next[key];
        }
      }
      const fetchedAt = { ...s._fetchedAt };
      for (const key of Object.keys(fetchedAt)) {
        if (key.startsWith('classResults')) fetchedAt[key] = 0;
      }
      return { studentResultsCache: next, _fetchedAt: fetchedAt };
    });
    return data;
  },
  getStudentResults: async (studentId: string, session?: string) => {
    const key = `${studentId}${session ? '-' + session : ''}`;
    const cached = get().studentResultsCache[key];
    if (cached && Date.now() - cached.ts < 30000) return cached.data;
    const params = session ? { session } : {};
    const res = await api.get(`/students/${studentId}/results/`, { params });
    const data = res.data.results || res.data.data || res.data;
    set((s) => ({ studentResultsCache: { ...s.studentResultsCache, [key]: { data, ts: Date.now() } } }));
    return data;
  },

  fetchTodayQuiz: async () => {
    try {
      const res = await dedupedFetch('todayQuiz', () => api.get('/engagement/quiz/today/'));
      return res.data;
    } catch (e) { if (import.meta.env.DEV) console.warn("[store]", e); return null; }
  },
  fetchTodayRiddle: async () => {
    try {
      const res = await dedupedFetch('todayRiddle', () => api.get('/engagement/riddle/today/'));
      return res.data;
    } catch (e) { if (import.meta.env.DEV) console.warn("[store]", e); return null; }
  },
  fetchTodayTips: async () => {
    try {
      const res = await dedupedFetch('todayTips', () => api.get('/engagement/tips/today/'));
      return res.data;
    } catch (e) { if (import.meta.env.DEV) console.warn("[store]", e); return []; }
  },
  fetchActiveChallenge: async () => {
    try {
      const res = await dedupedFetch('activeChallenge', () => api.get('/engagement/challenges/active/'));
      return res.data;
    } catch (e) { if (import.meta.env.DEV) console.warn("[store]", e); return []; }
  },
  fetchMyStreak: async () => {
    try {
      const res = await dedupedFetch('myStreak', () => api.get('/engagement/streak/me/'));
      return res.data;
    } catch (e) { if (import.meta.env.DEV) console.warn("[store]", e); return null; }
  },
  fetchMoodHistory: async (days = 30) => {
    try {
      const res = await api.get('/engagement/mood/history/', { params: { days } });
      return res.data;
    } catch (e) { if (import.meta.env.DEV) console.warn("[store]", e); return []; }
  },
  fetchLessonPlans: async (dateStr?: string) => {
    try {
      const params: any = {};
      if (dateStr) params.date = dateStr;
      const res = await api.get('/engagement/lesson-plans/', { params });
      return res.data;
    } catch (e) { if (import.meta.env.DEV) console.warn("[store]", e); return []; }
  },
}));
