export const OPTIONS = ['A', 'B', 'C', 'D', 'E'] as const;
export type OptionLetter = (typeof OPTIONS)[number];

export type QuestionType = 'objective' | 'open';

export const LIMITS = {
  TITLE_MAX: 120,
  SUBJECT_MAX: 80,
  CLASS_MAX: 60,
  OPEN_ANSWER_MAX: 32,
  STUDENT_NAME_MAX: 80,
  STUDENT_CODE_MAX: 16,
  QUESTIONS_MIN: 5,
  QUESTIONS_MAX: 30,
  TOTAL_SCORE_MIN: 1,
  TOTAL_SCORE_MAX: 100,
} as const;

export interface ExamQuestion {
  num: number;
  type: QuestionType;
  answer: OptionLetter;
  expectedAnswer: string;
}

export interface Exam {
  id: string;
  ownerId: string;
  title: string;
  subject: string;
  studentClass: string;
  totalScore: number;
  questions: ExamQuestion[];
  createdAt?: unknown;
  updatedAt?: unknown;
  updatedAtMs?: number;
}

export interface ScannedAnswer {
  num: number;
  type: QuestionType;
  selected: string;
  writtenText: string;
  openScore: number;
  feedback: string;
  expectedAnswer: string;
}

export interface ExamResult {
  id: string;
  examId: string;
  ownerId: string;
  studentName: string;
  studentCode: string;
  score: number;
  totalScore: number;
  correctCount: number;
  wrongCount: number;
  totalQuestions: number;
  answers: ScannedAnswer[];
  createdAt?: unknown;
  updatedAt?: unknown;
  createdAtMs?: number;
}

export type AppTab = 'criar' | 'corrigir' | 'resultados' | 'ajuda';

export interface ToastMessage {
  id: string;
  message: string;
  type: 'success' | 'error' | 'info' | 'warning';
}

export function generateExamCode(): string {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let code = 'PRV-';
  for (let i = 0; i < 5; i++) {
    code += chars.charAt(Math.floor(Math.random() * chars.length));
  }
  return code;
}

export function createDefaultExam(ownerId: string, code = generateExamCode()): Exam {
  const defaultAnswers: OptionLetter[] = ['A', 'B', 'C', 'D', 'E'];
  const questions: ExamQuestion[] = Array.from({ length: 10 }, (_, i) => ({
    num: i + 1,
    type: 'objective',
    answer: defaultAnswers[i % 5],
    expectedAnswer: '',
  }));

  return {
    id: code,
    ownerId,
    title: 'Avaliação Diagnóstica',
    subject: 'Conhecimentos Gerais',
    studentClass: 'Turma A',
    totalScore: 10,
    questions,
    updatedAtMs: Date.now(),
  };
}
