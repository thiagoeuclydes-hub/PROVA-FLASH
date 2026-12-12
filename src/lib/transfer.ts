import type { Exam } from '../types';

const SINGLE_PREFIX = 'FLASHPROVA:';
const BUNDLE_PREFIX = 'FLASHLOTE:';

function toBase64Utf8(jsonStr: string): string {
  const bytes = new TextEncoder().encode(jsonStr);
  let binary = '';
  bytes.forEach((b) => {
    binary += String.fromCharCode(b);
  });
  return btoa(binary);
}

function fromBase64Utf8(encoded: string): string {
  const binary = atob(encoded);
  const bytes = Uint8Array.from(binary, (c) => c.charCodeAt(0));
  return new TextDecoder().decode(bytes);
}

function normalizeParsedExam(parsed: Partial<Exam>): Exam | null {
  if (!parsed?.id || !Array.isArray(parsed.questions) || parsed.questions.length === 0) {
    return null;
  }
  return {
    id: parsed.id,
    ownerId: 'professor',
    title: parsed.title || 'Avaliação Importada',
    subject: parsed.subject || 'Geral',
    studentClass: parsed.studentClass || 'Turma',
    totalScore: Number(parsed.totalScore) || 10,
    questions: parsed.questions,
    updatedAtMs: Date.now(),
  };
}

export function encodeExamPayload(exam: Exam): string {
  const compact = {
    id: exam.id,
    title: exam.title,
    subject: exam.subject,
    studentClass: exam.studentClass,
    totalScore: exam.totalScore,
    questions: exam.questions,
  };
  return toBase64Utf8(JSON.stringify(compact));
}

export function encodeExamTransferCode(exam: Exam): string {
  return `${SINGLE_PREFIX}${encodeExamPayload(exam)}`;
}

export function encodeExamsBundleCode(exams: Exam[]): string {
  const compactList = exams.map((exam) => ({
    id: exam.id,
    title: exam.title,
    subject: exam.subject,
    studentClass: exam.studentClass,
    totalScore: exam.totalScore,
    questions: exam.questions,
  }));
  return `${BUNDLE_PREFIX}${toBase64Utf8(JSON.stringify(compactList))}`;
}

export function decodeExamTransferInput(rawInput: string): Exam | null {
  const list = decodeExamsTransferInput(rawInput);
  return list.length > 0 ? list[0] : null;
}

export function decodeExamsTransferInput(rawInput: string): Exam[] {
  try {
    let text = rawInput.trim();
    if (!text) return [];

    if (text.startsWith(BUNDLE_PREFIX)) {
      const encoded = text.slice(BUNDLE_PREFIX.length).trim();
      const parsed = JSON.parse(fromBase64Utf8(encoded));
      if (Array.isArray(parsed)) {
        return parsed
          .map((item) => normalizeParsedExam(item as Partial<Exam>))
          .filter((item): item is Exam => item !== null);
      }
      return [];
    }

    if (text.includes('#import=')) {
      const idx = text.indexOf('#import=');
      text = decodeURIComponent(text.slice(idx + '#import='.length));
    } else if (text.startsWith(SINGLE_PREFIX)) {
      text = text.slice(SINGLE_PREFIX.length).trim();
    } else if (text.startsWith('{') || text.startsWith('[')) {
      const parsed = JSON.parse(text);
      const list = Array.isArray(parsed)
        ? parsed
        : Array.isArray((parsed as { exams?: unknown[] })?.exams)
        ? (parsed as { exams: unknown[] }).exams
        : [parsed];
      return list
        .map((item) => normalizeParsedExam(item as Partial<Exam>))
        .filter((item): item is Exam => item !== null);
    }

    const parsed = JSON.parse(fromBase64Utf8(text)) as Partial<Exam>;
    const normalized = normalizeParsedExam(parsed);
    return normalized ? [normalized] : [];
  } catch {
    return [];
  }
}
