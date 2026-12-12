import { useEffect, useMemo, useState } from 'react';
import {
  Download,
  FileBarChart2,
  FileDown,
  FileSpreadsheet,
  Image as ImageIcon,
  Search,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import type { Exam, ExamResult } from '../types';
import { getExamPhotoIds, getSheetPhoto } from '../lib/photoStore';
import {
  downloadClassReportPdf,
  downloadExamResultsCsv,
  downloadStudentResultPdf,
} from '../lib/reportExport';
import { CorrectionReportModal } from './CorrectionReportModal';
import { AnswerBadges } from './AnswerBadges';

interface ResultsTabProps {
  exam: Exam;
  allExams: Exam[];
  results: ExamResult[];
  autoOpenReport?: boolean;
  onReportOpened?: () => void;
  onDeleteResult: (resultId: string) => void;
  onClearExamResults: () => void;
  onImportBackup: (data: { exams?: Exam[]; results?: ExamResult[] }) => Promise<void>;
  onGoToScanner: () => void;
  onNotify: (msg: string, type: 'success' | 'error' | 'info' | 'warning') => void;
}

type SortMode = 'recent' | 'score-desc' | 'name-asc';

export function ResultsTab({
  exam,
  allExams,
  results,
  autoOpenReport = false,
  onReportOpened,
  onDeleteResult,
  onClearExamResults,
  onImportBackup,
  onGoToScanner,
  onNotify,
}: ResultsTabProps) {
  const [searchQuery, setSearchQuery] = useState('');
  const [sortMode, setSortMode] = useState<SortMode>('recent');
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [reportOpen, setReportOpen] = useState(false);
  const [photoIds, setPhotoIds] = useState<Set<string>>(() => new Set());
  const [viewingPhoto, setViewingPhoto] = useState<{
    result: ExamResult;
    dataUrl: string;
  } | null>(null);

  const examResults = useMemo(
    () => results.filter((r) => r.examId === exam.id),
    [results, exam.id]
  );

  useEffect(() => {
    let active = true;
    void getExamPhotoIds(exam.id).then((ids) => {
      if (active) setPhotoIds(ids);
    });
    return () => {
      active = false;
    };
  }, [exam.id, examResults.length]);

  useEffect(() => {
    if (autoOpenReport) {
      setReportOpen(true);
      onReportOpened?.();
    }
  }, [autoOpenReport, onReportOpened]);

  const handleOpenPhoto = async (result: ExamResult) => {
    const stored = await getSheetPhoto(result.id);
    if (!stored) {
      onNotify('A foto deste cartão não está salva neste aparelho.', 'info');
      return;
    }
    setViewingPhoto({ result, dataUrl: stored.dataUrl });
  };

  const filteredResults = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const filtered = q
      ? examResults.filter(
          (r) =>
            r.studentName.toLowerCase().includes(q) ||
            (r.studentCode || '').toLowerCase().includes(q)
        )
      : [...examResults];

    if (sortMode === 'score-desc') {
      filtered.sort((a, b) => b.score - a.score);
    } else if (sortMode === 'name-asc') {
      filtered.sort((a, b) => a.studentName.localeCompare(b.studentName, 'pt-BR'));
    } else {
      filtered.sort((a, b) => (b.createdAtMs || 0) - (a.createdAtMs || 0));
    }
    return filtered;
  }, [examResults, searchQuery, sortMode]);

  const stats = useMemo(() => {
    if (examResults.length === 0) {
      return { count: 0, avg: 0, max: 0, min: 0 };
    }
    const scores = examResults.map((r) => r.score);
    const sum = scores.reduce((acc, s) => acc + s, 0);
    return {
      count: examResults.length,
      avg: sum / examResults.length,
      max: Math.max(...scores),
      min: Math.min(...scores),
    };
  }, [examResults]);

  const questionAccuracy = useMemo(() => {
    if (examResults.length === 0) return [];
    return exam.questions.map((q) => {
      let hits = 0;
      examResults.forEach((r) => {
        const found = r.answers.find((a) => a.num === q.num);
        if (q.type === 'open') {
          if (found && (found.openScore || 0) >= 0.7) hits += 1;
        } else if (found && found.selected === q.answer) {
          hits += 1;
        }
      });
      const pct = Math.round((hits / examResults.length) * 100);
      return { q, hits, pct };
    });
  }, [exam.questions, examResults]);

  const handleExportCsv = () => {
    if (examResults.length === 0) {
      onNotify('Nenhum resultado para exportar nesta prova.', 'warning');
      return;
    }
    downloadExamResultsCsv(exam, examResults);
    onNotify('Planilha baixada com gabarito, acertos, erros e pontuação!', 'success');
  };

  const handleDownloadClassPdf = () => {
    if (examResults.length === 0) {
      onNotify('Nenhum resultado para gerar o PDF nesta prova.', 'warning');
      return;
    }
    downloadClassReportPdf(exam, examResults);
    onNotify('Relatório da turma em PDF baixado!', 'success');
  };

  const handleDownloadStudentPdf = async (result: ExamResult) => {
    const stored = await getSheetPhoto(result.id);
    downloadStudentResultPdf(exam, result, { photoDataUrl: stored?.dataUrl || null });
    onNotify(`Comprovante PDF de ${result.studentName} baixado!`, 'success');
  };

  const handleExportJson = () => {
    const payload = {
      exams: allExams,
      results,
      exportedAt: new Date().toISOString(),
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], {
      type: 'application/json',
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `backup_prova_flash_${Date.now()}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleImportJson = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = async (ev) => {
      try {
        const raw = ev.target?.result;
        if (typeof raw !== 'string') return;
        const parsed = JSON.parse(raw) as { exams?: Exam[]; results?: ExamResult[] };
        await onImportBackup(parsed);
      } catch {
        onNotify('Arquivo JSON inválido.', 'error');
      }
    };
    reader.readAsText(file);
    e.target.value = '';
  };

  return (
    <div className="space-y-6">
      {/* Cabeçalho e Exportações */}
      <div className="bg-white rounded-xl p-5 border border-slate-200 flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-base font-bold text-slate-900">Desempenho da Turma</h1>
          <p className="text-xs text-slate-500 mt-0.5">
            {exam.title} <span aria-hidden="true">·</span> {exam.subject}{' '}
            <span aria-hidden="true">·</span> {exam.studentClass}
          </p>
        </div>

        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            disabled={examResults.length === 0}
            onClick={() => setReportOpen(true)}
            className="px-4 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 text-white text-xs font-semibold flex items-center gap-1.5 whitespace-nowrap transition-colors"
          >
            <FileBarChart2 className="w-4 h-4" />
            <span>Relatório Completo</span>
          </button>

          <button
            type="button"
            disabled={examResults.length === 0}
            onClick={handleDownloadClassPdf}
            className="px-3.5 py-2 rounded-lg bg-slate-900 hover:bg-slate-800 disabled:opacity-50 text-white text-xs font-semibold flex items-center gap-1.5 whitespace-nowrap transition-colors"
          >
            <FileDown className="w-4 h-4" />
            <span>Baixar PDF</span>
          </button>

          <button
            type="button"
            disabled={examResults.length === 0}
            onClick={handleExportCsv}
            className="px-3.5 py-2 rounded-lg bg-emerald-50 hover:bg-emerald-100 disabled:opacity-50 text-emerald-800 border border-emerald-200 text-xs font-semibold flex items-center gap-1.5 whitespace-nowrap transition-colors"
          >
            <FileSpreadsheet className="w-4 h-4" />
            <span>Baixar Planilha</span>
          </button>

          <button
            type="button"
            onClick={handleExportJson}
            className="px-3.5 py-2 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-semibold flex items-center gap-1.5 whitespace-nowrap transition-colors"
          >
            <Download className="w-4 h-4" />
            <span>Backup JSON</span>
          </button>

          <label className="px-3.5 py-2 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-semibold flex items-center gap-1.5 cursor-pointer whitespace-nowrap transition-colors">
            <Upload className="w-4 h-4" />
            <span>Importar JSON</span>
            <input type="file" accept=".json" onChange={handleImportJson} className="hidden" />
          </label>

          {examResults.length > 0 && (
            <button
              type="button"
              onClick={onClearExamResults}
              className="px-3.5 py-2 rounded-lg bg-rose-50 hover:bg-rose-100 text-rose-700 border border-rose-200 text-xs font-semibold flex items-center gap-1.5 whitespace-nowrap transition-colors"
            >
              <Trash2 className="w-4 h-4" />
              <span>Limpar Turma</span>
            </button>
          )}
        </div>
      </div>

      {/* KPI Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-white rounded-xl p-4 border border-slate-200">
          <p className="text-xs font-medium text-slate-500">Provas Corrigidas</p>
          <p className="text-2xl font-extrabold text-slate-900 font-mono tabular-nums mt-1">
            {stats.count}
          </p>
        </div>
        <div className="bg-white rounded-xl p-4 border border-slate-200">
          <p className="text-xs font-medium text-slate-500">Média da Turma</p>
          <p className="text-2xl font-extrabold text-indigo-700 font-mono tabular-nums mt-1">
            {stats.avg.toFixed(1)}
          </p>
        </div>
        <div className="bg-white rounded-xl p-4 border border-slate-200">
          <p className="text-xs font-medium text-slate-500">Maior Nota</p>
          <p className="text-2xl font-extrabold text-emerald-700 font-mono tabular-nums mt-1">
            {stats.max.toFixed(1)}
          </p>
        </div>
        <div className="bg-white rounded-xl p-4 border border-slate-200">
          <p className="text-xs font-medium text-slate-500">Menor Nota</p>
          <p className="text-2xl font-extrabold text-rose-700 font-mono tabular-nums mt-1">
            {stats.min.toFixed(1)}
          </p>
        </div>
      </div>

      {/* Detalhamento */}
      {examResults.length === 0 ? (
        <div className="bg-white rounded-xl border border-slate-200 p-10 text-center space-y-3">
          <p className="text-sm font-semibold text-slate-800">
            Nenhuma prova corrigida ainda para "{exam.title}"
          </p>
          <p className="text-xs text-slate-500 max-w-md mx-auto">
            Fotografe ou envie os cartões-resposta na aba de leitura óptica para acompanhar as
            notas e gerar o relatório completo da turma.
          </p>
          <button
            type="button"
            onClick={onGoToScanner}
            className="mt-2 px-5 py-2.5 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-semibold transition-colors"
          >
            Ir para Corrigir Prova
          </button>
        </div>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          {/* Taxa de Acerto por Questão */}
          <div className="lg:col-span-5 bg-white rounded-xl p-5 border border-slate-200 space-y-4">
            <h2 className="text-sm font-bold text-slate-900 border-b border-slate-100 pb-3">
              Taxa de Acerto por Questão
            </h2>
            <div className="space-y-3.5 max-h-[460px] overflow-y-auto pr-1">
              {questionAccuracy.map(({ q, hits, pct }) => {
                const statusLabel = pct >= 70 ? 'Forte' : pct >= 40 ? 'Atenção' : 'Crítica';
                const barClass =
                  pct >= 70 ? 'bg-emerald-600' : pct >= 40 ? 'bg-amber-500' : 'bg-rose-600';
                return (
                  <div key={q.num} className="space-y-1.5">
                    <div className="flex justify-between items-center text-xs">
                      <span className="font-semibold text-slate-800">
                        Questão {String(q.num).padStart(2, '0')}{' '}
                        <span className="text-slate-500 font-normal">
                          ({q.type === 'open' ? 'Aberta' : `Gab ${q.answer}`})
                        </span>
                      </span>
                      <span className="font-mono text-slate-700 tabular-nums">
                        {statusLabel} · {pct}% ({hits}/{stats.count})
                      </span>
                    </div>
                    <div className="w-full h-2 bg-slate-100 rounded-full overflow-hidden">
                      <div
                        className={`${barClass} h-full rounded-full transition-all`}
                        style={{ width: `${pct}%` }}
                      />
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          {/* Lista de Notas dos Alunos */}
          <div className="lg:col-span-7 bg-white rounded-xl p-5 border border-slate-200 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 pb-3">
              <h2 className="text-sm font-bold text-slate-900">Notas dos Alunos</h2>

              <div className="flex items-center gap-2 flex-wrap">
                <div className="relative">
                  <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder="Buscar aluno..."
                    className="pl-8 pr-3 py-1.5 rounded-lg border border-slate-300 text-xs focus:ring-2 focus:ring-indigo-500 outline-none w-44"
                  />
                </div>

                <select
                  aria-label="Ordenar resultados"
                  value={sortMode}
                  onChange={(e) => setSortMode(e.target.value as SortMode)}
                  className="px-2.5 py-1.5 rounded-lg border border-slate-300 text-xs font-medium bg-white focus:ring-2 focus:ring-indigo-500 outline-none"
                >
                  <option value="recent">Mais recentes</option>
                  <option value="score-desc">Maior nota</option>
                  <option value="name-asc">Ordem alfabética</option>
                </select>
              </div>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-slate-200 text-xs font-semibold text-slate-500">
                    <th className="py-2.5 px-2">Aluno</th>
                    <th className="py-2.5 px-2 text-right">Acertos</th>
                    <th className="py-2.5 px-2 text-right">Nota</th>
                    <th className="py-2.5 px-2 text-right">Ações</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 text-xs sm:text-sm">
                  {filteredResults.map((r) => {
                    const passed = r.score >= r.totalScore * 0.6;
                    const isExpanded = expandedId === r.id;
                    const hasPhoto = photoIds.has(r.id);
                    return (
                      <tr key={r.id} className="hover:bg-slate-50 align-top">
                        <td className="py-3 px-2">
                          <button
                            type="button"
                            onClick={() => setExpandedId(isExpanded ? null : r.id)}
                            className="text-left font-semibold text-slate-900 hover:text-indigo-600 transition-colors"
                          >
                            {r.studentName}
                          </button>
                          {r.studentCode && (
                            <span className="ml-2 text-xs font-mono text-slate-500">
                              #{r.studentCode}
                            </span>
                          )}
                          <div className="mt-2">
                            <AnswerBadges
                              answers={r.answers}
                              questions={exam.questions}
                              showOpenDetails={isExpanded}
                            />
                          </div>
                        </td>
                        <td className="py-3 px-2 text-right font-mono text-slate-700 tabular-nums">
                          {r.correctCount}/{r.totalQuestions}
                        </td>
                        <td className="py-3 px-2 text-right font-mono font-bold tabular-nums">
                          <span className={passed ? 'text-emerald-700' : 'text-rose-700'}>
                            {r.score.toFixed(1)}
                          </span>
                        </td>
                        <td className="py-3 px-2 text-right whitespace-nowrap">
                          <div className="inline-flex items-center gap-1">
                            <button
                              type="button"
                              onClick={() => void handleDownloadStudentPdf(r)}
                              title="Baixar comprovante da prova corrigida em PDF"
                              className="inline-flex items-center gap-1 px-2 py-1 rounded-md bg-slate-100 hover:bg-slate-200 text-slate-800 text-[11px] font-semibold transition-colors"
                            >
                              <FileDown className="w-3.5 h-3.5" />
                              <span>PDF</span>
                            </button>
                            {hasPhoto && (
                              <button
                                type="button"
                                onClick={() => void handleOpenPhoto(r)}
                                title="Ver foto do cartão"
                                className="p-1.5 rounded-lg text-indigo-600 hover:bg-indigo-50 transition-colors"
                              >
                                <ImageIcon className="w-4 h-4" />
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() => onDeleteResult(r.id)}
                              title="Excluir nota"
                              className="p-1.5 rounded-lg text-slate-400 hover:text-rose-600 hover:bg-rose-50 transition-colors"
                            >
                              <Trash2 className="w-4 h-4" />
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      <CorrectionReportModal
        isOpen={reportOpen}
        exam={exam}
        examResults={examResults}
        photoIds={photoIds}
        onViewPhoto={(res) => void handleOpenPhoto(res)}
        onNotify={onNotify}
        onClose={() => setReportOpen(false)}
      />

      {viewingPhoto && (
        <div className="fixed inset-0 z-[60] bg-slate-950/80 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-xl max-w-xl w-full max-h-[90vh] flex flex-col overflow-hidden border border-slate-200 shadow-2xl">
            <div className="px-4 py-3 border-b border-slate-200 flex items-center justify-between gap-3">
              <div>
                <h3 className="text-sm font-bold text-slate-900">
                  {viewingPhoto.result.studentName}
                </h3>
                <p className="text-xs text-slate-500">
                  Nota: <strong>{viewingPhoto.result.score.toFixed(1)}</strong> · Acertos:{' '}
                  {viewingPhoto.result.correctCount}/{viewingPhoto.result.totalQuestions}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setViewingPhoto(null)}
                aria-label="Fechar foto"
                className="p-1.5 rounded-lg text-slate-500 hover:text-slate-900 hover:bg-slate-100"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="flex-1 overflow-auto bg-slate-950 p-3 flex items-center justify-center">
              <img
                src={viewingPhoto.dataUrl}
                alt={`Cartão de ${viewingPhoto.result.studentName}`}
                className="max-w-full max-h-[72vh] object-contain rounded"
              />
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
