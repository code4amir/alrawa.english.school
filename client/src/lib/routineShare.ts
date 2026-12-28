import { getLogoDataUri } from './logo';
import { registerFonts } from './reportPdf';

/* Routine export for WhatsApp sharing: landscape A4 PDF (vector, sharp at
   any zoom) and a PNG image (visible inline in WhatsApp), both carrying
   the school logo/name + class name header. Files are handed to the
   native share sheet (navigator.share) which offers WhatsApp/groups on
   Android; browsers without file sharing fall back to a plain download. */

export interface RoutineShareInput {
  schoolName: string;
  className: string;
  periodCount: number;
  periodTimes: Record<number, { start_time: string; end_time: string }>;
  routines: { id?: string; day: string; period_number: number; subject_name: string; teacher_name: string }[];
  // Lesson topics by routine-template id (current week), shown under the teacher.
  topics?: Record<string, string>;
}

export const ROUTINE_DAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday'];
const DAY_LABELS: Record<string, string> = {
  sunday: 'Sunday', monday: 'Monday', tuesday: 'Tuesday', wednesday: 'Wednesday', thursday: 'Thursday',
};

const NAVY = '#1a1a2e';
const RED = '#b93c22';
const LABEL = '#63636b';
const TINT = '#eceef2';
const BORDER = '#ddd5c3';
const HAIR = '#e9e3d3';
const ROWALT = '#faf9f5';

function safeFileName(className: string, ext: string) {
  return `${className.replace(/\s+/g, '_')}_Routine.${ext}`;
}

function cellMap(input: RoutineShareInput) {
  const map = new Map<string, { id?: string; subject_name: string; teacher_name: string }>();
  for (const r of input.routines) map.set(`${r.day}|${r.period_number}`, r);
  return map;
}

function periodTimeLabel(input: RoutineShareInput, pn: number): string {
  const t = input.periodTimes[pn];
  if (!t) return '';
  if (t.start_time && t.end_time) return `${t.start_time} - ${t.end_time}`;
  return t.start_time || t.end_time || '';
}

function fitText(doc: any, text: string, maxW: number): string {
  let t = String(text ?? '');
  if (doc.getTextWidth(t) <= maxW) return t;
  while (t.length > 1 && doc.getTextWidth(t + '…') > maxW) t = t.slice(0, -1);
  return t + '…';
}

function wrapLines(doc: any, text: string, maxW: number, maxLines: number): string[] {
  const lines: string[] = doc.splitTextToSize(String(text || ''), maxW);
  if (lines.length <= maxLines) return lines;
  const kept = lines.slice(0, maxLines);
  let last = kept[kept.length - 1];
  while (last.length > 1 && doc.getTextWidth(last + '…') > maxW) last = last.slice(0, -1);
  kept[kept.length - 1] = last + '…';
  return kept;
}

/* ------------------------------- PDF ------------------------------- */

