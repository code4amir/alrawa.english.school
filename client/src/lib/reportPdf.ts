import { gradeFromMarks, gpaToGrade, calcYearSummary, calcTermRanks, calcYearRanks, calcAttendPct } from './grading';
import { TERM_NAMES } from './config';
import { getLogoDataUri } from './logo';

const SUBJECT_KEY_MAP: Record<string, string> = {
  'General knowledge': 'General Knowledge',
  'Religion & Quran Learning': 'Religion and Quran Learning',
  'Quran Learning': 'Religion and Quran Learning',
};

let jsPDFClass: any = null;
async function getJsPDF() {
  if (!jsPDFClass) {
    const mod = await import('jspdf');
    jsPDFClass = mod.default;
  }
  return jsPDFClass;
}

/* ------------------------------------------------------------------ */
/* Brand fonts (DM Sans / DM Serif Display, served from public/fonts) */
/* ------------------------------------------------------------------ */
const FONT_FILES = [
  { file: 'dm-sans-regular.ttf', family: 'dmsans', style: 'normal' },
  { file: 'dm-sans-bold.ttf', family: 'dmsans', style: 'bold' },
  { file: 'dm-serif.ttf', family: 'dmserif', style: 'normal' },
];
let fontDataPromise: Promise<Map<string, string> | null> | null = null;

function loadFontData(): Promise<Map<string, string> | null> {
  if (!fontDataPromise) {
    fontDataPromise = (async () => {
      try {
        const map = new Map<string, string>();
        for (const f of FONT_FILES) {
          const res = await fetch(`${import.meta.env.BASE_URL}fonts/${f.file}`, { credentials: 'omit' });
          if (!res.ok) throw new Error(`font fetch failed: ${f.file}`);
          const bytes = new Uint8Array(await res.arrayBuffer());
          let bin = '';
          for (let i = 0; i < bytes.length; i += 0x8000) {
            bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
          }
          map.set(f.file, bin);
        }
        return map;
      } catch {
        fontDataPromise = null;
        return null;
      }
    })();
  }
  return fontDataPromise;
}

export async function registerFonts(doc: any): Promise<{ sans: string; serif: string; serifStyle: string }> {
  const fallback = { sans: 'helvetica', serif: 'times', serifStyle: 'bold' };
  if (doc.__dmFontsRegistered) return { sans: 'dmsans', serif: 'dmserif', serifStyle: 'normal' };
  const data = await loadFontData();
  if (!data) return fallback;
  try {
    for (const f of FONT_FILES) {
      doc.addFileToVFS(f.file, data.get(f.file));
      doc.addFont(f.file, f.family, f.style);
    }
    doc.__dmFontsRegistered = true;
    return { sans: 'dmsans', serif: 'dmserif', serifStyle: 'normal' };
  } catch {
    return fallback;
  }
}

/* Center-cropped square photo with rounded corners (paper-colored corners
   blend into the info panel), JPEG so multi-student PDFs stay compact. */
async function photoForPdf(student: any): Promise<string | null> {
  if (!student?.hasPhoto || !student.photoUrl) return null;
  try {
    const r = await fetch(student.photoUrl, { credentials: 'omit' });
    const blob = await r.blob();
    try {
      const bmp = await createImageBitmap(blob);
      const side = Math.min(bmp.width, bmp.height);
      const out = 400;
      const radius = out * 0.12;
      const canvas = document.createElement('canvas');
      canvas.width = out; canvas.height = out;
      const ctx = canvas.getContext('2d')!;
      ctx.fillStyle = '#f5f0e8';
      ctx.fillRect(0, 0, out, out);
      ctx.beginPath();
      ctx.moveTo(radius, 0);
      ctx.lineTo(out - radius, 0); ctx.arcTo(out, 0, out, radius, radius);
      ctx.lineTo(out, out - radius); ctx.arcTo(out, out, out - radius, out, radius);
      ctx.lineTo(radius, out); ctx.arcTo(0, out, 0, out - radius, radius);
      ctx.lineTo(0, radius); ctx.arcTo(0, 0, radius, 0, radius);
      ctx.closePath();
      ctx.clip();
      const sx = Math.round((bmp.width - side) / 2);
      const sy = Math.round((bmp.height - side) / 2);
      ctx.drawImage(bmp, sx, sy, side, side, 0, 0, out, out);
      if (typeof bmp.close === 'function') bmp.close();
      return canvas.toDataURL('image/jpeg', 0.88);
    } catch {
      return await new Promise<string>((res, rej) => {
        const reader = new FileReader();
        reader.onload = () => res(reader.result as string);
        reader.onerror = () => rej(reader.error);
        reader.readAsDataURL(blob);
      });
    }
  } catch {
    console.warn('Photo fetch failed for', student.id);
    return null;
  }
}

