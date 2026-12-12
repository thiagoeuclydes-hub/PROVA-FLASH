export interface QuestionInput {
  num: number;
  type: 'objective' | 'open';
  answer?: string;
  expectedAnswer?: string;
}

export interface GradeInput {
  imageBase64: string;
  mimeType?: string;
  questions: QuestionInput[];
}

export interface GradedAnswerOutput {
  n: number;
  opt?: string;
  txt?: string;
  sc?: number;
  note?: string;
}

export interface GradeOutput {
  studentName: string;
  studentCode?: string;
  answers: GradedAnswerOutput[];
}

export class AiNotConfiguredError extends Error {
  readonly code = 'AI_NOT_CONFIGURED';

  constructor(
    message = 'Leitura automática desativada. Conecte sua própria IA em lib/grader.ts ou preencha manualmente.'
  ) {
    super(message);
    this.name = 'AiNotConfiguredError';
  }
}

/**
 * Ponto de integração para leitura óptica personalizada.
 * Implemente sua própria chamada de IA ou OCR aqui e retorne `GradeOutput`.
 */
export async function gradeAnswerSheet(_input: GradeInput): Promise<GradeOutput> {
  throw new AiNotConfiguredError();
}