export async function buildRoutinePdf(input: RoutineShareInput): Promise<File> {
  const mod: any = await import('jspdf');
  const JsPDFCtor = typeof mod.jsPDF === 'function' ? mod.jsPDF : mod.default;
  const doc = new JsPDFCtor({ format: 'a4', unit: 'mm', orientation: 'landscape' });
  const { sans: SANS, serif: SERIF, serifStyle: SERIF_STYLE } = await registerFonts(doc);
  let logoUri: string | null = null;
  try { logoUri = await getLogoDataUri(); } catch { /* header text still renders */ }

  const W = 297, M = 12, CW = W - M * 2, TOP = 10;
  const NAVY_RGB = [26, 26, 46] as const;
  const RED_RGB = [185, 60, 34] as const;
  const LABEL_RGB = [99, 99, 107] as const;
  const HAIR_RGB = [233, 227, 211] as const;

  if (logoUri) {
    try { doc.addImage(logoUri, 'JPEG', W / 2 - 6.5, TOP, 13, 13); } catch { /* ignore */ }
  }
  doc.setFont(SERIF, SERIF_STYLE); doc.setFontSize(17); doc.setTextColor(...NAVY_RGB);
  doc.text(fitText(doc, input.schoolName, CW), W / 2, TOP + 19, { align: 'center' });
  doc.setFont(SANS, 'bold'); doc.setFontSize(10.5); doc.setTextColor(...RED_RGB);
  doc.setCharSpace(0.45);
  doc.text(`CLASS ROUTINE — ${input.className.toUpperCase()}`, W / 2, TOP + 25.5, { align: 'center' });
  doc.setCharSpace(0);
  doc.setDrawColor(...NAVY_RGB); doc.setLineWidth(0.55); doc.line(M, TOP + 28, W - M, TOP + 28);
  doc.setDrawColor(...RED_RGB); doc.setLineWidth(0.22); doc.line(M, TOP + 29.1, W - M, TOP + 29.1);

  const periodCount = Math.max(1, input.periodCount);
  const dayColW = 30;
  const periodColW = (CW - dayColW) / periodCount;
  const tableTop = TOP + 33;
  const headerH = 11;
  const rowH = 26;
  const cells = cellMap(input);
  const colX = (i: number) => M + dayColW + i * periodColW;

  // header row
  doc.setFillColor(...NAVY_RGB); doc.rect(M, tableTop, dayColW, headerH, 'F');
  doc.setFont(SANS, 'bold'); doc.setFontSize(9); doc.setTextColor(255, 255, 255);
  doc.text('DAY', M + dayColW / 2, tableTop + headerH / 2 + 1.4, { align: 'center' });
  doc.setFillColor(...([236, 238, 242] as const)); doc.rect(M + dayColW, tableTop, CW - dayColW, headerH, 'F');
  for (let p = 1; p <= periodCount; p++) {
    const x = colX(p - 1), cx = x + periodColW / 2;
    doc.setFont(SANS, 'bold'); doc.setFontSize(8.5); doc.setTextColor(...NAVY_RGB);
    doc.text(`Period ${p}`, cx, tableTop + 4.6, { align: 'center' });
    const tl = periodTimeLabel(input, p);
    if (tl) {
      doc.setFont(SANS, 'normal'); doc.setFontSize(7); doc.setTextColor(...LABEL_RGB);
      doc.text(tl, cx, tableTop + 8.6, { align: 'center' });
    }
  }
  doc.setDrawColor(...NAVY_RGB); doc.setLineWidth(0.5);
  doc.line(M, tableTop + headerH, W - M, tableTop + headerH);

  // day rows
  ROUTINE_DAYS.forEach((day, di) => {
    const y = tableTop + headerH + di * rowH;
    if (di % 2) { doc.setFillColor(...([250, 249, 245] as const)); doc.rect(M, y, CW, rowH, 'F'); }
    doc.setFont(SANS, 'bold'); doc.setFontSize(9.5); doc.setTextColor(...NAVY_RGB);
    doc.text((DAY_LABELS[day] || day).toUpperCase(), M + dayColW / 2, y + rowH / 2 + 1.6, { align: 'center' });
    for (let p = 1; p <= periodCount; p++) {
      const cell = cells.get(`${day}|${p}`);
      const x = colX(p - 1);
      if (cell) {
        doc.setFont(SANS, 'bold'); doc.setFontSize(9.5); doc.setTextColor(...NAVY_RGB);
        const lines = wrapLines(doc, cell.subject_name, periodColW - 5, 2);
        lines.forEach((ln, li) => doc.text(ln, x + periodColW / 2, y + 7.5 + li * 4.4, { align: 'center' }));
        let cursor = y + 7.5 + (lines.length - 1) * 4.4;
        if (cell.teacher_name) {
          cursor += 4;
          doc.setFont(SANS, 'normal'); doc.setFontSize(7.5); doc.setTextColor(...LABEL_RGB);
          doc.text(fitText(doc, cell.teacher_name, periodColW - 5), x + periodColW / 2, cursor, { align: 'center' });
        }
        const topic = cell.id ? input.topics?.[cell.id] : undefined;
        if (topic) {
          cursor += 3.8;
          doc.setFont(SANS, 'normal'); doc.setFontSize(7); doc.setTextColor(...RED_RGB);
          doc.text(fitText(doc, topic, periodColW - 5), x + periodColW / 2, cursor, { align: 'center' });
        }
      }
      doc.setDrawColor(...HAIR_RGB); doc.setLineWidth(0.18);
      doc.line(x + periodColW, y, x + periodColW, y + rowH);
    }
    doc.setDrawColor(...HAIR_RGB); doc.line(M, y + rowH, W - M, y + rowH);
  });
  doc.setDrawColor(...([221, 213, 195] as const)); doc.setLineWidth(0.3);
  doc.rect(M, tableTop, CW, headerH + ROUTINE_DAYS.length * rowH, 'S');

  doc.setFont(SANS, 'normal'); doc.setFontSize(7); doc.setTextColor(...LABEL_RGB);
  const genDate = new Date().toLocaleDateString('en-GB');
  doc.text(`Generated on ${genDate}`, W - M, 210 - 8, { align: 'right' });

  const blob = doc.output('blob') as Blob;
  return new File([blob], safeFileName(input.className, 'pdf'), { type: 'application/pdf' });
}