function fitText(doc: any, text: string, maxW: number): string {
  let t = String(text ?? '');
  if (doc.getTextWidth(t) <= maxW) return t;
  while (t.length > 1 && doc.getTextWidth(t + '…') > maxW) t = t.slice(0, -1);
  return t + '…';
}

export function _pdfGradeChip(doc: any, cx: number, cy: number, grade: string, fontFamily = 'helvetica') {
  const map: Record<string, [number[], number[]]> = {
    'A+': [[209, 250, 229], [6, 95, 70]], 'A': [[220, 252, 231], [22, 101, 52]],
    'A-': [[209, 250, 229], [21, 128, 61]], 'B+': [[219, 234, 254], [30, 64, 175]],
    'B': [[239, 246, 255], [29, 78, 216]], 'B-': [[240, 249, 255], [3, 105, 161]],
    'C+': [[254, 249, 195], [133, 77, 14]], 'C': [[254, 252, 232], [161, 98, 7]],
    'D': [[255, 237, 213], [194, 65, 12]], 'F': [[254, 226, 226], [185, 28, 28]],
  };
  const [bg, fg] = (map[grade] || [[243, 244, 246], [107, 114, 128]]) as unknown as [number[], number[]];
  doc.setFillColor(...(bg as [number, number, number]));
  doc.roundedRect(cx - 6, cy - 2.3, 12, 4.6, 2.3, 2.3, 'F');
  doc.setFont(fontFamily, 'bold'); doc.setFontSize(8);
  doc.setTextColor(...(fg as [number, number, number]));
  doc.text(grade, cx, cy + 1.05, { align: 'center' });
  doc.setTextColor(26, 26, 46); doc.setFont(fontFamily, 'normal');
}

