import { useEffect, useState } from 'react';
import {
  Check,
  Copy,
  FolderOpen,
  Plus,
  Printer,
  QrCode,
  Save,
  Shuffle,
} from 'lucide-react';
import {
  LIMITS,
  OPTIONS,
  type Exam,
  type OptionLetter,
  type QuestionType,
} from '../types';
import { AnswerSheetA5, printAnswerSheetElement } from './AnswerSheetA5';

interface ExamBuilderTabProps {
  exam: Exam;
  examsCount: number;
  isSignedIn: boolean;
  isSaving: boolean;
  onUpdateExam: (updated: Exam) => void;
  onSaveExam: (exam: Exam) => void;
  onCreateNewExam: () => void;
  onOpenExamsModal: () => void;
  onOpenShareModal: () => void;
  onNotify: (msg: string, type: 'success' | 'error' | 'info' | 'warning') => void;
}

export function ExamBuilderTab({
  exam,
  examsCount,
  isSignedIn,
  isSaving,
  onUpdateExam,
  onSaveExam,
  onCreateNewExam,
  onOpenExamsModal,
  onOpenShareModal,
  onNotify,
}: ExamBuilderTabProps) {
  const [questionCountInput, setQuestionCountInput] = useState<string>(
    String(exam.questions.length)
  );
  const [copiedCode, setCopiedCode] = useState(false);

  useEffect(() => {
    setQuestionCountInput(String(exam.questions.length));
  }, [exam.id, exam.questions.length]);

  const currentQCount = exam.questions.length;

  const handleFieldChange = (field: keyof Exam, value: string | number) => {
    onUpdateExam({
      ...exam,
      [field]: value,
      updatedAtMs: Date.now(),
    });
  };

  const handleApplyQuestionCount = () => {
    let count = parseInt(questionCountInput, 10);
    if (isNaN(count) || count < LIMITS.QUESTIONS_MIN) count = LIMITS.QUESTIONS_MIN;
    if (count > LIMITS.QUESTIONS_MAX) count = LIMITS.QUESTIONS_MAX;
    setQuestionCountInput(String(count));

    const current = exam.questions;
    const nextQuestions =
      count > current.length
        ? [
            ...current,
            ...Array.from({ length: count - current.length }, (_, i) => ({
              num: current.length + i + 1,
              type: 'objective' as QuestionType,
              answer: OPTIONS[(current.length + i) % 5],
              expectedAnswer: '',
            })),
          ]
        : current.slice(0, count);

    onUpdateExam({
      ...exam,
      questions: nextQuestions,
      updatedAtMs: Date.now(),
    });
  };

  const handleQuestionType = (idx: number, type: QuestionType) => {
    const next = exam.questions.map((q, i) =>
      i === idx
        ? {
            ...q,
            type,
            answer: type === 'objective' && !q.answer ? ('A' as OptionLetter) : q.answer,
          }
        : q
    );
    onUpdateExam({ ...exam, questions: next, updatedAtMs: Date.now() });
  };

  const handleQuestionAnswer = (idx: number, option: OptionLetter) => {
    const next = exam.questions.map((q, i) => (i === idx ? { ...q, answer: option } : q));
    onUpdateExam({ ...exam, questions: next, updatedAtMs: Date.now() });
  };

  const handleExpectedOpenAnswer = (idx: number, text: string) => {
    const clean = text.toUpperCase().slice(0, LIMITS.OPEN_ANSWER_MAX);
    const next = exam.questions.map((q, i) =>
      i === idx ? { ...q, expectedAnswer: clean } : q
    );
    onUpdateExam({ ...exam, questions: next, updatedAtMs: Date.now() });
  };

  const handleFillTestKey = () => {
    const next = exam.questions.map((q) =>
      q.type === 'open'
        ? { ...q, expectedAnswer: 'RESPOSTA EXEMPLAR' }
        : { ...q, answer: OPTIONS[Math.floor(Math.random() * 5)] }
    );
    onUpdateExam({ ...exam, questions: next, updatedAtMs: Date.now() });
    onNotify('Gabarito preenchido para teste rápido.', 'info');
  };

  const handleCopyCode = async () => {
    try {
      await navigator.clipboard.writeText(exam.id);
      setCopiedCode(true);
      onNotify(`Código ${exam.id} copiado!`, 'success');
      setTimeout(() => setCopiedCode(false), 2000);
    } catch {
      onNotify(`Código da prova: ${exam.id}`, 'info');
    }
  };

  return (
    <div className="space-y-6">
      {/* Toolbar de ações da prova */}
      <div className="bg-white rounded-xl border border-slate-200 px-4 py-3 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2.5 flex-wrap min-w-0">
          <button
            type="button"
            onClick={onOpenExamsModal}
            className="px-3.5 py-2 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-800 text-xs font-semibold flex items-center gap-2 whitespace-nowrap shrink-0 transition-colors"
          >
            <FolderOpen className="w-4 h-4 text-indigo-600" />
            <span>Minhas Provas ({examsCount})</span>
          </button>

          <button
            type="button"
            onClick={onCreateNewExam}
            className="px-3.5 py-2 rounded-lg border border-slate-200 hover:bg-slate-50 text-slate-700 text-xs font-semibold flex items-center gap-1.5 whitespace-nowrap shrink-0 transition-colors"
          >
            <Plus className="w-4 h-4" />
            <span>Nova Prova</span>
          </button>

          <button
            type="button"
            onClick={handleCopyCode}
            title="Copiar código da prova"
            className="hidden sm:flex px-3 py-2 rounded-lg bg-slate-50 hover:bg-slate-100 border border-slate-200 text-slate-700 text-xs font-mono font-semibold items-center gap-1.5 whitespace-nowrap shrink-0 transition-colors"
          >
            {copiedCode ? (
              <Check className="w-3.5 h-3.5 text-emerald-600" />
            ) : (
              <Copy className="w-3.5 h-3.5 text-slate-500" />
            )}
            <span>{exam.id}</span>
          </button>

          <button
            type="button"
            onClick={onOpenShareModal}
            className="px-3 py-2 rounded-lg border border-indigo-200 bg-indigo-50 hover:bg-indigo-100 text-indigo-700 text-xs font-semibold flex items-center gap-1.5 whitespace-nowrap shrink-0 transition-colors"
          >
            <QrCode className="w-3.5 h-3.5" />
            <span>Abrir no Celular</span>
          </button>
        </div>

        <div className="flex items-center gap-2.5">
          <button
            type="button"
            disabled={isSaving}
            onClick={() => onSaveExam(exam)}
            className="px-4 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 disabled:opacity-60 text-white text-xs font-semibold flex items-center gap-1.5 whitespace-nowrap shrink-0 transition-colors"
          >
            <Save className="w-4 h-4" />
            <span>{isSaving ? 'Salvando...' : isSignedIn ? 'Salvar na Nuvem' : 'Salvar Prova'}</span>
          </button>

          <button
            type="button"
            onClick={() => printAnswerSheetElement(exam.title)}
            className="px-4 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-semibold flex items-center gap-1.5 whitespace-nowrap shrink-0 transition-colors"
          >
            <Printer className="w-4 h-4" />
            <span>Imprimir A5</span>
          </button>
        </div>
      </div>

      {/* Layout Principal em 2 Colunas */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Coluna Esquerda: Configuração + Gabarito */}
        <div className="lg:col-span-7 space-y-6">
          <section className="bg-white rounded-xl p-5 border border-slate-200 space-y-4">
            <div className="flex items-center justify-between border-b border-slate-100 pb-3">
              <div>
                <h1 className="text-base font-bold text-slate-900">Configuração da Avaliação</h1>
                <p className="text-xs text-slate-500 mt-0.5">
                  Defina os dados do cabeçalho, nota máxima e total de questões
                </p>
              </div>
              <span className="text-xs font-mono font-semibold text-slate-500 tabular-nums">
                {currentQCount} questões
              </span>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div className="sm:col-span-2">
                <label
                  htmlFor="exam-title"
                  className="block text-xs font-semibold text-slate-700 mb-1.5"
                >
                  Título da Prova
                </label>
                <input
                  id="exam-title"
                  type="text"
                  maxLength={LIMITS.TITLE_MAX}
                  value={exam.title}
                  onChange={(e) => handleFieldChange('title', e.target.value)}
                  placeholder="Ex: Avaliação Bimestral de Matemática"
                  className="w-full px-3.5 py-2.5 rounded-lg border border-slate-300 text-sm focus:ring-2 focus:ring-indigo-500 focus:border-indigo-500 outline-none"
                />
              </div>

              <div>
                <label
                  htmlFor="exam-subject"
                  className="block text-xs font-semibold text-slate-700 mb-1.5"
                >
                  Disciplina
                </label>
                <input
                  id="exam-subject"
                  type="text"
                  maxLength={LIMITS.SUBJECT_MAX}
                  value={exam.subject}
                  onChange={(e) => handleFieldChange('subject', e.target.value)}
                  placeholder="Ex: Matemática"
                  className="w-full px-3.5 py-2.5 rounded-lg border border-slate-300 text-sm focus:ring-2 focus:ring-indigo-500 focus:border-indigo-500 outline-none"
                />
              </div>

              <div>
                <label
                  htmlFor="exam-class"
                  className="block text-xs font-semibold text-slate-700 mb-1.5"
                >
                  Turma
                </label>
                <input
                  id="exam-class"
                  type="text"
                  maxLength={LIMITS.CLASS_MAX}
                  value={exam.studentClass}
                  onChange={(e) => handleFieldChange('studentClass', e.target.value)}
                  placeholder="Ex: 9º Ano B"
                  className="w-full px-3.5 py-2.5 rounded-lg border border-slate-300 text-sm focus:ring-2 focus:ring-indigo-500 focus:border-indigo-500 outline-none"
                />
              </div>

              <div>
                <label
                  htmlFor="exam-total-score"
                  className="block text-xs font-semibold text-slate-700 mb-1.5"
                >
                  Nota Máxima
                </label>
                <input
                  id="exam-total-score"
                  type="number"
                  step="0.5"
                  min={LIMITS.TOTAL_SCORE_MIN}
                  max={LIMITS.TOTAL_SCORE_MAX}
                  value={exam.totalScore}
                  onChange={(e) => {
                    const val = parseFloat(e.target.value);
                    handleFieldChange(
                      'totalScore',
                      isNaN(val) ? 10 : Math.min(LIMITS.TOTAL_SCORE_MAX, Math.max(1, val))
                    );
                  }}
                  className="w-full px-3.5 py-2.5 rounded-lg border border-slate-300 text-sm font-mono tabular-nums focus:ring-2 focus:ring-indigo-500 outline-none"
                />
              </div>

              <div>
                <label
                  htmlFor="exam-q-count"
                  className="block text-xs font-semibold text-slate-700 mb-1.5"
                >
                  Quantidade de Questões ({LIMITS.QUESTIONS_MIN} a {LIMITS.QUESTIONS_MAX})
                </label>
                <div className="flex items-center gap-2">
                  <input
                    id="exam-q-count"
                    type="number"
                    min={LIMITS.QUESTIONS_MIN}
                    max={LIMITS.QUESTIONS_MAX}
                    value={questionCountInput}
                    onChange={(e) => setQuestionCountInput(e.target.value)}
                    className="w-full px-3.5 py-2.5 rounded-lg border border-slate-300 text-sm font-mono font-semibold tabular-nums focus:ring-2 focus:ring-indigo-500 outline-none"
                  />
                  <button
                    type="button"
                    onClick={handleApplyQuestionCount}
                    className="px-4 py-2.5 rounded-lg bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold whitespace-nowrap shrink-0 transition-colors"
                  >
                    Atualizar
                  </button>
                </div>
              </div>
            </div>
          </section>

          {/* Gabarito Oficial */}
          <section className="bg-white rounded-xl p-5 border border-slate-200 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-3">
              <div>
                <h2 className="text-base font-bold text-slate-900">Gabarito Oficial</h2>
                <p className="text-xs text-slate-500 mt-0.5">
                  Alterne entre Objetiva (A–E) ou Aberta (32 caixas maiúsculas) por questão
                </p>
              </div>
              <button
                type="button"
                onClick={handleFillTestKey}
                className="px-3 py-1.5 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-semibold flex items-center gap-1.5 whitespace-nowrap transition-colors"
              >
                <Shuffle className="w-3.5 h-3.5" />
                <span>Preencher Teste</span>
              </button>
            </div>

            <div className="divide-y divide-slate-100 max-h-[540px] overflow-y-auto pr-1">
              {exam.questions.map((q, idx) => {
                const isOpen = q.type === 'open';
                return (
                  <div key={q.num} className="py-3 first:pt-1 last:pb-1 space-y-2.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2.5">
                        <span className="w-8 h-8 rounded-lg bg-slate-900 text-white text-xs font-mono font-bold flex items-center justify-center shrink-0 tabular-nums">
                          {String(q.num).padStart(2, '0')}
                        </span>

                        <div className="inline-flex rounded-lg bg-slate-100 p-0.5 border border-slate-200">
                          <button
                            type="button"
                            onClick={() => handleQuestionType(idx, 'objective')}
                            className={`px-2.5 py-1 rounded-md text-xs font-semibold transition-colors ${
                              !isOpen
                                ? 'bg-white text-slate-900 shadow-xs'
                                : 'text-slate-600 hover:text-slate-900'
                            }`}
                          >
                            Objetiva
                          </button>
                          <button
                            type="button"
                            onClick={() => handleQuestionType(idx, 'open')}
                            className={`px-2.5 py-1 rounded-md text-xs font-semibold transition-colors ${
                              isOpen
                                ? 'bg-indigo-600 text-white shadow-xs'
                                : 'text-slate-600 hover:text-slate-900'
                            }`}
                          >
                            Aberta (32)
                          </button>
                        </div>
                      </div>

                      {!isOpen ? (
                        <div className="flex items-center gap-1.5">
                          {OPTIONS.map((opt) => (
                            <button
                              key={opt}
                              type="button"
                              onClick={() => handleQuestionAnswer(idx, opt)}
                              className={`w-10 h-10 rounded-lg text-xs font-bold border transition-colors ${
                                q.answer === opt
                                  ? 'bg-emerald-600 border-emerald-600 text-white'
                                  : 'bg-white border-slate-300 text-slate-700 hover:border-indigo-400'
                              }`}
                            >
                              {opt}
                            </button>
                          ))}
                        </div>
                      ) : (
                        <span className="text-xs font-medium text-indigo-700">
                          Grade de 32 quadrículos
                        </span>
                      )}
                    </div>

                    {isOpen && (
                      <div className="pl-10">
                        <div className="flex items-center justify-between mb-1">
                          <span className="text-xs font-medium text-slate-600">
                            Resposta esperada / palavras-chave
                          </span>
                          <span className="text-xs font-mono text-slate-500 tabular-nums">
                            {q.expectedAnswer.length}/{LIMITS.OPEN_ANSWER_MAX}
                          </span>
                        </div>
                        <input
                          type="text"
                          maxLength={LIMITS.OPEN_ANSWER_MAX}
                          value={q.expectedAnswer}
                          onChange={(e) => handleExpectedOpenAnswer(idx, e.target.value)}
                          placeholder="EX: FOTOSSINTESE / BRASIL"
                          className="w-full px-3 py-2 rounded-lg border border-slate-300 bg-slate-50 text-xs font-mono font-semibold uppercase text-slate-900 focus:bg-white focus:ring-2 focus:ring-indigo-500 outline-none"
                        />
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </section>
        </div>

        {/* Coluna Direita: Prévia do Cartão A5 */}
        <div className="lg:col-span-5 space-y-3">
          <div className="bg-white px-4 py-3 rounded-xl border border-slate-200 flex items-center justify-between">
            <div>
              <h3 className="text-sm font-bold text-slate-900">Prévia do Cartão-Resposta</h3>
              <p className="text-xs text-slate-500">Formato A5 · 148 × 210 mm · QR Code central</p>
            </div>
            <button
              type="button"
              onClick={() => printAnswerSheetElement(exam.title)}
              className="px-3.5 py-2 rounded-lg bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold flex items-center gap-1.5 whitespace-nowrap shrink-0 transition-colors"
            >
              <Printer className="w-3.5 h-3.5" />
              <span>Imprimir</span>
            </button>
          </div>

          <div className="bg-slate-200/70 p-4 rounded-xl flex justify-center overflow-x-auto">
            <AnswerSheetA5 exam={exam} />
          </div>
        </div>
      </div>
    </div>
  );
}