/* ------------------------------- PNG ------------------------------- */

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = reject;
    img.src = src;
  });
}

function wrapCanvasLines(ctx: CanvasRenderingContext2D, text: string, maxW: number, maxLines: number): string[] {
  const words = String(text || '').split(/\s+/).filter(Boolean);
  const lines: string[] = [];
  let cur = '';
  for (const w of words) {
    const trial = cur ? `${cur} ${w}` : w;
    if (ctx.measureText(trial).width > maxW && cur) { lines.push(cur); cur = w; }
    else cur = trial;
    if (lines.length === maxLines) break;
  }
  if (cur && lines.length < maxLines) lines.push(cur);
  if (lines.length === maxLines && cur && ctx.measureText(lines[lines.length - 1]).width >= maxW) {
    let last = lines[lines.length - 1];
    while (last.length > 1 && ctx.measureText(last + '…').width > maxW) last = last.slice(0, -1);
    lines[lines.length - 1] = last + '…';
  }
  return lines;
}

export async function buildRoutinePng(input: RoutineShareInput): Promise<File> {
  const DPI = 200;
  const MM = DPI / 25.4;
  const X = (mm: number) => mm * MM;
  const pt = (n: number) => n * (DPI / 72);
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(297 * MM);
  canvas.height = Math.round(210 * MM);
  const ctx = canvas.getContext('2d')!;
  const W = 297, M = 12, CW = W - M * 2, TOP = 10;

  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  try {
    const logoUri = await getLogoDataUri();
    const img = await loadImage(logoUri);
    ctx.drawImage(img, X(W / 2 - 6.5), X(TOP), X(13), X(13));
  } catch { /* header text still renders */ }

  ctx.textAlign = 'center';
  ctx.fillStyle = NAVY;
  ctx.font = `${pt(17)}px "DM Serif Display", serif`;
  ctx.fillText(input.schoolName, X(W / 2), X(TOP + 19));
  ctx.fillStyle = RED;
  ctx.font = `700 ${pt(10.5)}px "DM Sans", sans-serif`;
  try { (ctx as any).letterSpacing = `${pt(1.2)}px`; } catch { /* unsupported */ }
  ctx.fillText(`CLASS ROUTINE — ${input.className.toUpperCase()}`, X(W / 2), X(TOP + 25.5));
  try { (ctx as any).letterSpacing = '0px'; } catch { /* unsupported */ }
  ctx.strokeStyle = NAVY; ctx.lineWidth = Math.max(1, X(0.55));
  ctx.beginPath(); ctx.moveTo(X(M), X(TOP + 28)); ctx.lineTo(X(W - M), X(TOP + 28)); ctx.stroke();
  ctx.strokeStyle = RED; ctx.lineWidth = Math.max(1, X(0.22));
  ctx.beginPath(); ctx.moveTo(X(M), X(TOP + 29.1)); ctx.lineTo(X(W - M), X(TOP + 29.1)); ctx.stroke();

  const periodCount = Math.max(1, input.periodCount);
  const dayColW = 30;
  const periodColW = (CW - dayColW) / periodCount;
  const tableTop = TOP + 33;
  const headerH = 11;
  const rowH = 26;
  const cells = cellMap(input);
  const colX = (i: number) => M + dayColW + i * periodColW;

  // header
  ctx.fillStyle = NAVY; ctx.fillRect(X(M), X(tableTop), X(dayColW), X(headerH));
  ctx.fillStyle = '#ffffff';
  ctx.font = `700 ${pt(9)}px "DM Sans", sans-serif`;
  ctx.fillText('DAY', X(M + dayColW / 2), X(tableTop + headerH / 2 + 1.6));
  ctx.fillStyle = TINT; ctx.fillRect(X(M + dayColW), X(tableTop), X(CW - dayColW), X(headerH));
  for (let p = 1; p <= periodCount; p++) {
    const cx = colX(p - 1) + periodColW / 2;
    ctx.fillStyle = NAVY;
    ctx.font = `700 ${pt(8.5)}px "DM Sans", sans-serif`;
    ctx.fillText(`Period ${p}`, X(cx), X(tableTop + 4.8));
    const tl = periodTimeLabel(input, p);
    if (tl) {
      ctx.fillStyle = LABEL;
      ctx.font = `${pt(7)}px "DM Sans", sans-serif`;
      ctx.fillText(tl, X(cx), X(tableTop + 8.8));
    }
  }

  // rows
  ROUTINE_DAYS.forEach((day, di) => {
    const y = tableTop + headerH + di * rowH;
    if (di % 2) { ctx.fillStyle = ROWALT; ctx.fillRect(X(M), X(y), X(CW), X(rowH)); }
    ctx.fillStyle = NAVY;
    ctx.font = `700 ${pt(9.5)}px "DM Sans", sans-serif`;
    ctx.fillText((DAY_LABELS[day] || day).toUpperCase(), X(M + dayColW / 2), X(y + rowH / 2 + 1.8));
    for (let p = 1; p <= periodCount; p++) {
      const x = colX(p - 1);
      const cell = cells.get(`${day}|${p}`);
      if (cell) {
        ctx.fillStyle = NAVY;
        ctx.font = `700 ${pt(9.5)}px "DM Sans", sans-serif`;
        const lines = wrapCanvasLines(ctx, cell.subject_name, X(periodColW - 5), 2);
        lines.forEach((ln, li) => ctx.fillText(ln, X(x + periodColW / 2), X(y + 7.5 + li * 4.4)));
        let cursor = y + 7.5 + (lines.length - 1) * 4.4;
        if (cell.teacher_name) {
          cursor += 4;
          ctx.fillStyle = LABEL;
          ctx.font = `${pt(7.5)}px "DM Sans", sans-serif`;
          ctx.fillText(cell.teacher_name, X(x + periodColW / 2), X(cursor));
        }
        const topic = cell.id ? input.topics?.[cell.id] : undefined;
        if (topic) {
          cursor += 3.8;
          ctx.fillStyle = RED;
          ctx.font = `${pt(7)}px "DM Sans", sans-serif`;
          let display = topic;
          if (ctx.measureText(display).width > X(periodColW - 5)) {
            while (display.length > 1 && ctx.measureText(display + '…').width > X(periodColW - 5)) display = display.slice(0, -1);
            display += '…';
          }
          ctx.fillText(display, X(x + periodColW / 2), X(cursor));
        }
      }
      ctx.strokeStyle = HAIR; ctx.lineWidth = Math.max(1, X(0.18));
      ctx.beginPath();
      ctx.moveTo(X(x + periodColW), X(y)); ctx.lineTo(X(x + periodColW), X(y + rowH));
      ctx.stroke();
    }
    ctx.strokeStyle = HAIR;
    ctx.beginPath(); ctx.moveTo(X(M), X(y + rowH)); ctx.lineTo(X(W - M), X(y + rowH)); ctx.stroke();
  });
  ctx.strokeStyle = BORDER; ctx.lineWidth = Math.max(1, X(0.3));
  ctx.strokeRect(X(M), X(tableTop), X(CW), X(headerH + ROUTINE_DAYS.length * rowH));

  ctx.textAlign = 'right';
  ctx.fillStyle = LABEL;
  ctx.font = `${pt(7)}px "DM Sans", sans-serif`;
  ctx.fillText(`Generated on ${new Date().toLocaleDateString('en-GB')}`, X(W - M), X(210 - 8));
  ctx.textAlign = 'left';

  const blob = await new Promise<Blob>((resolve, reject) =>
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('PNG encode failed'))), 'image/png'));
  return new File([blob], safeFileName(input.className, 'png'), { type: 'image/png' });
}

/* ----------------------------- sharing ----------------------------- */

export type ShareOutcome = 'shared' | 'downloaded' | 'cancelled';

export async function shareRoutineFile(file: File, title: string): Promise<ShareOutcome> {
  const nav: any = navigator;
  if (typeof nav.canShare === 'function' && nav.canShare({ files: [file] }) && typeof nav.share === 'function') {
    try {
      await nav.share({ files: [file], title, text: title });
      return 'shared';
    } catch (e: any) {
      if (e?.name === 'AbortError') return 'cancelled';
      // fall through to download
    }
  }
  const url = URL.createObjectURL(file);
  const a = document.createElement('a');
  a.href = url;
  a.download = file.name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
  return 'downloaded';
}