export async function downloadReportCardPDF(student: any, clsName: string, subjects: any[], allResults: any[], term: string, sharedDoc?: any) {
  const JsPDF = await getJsPDF();
  const doc = sharedDoc || new JsPDF({ format: 'a4', unit: 'mm' });
  if (sharedDoc) doc.addPage();
  const { sans: SANS, serif: SERIF, serifStyle: SERIF_STYLE } = await registerFonts(doc);

  const photoDataUri = await photoForPdf(student);
  let logoUri: string | null = null;
  try { logoUri = await getLogoDataUri(); } catch { console.warn('Logo fetch failed'); }

  /* A4 geometry (mm): 210x297, 15mm side margins, printable 12..285.
     Content (comment panel) bottom is capped at 250 so the fixed signature
     band at 266 always keeps a 16mm signing space on every card. */
  const W = 210, M = 15, CW = W - M * 2;
  const TOP = 12, SOFT_CAP = 250, SIG_Y = 266, SIG_LABEL_Y = 272;
  const NAVY = [26, 26, 46] as const;
  const RED = [185, 60, 34] as const;
  const WHITE = [255, 255, 255] as const;
  const LABEL = [99, 99, 107] as const;
  const LABEL_DARK = [85, 85, 94] as const;
  const GREEN_DARK = [6, 95, 70] as const;
  const PAPER = [245, 240, 232] as const;
  const PANEL_BG = [251, 250, 247] as const;
  const TINT = [236, 238, 242] as const;
  const BORDER = [221, 213, 195] as const;
  const HAIR = [233, 227, 211] as const;
  const ROWALT = [250, 249, 245] as const;
  const BRASS = [154, 123, 36] as const;
  const SIG_LINE = [138, 138, 146] as const;

  const isFinal = term === 'final';
  const label = isFinal ? 'Annual Result' : TERM_NAMES[term];
  const docTitle = isFinal ? 'ANNUAL REPORT CARD' : `TERM REPORT CARD — ${label.toUpperCase()}`;

  const clsStudents = (await import('../store')).useSchoolStore.getState().students.filter((s: any) => s.class === clsName);
  const ranks = isFinal ? calcYearRanks(clsStudents, subjects, allResults) : calcTermRanks(clsStudents, term, subjects, allResults);
  const rank = ranks[student.id] || '—';
  const res = allResults.find((r: any) => r.studentId === student.id && r.term === (isFinal ? '3' : term));

  /* ---- precompute row data + stats (same calculations as before) ---- */
  type TermRow = { name: string; full: number; obt: number | null; grade: string | null; gpa: number | null };
  type AnnualRow = { name: string; m1: number | null; m2: number | null; m3: number | null; avg: number | null; grade: string | null; gpa: number | null };
  let termRows: TermRow[] = [];
  let annualRows: AnnualRow[] = [];
  let totObt = 0, totFull = 0, hasF = false;
  const gpas: number[] = [];

  if (!isFinal) {
    const tm = res?.marks || {};
    termRows = subjects.map((subj: any) => {
      const canonical = SUBJECT_KEY_MAP[subj.name] || subj.name;
      const m = tm[subj.name] !== undefined ? tm[subj.name] : tm[canonical];
      const obt = (m !== undefined && m !== null) ? +m : null;
      const g = obt !== null ? gradeFromMarks(obt, subj.fullMarks) : null;
      if (g) { gpas.push(g.gpa); if (g.grade === 'F') hasF = true; totObt += obt!; totFull += subj.fullMarks; }
      return { name: subj.name, full: subj.fullMarks, obt, grade: g?.grade ?? null, gpa: g?.gpa ?? null };
    });
  } else {
    annualRows = subjects.map((subj: any) => {
      const canonical = SUBJECT_KEY_MAP[subj.name] || subj.name;
      const getM = (t: string) => {
        const r = allResults.find((x: any) => x.studentId === student.id && x.term === t);
        const v = (r?.marks?.[subj.name] !== undefined && r?.marks?.[subj.name] !== null) ? r.marks[subj.name] : r?.marks?.[canonical];
        return (v !== undefined && v !== null) ? +v : null;
      };
      const m1 = getM('1'), m2 = getM('2'), m3 = getM('3');
      const vals = [m1, m2, m3].filter(m => m !== null) as number[];
      const avg = vals.length ? vals.reduce((a, b) => a + b, 0) / vals.length : null;
      const gAvg = avg !== null ? gradeFromMarks(avg, subj.fullMarks) : null;
      return { name: subj.name, m1, m2, m3, avg, grade: gAvg?.grade ?? null, gpa: gAvg?.gpa ?? null };
    });
  }
  const rows = isFinal ? annualRows : termRows;
  const n = rows.length;
  const hasGpas = gpas.length > 0;
  const { finalGPA } = isFinal ? calcYearSummary(student.id, subjects, allResults) : { finalGPA: null as number | null };

  /* ---- column definitions (sum to exactly the 180mm content width) ---- */
  const TERM_WIDTHS = [78, 20, 26, 28, 28];
  const ANNUAL_WIDTHS = [54, 20, 20, 21, 21, 24, 20];
  const colX = (widths: number[], i: number) => M + widths.slice(0, i).reduce((a, b) => a + b, 0);
  const TERM_HEADER_H = 8, ANNUAL_HEADER_H = 11.5;
  const headerH = isFinal ? ANNUAL_HEADER_H : TERM_HEADER_H;
  const TABLE_TOP = 94, CONT_TABLE_TOP = 43;

  /* ---- post-table reserve: total strip + chips + gaps + lower panel ---- */
  const TOTAL_H = !isFinal && hasGpas ? 7.5 : 0;
  const CHIPS_H = isFinal || hasGpas ? 16 : 0;
  const postMainH = TOTAL_H + 4 + CHIPS_H + (CHIPS_H ? 4 : 0);
  const lowerMinH = isFinal ? 35 : 29;

  const rowsStartFirst = TABLE_TOP + headerH;
  const maxRowH = isFinal ? 8.5 : 9;
  const fitRowH = n > 0 ? (SOFT_CAP - lowerMinH - postMainH - rowsStartFirst) / n : maxRowH;
  const singlePage = n === 0 || fitRowH >= 6.0;
  const rowH = singlePage ? Math.min(maxRowH, fitRowH) : 8;
  const BODY_FS = rowH < 6.8 ? 8 : isFinal ? (rowH < 7.5 ? 8.5 : 9) : (rowH < 7.5 ? 8.5 : 9.5);

  /* ============================ draw helpers ============================ */
  const centered = (text: string, cx: number, y: number) => doc.text(text, cx, y, { align: 'center' });

  function drawBrandHeader() {
    if (logoUri) { try { doc.addImage(logoUri, 'JPEG', W / 2 - 7.5, TOP, 15, 15); } catch { console.warn('Logo addImage failed'); } }
    doc.setFont(SERIF, SERIF_STYLE); doc.setFontSize(20); doc.setTextColor(...NAVY);
    centered('AL RAWA English School', W / 2, TOP + 22);
    doc.setFont(SANS, 'normal'); doc.setFontSize(7); doc.setTextColor(...LABEL);
    doc.setCharSpace(0.55);
    centered('ESTD: 2022  ·  READ IN THE NAME OF YOUR LORD', W / 2, TOP + 26.8);
    doc.setCharSpace(0);
    doc.setFont(SANS, 'bold'); doc.setFontSize(9.5); doc.setTextColor(...RED);
    doc.setCharSpace(0.5);
    centered(docTitle, W / 2, TOP + 32.8);
    doc.setCharSpace(0);
    doc.setDrawColor(...NAVY); doc.setLineWidth(0.55); doc.line(M, TOP + 35.6, W - M, TOP + 35.6);
    doc.setDrawColor(...RED); doc.setLineWidth(0.22); doc.line(M, TOP + 36.7, W - M, TOP + 36.7);
  }

  function drawContinuationHeader() {
    if (logoUri) { try { doc.addImage(logoUri, 'JPEG', W / 2 - 4.5, TOP, 9, 9); } catch { /* ignore */ } }
    doc.setFont(SERIF, SERIF_STYLE); doc.setFontSize(13); doc.setTextColor(...NAVY);
    centered('AL RAWA English School', W / 2, TOP + 15.5);
    doc.setFont(SANS, 'bold'); doc.setFontSize(7.5); doc.setTextColor(...RED);
    doc.setCharSpace(0.3);
    centered(docTitle, W / 2, TOP + 20.5);
    doc.setCharSpace(0);
    doc.setDrawColor(...NAVY); doc.setLineWidth(0.45); doc.line(M, TOP + 22.5, W - M, TOP + 22.5);
    doc.setFont(SANS, 'normal'); doc.setFontSize(8.5); doc.setTextColor(...LABEL);
    const ident = `${student.name} · ${clsName}${student.roll ? ` · Roll ${student.roll}` : ''}`;
    centered(fitText(doc, ident, CW), W / 2, TOP + 27);
  }

  function drawInfoPanel() {
    const panelY = 54, panelH = 27;
    doc.setFillColor(...PAPER); doc.setDrawColor(...BORDER); doc.setLineWidth(0.3);
    doc.roundedRect(M, panelY, CW, panelH, 3, 3, 'FD');
    const infoX = M + 4 + (photoDataUri ? 25 : 0);
    if (photoDataUri) {
      try { doc.addImage(photoDataUri, 'JPEG', M + 4, panelY + 3.5, 20, 20); } catch { console.warn('Photo addImage failed'); }
      doc.setDrawColor(...BORDER); doc.setLineWidth(0.3);
      doc.roundedRect(M + 4, panelY + 3.5, 20, 20, 2.5, 2.5, 'S');
    }
    const innerRight = W - M - 4;
    const colW = (innerRight - infoX - 6) * 0.53;
    const rightX = infoX + colW + 6;
    const left: { k: string; v: any }[] = [
      { k: 'Student Name', v: student.name },
      { k: 'Class', v: clsName },
      { k: 'Roll', v: student.roll },
    ];
    const right: { k: string; v: any }[] = [
      { k: "Father's Name", v: student.fatherName },
      { k: "Mother's Name", v: student.motherName },
    ];
    const cell = (f: { k: string; v: any } | undefined, x: number, row: number) => {
      if (!f || f.v === undefined || f.v === null || f.v === '') return;
      const labelY = panelY + 3 + row * 7 + 3;
      doc.setFont(SANS, 'bold'); doc.setFontSize(6.5); doc.setTextColor(...LABEL);
      doc.setCharSpace(0.3);
      doc.text(f.k.toUpperCase(), x, labelY);
      doc.setCharSpace(0);
      doc.setFont(SANS, 'bold'); doc.setFontSize(10); doc.setTextColor(...NAVY);
      doc.text(fitText(doc, String(f.v), colW), x, labelY + 4.2);
    };
    left.forEach((f, i) => cell(f, infoX, i));
    right.forEach((f, i) => cell(f, rightX, i));
  }

  function drawSectionTitle() {
    doc.setFont(SANS, 'bold'); doc.setFontSize(10.5); doc.setTextColor(...NAVY);
    doc.setCharSpace(0.22);
    doc.text(isFinal ? 'ANNUAL ACADEMIC RESULT' : `${label.toUpperCase()} — ACADEMIC RESULT`, M, 89);
    doc.setCharSpace(0);
    doc.setFillColor(...RED);
    doc.rect(M, 90.8, 11, 0.8, 'F');
  }

  function drawTermHeader(y: number) {
    doc.setFillColor(...TINT); doc.rect(M, y, CW, TERM_HEADER_H, 'F');
    doc.setFont(SANS, 'bold'); doc.setFontSize(7.5); doc.setTextColor(...NAVY);
    doc.setCharSpace(0.18);
    const labels = ['SUBJECT', 'FULL', 'MARKS', 'GRADE', 'GPA'];
    labels.forEach((lbl, i) => {
      const x = colX(TERM_WIDTHS, i), w = TERM_WIDTHS[i];
      if (i === 0) doc.text(lbl, x + 3, y + TERM_HEADER_H / 2 + 1.1);
      else centered(lbl, x + w / 2, y + TERM_HEADER_H / 2 + 1.1);
    });
    doc.setCharSpace(0);
    doc.setDrawColor(...NAVY); doc.setLineWidth(0.55); doc.line(M, y + TERM_HEADER_H, W - M, y + TERM_HEADER_H);
  }

  function drawAnnualHeader(y: number) {
    const sx = M, sw = ANNUAL_WIDTHS[0];
    const gx = sx + sw, gw = ANNUAL_WIDTHS[1] + ANNUAL_WIDTHS[2] + ANNUAL_WIDTHS[3];
    const ax = gx + gw, aw = ANNUAL_WIDTHS[4] + ANNUAL_WIDTHS[5] + ANNUAL_WIDTHS[6];
    doc.setFillColor(...TINT); doc.rect(sx, y, sw, ANNUAL_HEADER_H, 'F');
    doc.setFillColor(...RED); doc.rect(gx, y, gw, 4.6, 'F');
    doc.setFillColor(...NAVY); doc.rect(ax, y, aw, 4.6, 'F');
    doc.setFillColor(...TINT); doc.rect(gx, y + 4.6, gw + aw, ANNUAL_HEADER_H - 4.6, 'F');
    doc.setFont(SANS, 'bold'); doc.setFontSize(7); doc.setTextColor(...WHITE);
    doc.setCharSpace(0.2);
    centered('TERM MARKS', gx + gw / 2, y + 3.2);
    centered('ANNUAL RESULT', ax + aw / 2, y + 3.2);
    doc.setCharSpace(0);
    doc.setFontSize(7.5); doc.setTextColor(...NAVY);
    doc.setCharSpace(0.15);
    doc.text('SUBJECT', sx + 3, y + 4.5);
    doc.setCharSpace(0);
    doc.setFont(SANS, 'normal'); doc.setFontSize(6.5); doc.setTextColor(...LABEL);
    doc.text('(Full Marks)', sx + 3, y + 8.1);
    doc.setFont(SANS, 'bold'); doc.setFontSize(7.5); doc.setTextColor(...NAVY);
    doc.setCharSpace(0.12);
    ['1ST', '2ND', 'FINAL', 'AVERAGE', 'GRADE', 'GPA'].forEach((lbl, i) => {
      const x = colX(ANNUAL_WIDTHS, i + 1), w = ANNUAL_WIDTHS[i + 1];
      centered(lbl, x + w / 2, y + 9.2);
    });
    doc.setCharSpace(0);
    doc.setDrawColor(...NAVY); doc.setLineWidth(0.55); doc.line(M, y + ANNUAL_HEADER_H, W - M, y + ANNUAL_HEADER_H);
  }

  function drawTableHeader(y: number) {
    if (isFinal) drawAnnualHeader(y); else drawTermHeader(y);
  }

  function drawTermRow(row: TermRow, ri: number, y: number) {
    if (ri % 2) { doc.setFillColor(...ROWALT); doc.rect(M, y, CW, rowH, 'F'); }
    const base = y + rowH / 2 + 1.15;
    doc.setFont(SANS, 'normal'); doc.setFontSize(BODY_FS); doc.setTextColor(...NAVY);
    doc.text(fitText(doc, row.name, TERM_WIDTHS[0] - 6), colX(TERM_WIDTHS, 0) + 3, base);
    centered(String(row.full), colX(TERM_WIDTHS, 1) + TERM_WIDTHS[1] / 2, base);
    if (row.obt !== null) centered(String(row.obt), colX(TERM_WIDTHS, 2) + TERM_WIDTHS[2] / 2, base);
    else { doc.setTextColor(...LABEL); centered('—', colX(TERM_WIDTHS, 2) + TERM_WIDTHS[2] / 2, base); doc.setTextColor(...NAVY); }
    if (row.grade) _pdfGradeChip(doc, colX(TERM_WIDTHS, 3) + TERM_WIDTHS[3] / 2, y + rowH / 2, row.grade, SANS);
    if (row.gpa !== null) { doc.setFont(SANS, 'bold'); centered(row.gpa.toFixed(2), colX(TERM_WIDTHS, 4) + TERM_WIDTHS[4] / 2, base); }
    doc.setDrawColor(...HAIR); doc.setLineWidth(0.18); doc.line(M, y + rowH, W - M, y + rowH);
  }

  function drawAnnualRow(row: AnnualRow, ri: number, y: number) {
    if (ri % 2) { doc.setFillColor(...ROWALT); doc.rect(M, y, CW, rowH, 'F'); }
    const base = y + rowH / 2 + 1.05;
    doc.setFont(SANS, 'normal'); doc.setFontSize(BODY_FS); doc.setTextColor(...NAVY);
    doc.text(fitText(doc, row.name, ANNUAL_WIDTHS[0] - 6), colX(ANNUAL_WIDTHS, 0) + 3, base);
    ([row.m1, row.m2, row.m3] as const).forEach((m, i) => {
      const cx = colX(ANNUAL_WIDTHS, i + 1) + ANNUAL_WIDTHS[i + 1] / 2;
      if (m !== null) centered(String(m), cx, base);
      else { doc.setTextColor(...LABEL); centered('—', cx, base); doc.setTextColor(...NAVY); }
    });
    if (row.avg !== null) { doc.setFont(SANS, 'bold'); centered(row.avg.toFixed(1), colX(ANNUAL_WIDTHS, 4) + ANNUAL_WIDTHS[4] / 2, base); }
    if (row.grade) _pdfGradeChip(doc, colX(ANNUAL_WIDTHS, 5) + ANNUAL_WIDTHS[5] / 2, y + rowH / 2, row.grade, SANS);
    doc.setFont(SANS, 'normal');
    if (row.gpa !== null) { doc.setFont(SANS, 'bold'); centered(row.gpa.toFixed(2), colX(ANNUAL_WIDTHS, 6) + ANNUAL_WIDTHS[6] / 2, base); }
    doc.setDrawColor(...HAIR); doc.setLineWidth(0.18); doc.line(M, y + rowH, W - M, y + rowH);
  }

  function drawRow(ri: number, y: number) {
    if (isFinal) drawAnnualRow(annualRows[ri], ri, y);
    else drawTermRow(termRows[ri], ri, y);
  }

  function drawTotalStrip(y: number) {
    doc.setFillColor(...NAVY);
    doc.roundedRect(M, y, CW, TOTAL_H, 1.4, 1.4, 'F');
    doc.setFont(SANS, 'bold'); doc.setFontSize(8.5); doc.setTextColor(...WHITE);
    doc.setCharSpace(0.25);
    doc.text('TOTAL', M + 4, y + 5);
    doc.setCharSpace(0);
    doc.setFontSize(10.5);
    doc.text(`${totObt} / ${totFull}`, W - M - 4, y + 5.1, { align: 'right' });
  }

  function drawChips(y: number) {
    let chips: [string, string][];
    if (isFinal) {
      const finalGrade = finalGPA !== null ? gpaToGrade(finalGPA) : '—';
      chips = [['ANNUAL GPA', finalGPA !== null ? finalGPA.toFixed(2) : '—'], ['FINAL GRADE', finalGrade], ['YEAR RANK', String(rank)]];
    } else {
      const tGPA = gpas.reduce((a, b) => a + b, 0) / gpas.length;
      const tGr = hasF ? 'F' : gpaToGrade(tGPA);
      chips = [[`${label.toUpperCase()} GPA`, tGPA.toFixed(2)], ['GRADE', tGr], ['CLASS RANK', String(rank)]];
    }
    const accents = [NAVY, RED, BRASS] as const;
    const gap = 4, chipW = (CW - gap * 2) / 3;
    chips.forEach(([lbl, val], i) => {
      const x = M + i * (chipW + gap);
      doc.setFillColor(...WHITE); doc.setDrawColor(...BORDER); doc.setLineWidth(0.3);
      doc.roundedRect(x, y, chipW, CHIPS_H, 2.5, 2.5, 'FD');
      doc.setDrawColor(...accents[i]); doc.setLineWidth(1.1);
      doc.line(x + 3, y + 0.7, x + chipW - 3, y + 0.7);
      doc.setFont(SANS, 'bold'); doc.setFontSize(7); doc.setTextColor(...LABEL);
      doc.setCharSpace(0.3);
      centered(lbl, x + chipW / 2, y + 6.4);
      doc.setCharSpace(0);
      doc.setFont(SERIF, SERIF_STYLE); doc.setFontSize(16); doc.setTextColor(...NAVY);
      centered(val, x + chipW / 2, y + 13);
    });
  }

  function panelTitle(x: number, top: number, text: string) {
    doc.setFont(SANS, 'bold'); doc.setFontSize(8); doc.setTextColor(...NAVY);
    doc.setCharSpace(0.22);
    doc.text(text, x, top + 7);
    doc.setCharSpace(0);
    doc.setFillColor(...RED);
    doc.rect(x, top + 8.4, 8, 0.7, 'F');
  }

  function drawLowerPanels(top: number) {
    const panelW = (CW - 4) / 2;
    const leftX = M, rightX = M + panelW + 4;
    const attTitle = isFinal ? 'ATTENDANCE SUMMARY' : `ATTENDANCE — ${label.toUpperCase()}`;
    const comment = res?.comment || '';

    // Panel height fits content (attendance / comment), capped at SOFT_CAP so
    // the fixed signature band always keeps its signing space.
    const availH = Math.max(24, SOFT_CAP - top);
    const attNeededH = isFinal ? 35 : 29.5;
    const innerW = panelW - 8;
    const text = comment || 'No comment added.';
    let cSize = 9;
    const lh = (s: number) => s * 0.475;
    let lines: string[] = [];
    const measure = () => {
      doc.setFont(SANS, 'normal'); doc.setFontSize(cSize);
      lines = doc.splitTextToSize(text, innerW);
    };
    measure();
    const commentNeededH = () => 10.5 + 4 + Math.max(0, lines.length - 1) * lh(cSize) + 3.5;
    while (cSize > 8 && commentNeededH() > availH) { cSize -= 0.5; measure(); }
    const neededH = Math.max(lowerMinH, attNeededH, commentNeededH());
    const panelH = Math.min(availH, neededH + 22);

    // attendance panel
    doc.setFillColor(...PANEL_BG); doc.setDrawColor(...BORDER); doc.setLineWidth(0.3);
    doc.roundedRect(leftX, top, panelW, panelH, 3, 3, 'FD');
    panelTitle(leftX + 4, top, attTitle);
    const contentTop = top + 10.5;
    if (!isFinal) {
      const att = res?.attendance;
      const attRows: [string, string, boolean][] = [
        ['Total School Days', String(att?.days || '—'), false],
        ['Days Present', String(att?.present || '—'), false],
        ['Attendance', calcAttendPct(att), true],
      ];
      const areaH = panelH - 10.5 - 2.5;
      const rh = areaH / 3;
      attRows.forEach(([k, v, isPct], i) => {
        const ry = contentTop + i * rh;
        const base = ry + rh / 2 + 1.15;
        doc.setFont(SANS, 'normal'); doc.setFontSize(9); doc.setTextColor(...LABEL_DARK);
        doc.text(k, leftX + 4, base);
        doc.setFont(SANS, 'bold'); doc.setFontSize(9.5);
        doc.setTextColor(...(isPct ? GREEN_DARK : NAVY));
        doc.text(v, leftX + panelW - 4, base, { align: 'right' });
        if (i < 2) { doc.setDrawColor(...HAIR); doc.setLineWidth(0.18); doc.line(leftX + 4, ry + rh, leftX + panelW - 4, ry + rh); }
      });
    } else {
      const innerX = leftX + 4, innerW = panelW - 8;
      const mw = [0.34, 0.22, 0.22, 0.22].map(p => innerW * p);
      const mx = (i: number) => innerX + mw.slice(0, i).reduce((a, b) => a + b, 0);
      doc.setFillColor(...TINT); doc.rect(innerX, contentTop, innerW, 5.5, 'F');
      doc.setFont(SANS, 'bold'); doc.setFontSize(7); doc.setTextColor(...NAVY);
      doc.setCharSpace(0.1);
      ['TERM', 'TOTAL DAYS', 'PRESENT', 'ATT%'].forEach((h, i) => {
        if (i === 0) doc.text(h, mx(i) + 1.5, contentTop + 3.9);
        else centered(h, mx(i) + mw[i] / 2, contentTop + 3.9);
      });
      doc.setCharSpace(0);
      ['1', '2', '3'].forEach((t, ri) => {
        const ry = contentTop + 5.5 + ri * 5.5;
        if (ri % 2) { doc.setFillColor(...WHITE); doc.rect(innerX, ry, innerW, 5.5, 'F'); }
        const att = allResults.find((x: any) => x.studentId === student.id && x.term === t)?.attendance;
        const vals = [TERM_NAMES[t], String(att?.days || '—'), String(att?.present || '—'), calcAttendPct(att)];
        doc.setFont(SANS, 'normal'); doc.setFontSize(9); doc.setTextColor(...NAVY);
        vals.forEach((v, i) => {
          if (i === 0) doc.text(v, mx(i) + 1.5, ry + 3.9);
          else centered(v, mx(i) + mw[i] / 2, ry + 3.9);
        });
        doc.setDrawColor(...HAIR); doc.setLineWidth(0.18); doc.line(innerX, ry + 5.5, innerX + innerW, ry + 5.5);
      });
    }

    // comment panel
    doc.setFillColor(...PANEL_BG); doc.setDrawColor(...BORDER); doc.setLineWidth(0.3);
    doc.roundedRect(rightX, top, panelW, panelH, 3, 3, 'FD');
    panelTitle(rightX + 4, top, "TEACHER'S COMMENT");
    if (commentNeededH() > panelH) {
      const maxLines = Math.max(1, Math.floor((top + panelH - 3 - (contentTop + 4)) / lh(cSize)) + 1);
      lines = lines.slice(0, maxLines);
      let last = lines[lines.length - 1];
      while (last.length > 1 && doc.getTextWidth(last + '…') > innerW) last = last.slice(0, -1);
      lines[lines.length - 1] = last + '…';
    }
    doc.setFont(SANS, 'normal'); doc.setFontSize(cSize);
    doc.setTextColor(...(comment ? NAVY : LABEL));
    lines.forEach((ln, i) => doc.text(ln, rightX + 4, contentTop + 4 + i * lh(cSize)));
  }

  function drawSignatures() {
    const sigW = (CW - 20) / 3;
    ['CLASS TEACHER', 'CO-ORDINATOR', 'PRINCIPAL'].forEach((lbl, i) => {
      const x = M + i * (sigW + 10);
      doc.setDrawColor(...SIG_LINE); doc.setLineWidth(0.35);
      doc.line(x, SIG_Y, x + sigW, SIG_Y);
      doc.setFont(SANS, 'bold'); doc.setFontSize(7); doc.setTextColor(...LABEL);
      doc.setCharSpace(0.3);
      centered(lbl, x + sigW / 2, SIG_LABEL_Y);
      doc.setCharSpace(0);
    });
  }

  function drawPostSections(rowsEndY: number) {
    let y = rowsEndY;
    if (TOTAL_H) { drawTotalStrip(y); y += TOTAL_H; }
    y += 4;
    if (CHIPS_H) { drawChips(y); y += CHIPS_H + 4; }
    drawLowerPanels(y);
    drawSignatures();
  }

  /* ============================ pagination ============================ */
  let rowIndex = 0;
  let firstPage = true;
  let tableTop = TABLE_TOP;

  // eslint-disable-next-line no-constant-condition
  while (true) {
    if (firstPage) {
      drawBrandHeader();
      drawInfoPanel();
      drawSectionTitle();
    } else {
      drawContinuationHeader();
    }
    drawTableHeader(tableTop);
    const rowsStart = tableTop + headerH;
    const remaining = n - rowIndex;

    if (singlePage || remaining <= Math.floor((SOFT_CAP - lowerMinH - postMainH - rowsStart) / rowH)) {
      for (let i = 0; i < remaining; i++) drawRow(rowIndex + i, rowsStart + i * rowH);
      drawPostSections(rowsStart + remaining * rowH);
      break;
    }

    const fillCap = Math.floor(((firstPage ? 274 : 276) - rowsStart) / rowH);
    const nextFinalCap = Math.floor((SOFT_CAP - lowerMinH - postMainH - (CONT_TABLE_TOP + headerH)) / rowH);
    let chunk: number;
    if (remaining > fillCap) {
      chunk = fillCap;
    } else {
      // Rows fit this page physically but not with the summary sections:
      // leave a balanced remainder for the final page.
      const desiredNext = Math.min(nextFinalCap, Math.max(1, Math.ceil(remaining / 2)));
      chunk = Math.max(1, remaining - desiredNext);
    }
    if (chunk < 1) chunk = 1;
    if (chunk >= remaining) chunk = Math.max(1, remaining - 1);
    for (let i = 0; i < chunk; i++) drawRow(rowIndex + i, rowsStart + i * rowH);
    doc.setFont(SANS, 'normal'); doc.setFontSize(7.5); doc.setTextColor(...LABEL);
    doc.setCharSpace(0.25);
    centered('CONTINUED ON NEXT PAGE', W / 2, 280);
    doc.setCharSpace(0);
    rowIndex += chunk;
    firstPage = false;
    tableTop = CONT_TABLE_TOP;
    doc.addPage();
  }

  if (!sharedDoc) doc.save(`${student.name.replace(/\s+/g, '_')}_${isFinal ? 'Annual' : label.replace(/ /g, '_')}_Report.pdf`);
}
