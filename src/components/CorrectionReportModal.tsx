import { useMemo, useState } from 'react';
import {
  Check,
  Copy,
  FileDown,
  FileSpreadsheet,
  Image as ImageIcon,
  Printer,
  X,
} from 'lucide-react';
import type { Exam, ExamResult } from '../types';
import { getSheetPhoto } from '../lib/photoStore';
import {
  downloadClassReportPdf,
  downloadExamResultsCsv,
  downloadStudentResultPdf,
} from '../lib/reportExport';
import { AnswerBadges } from './AnswerBadges';

interface CorrectionReportModalProps {
  isOpen: boolean;
  exam: Exam;
  examResults: ExamResult[];
  photoIds: Set<string>;
  onViewPhoto: (result: ExamResult) => void;
  onNotify: (msg: string, type: 'success' | 'error' | 'info' | 'warning') => void;
  onClose: () => void;
}

type ReportSortMode = 'name-asc' | 'score-desc' | 'recent';

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function CorrectionReportModal({
  isOpen,
  exam,
  examResults,
  photoIds,
  onViewPhoto,
  onNotify,
  onClose,
}: CorrectionReportModalProps) {
  const [passPercent, setPassPercent] = useState<number>(60);
  const [sortMode, setSortMode] = useState<ReportSortMode>('name-asc');
  const [includeAnswersDetail, setIncludeAnswersDetail] = useState<boolean>(true);
  const [copiedSummary, setCopiedSummary] = useState(false);

  const sortedResults = useMemo(() => {
    const list = [...examResults];
    if (sortMode === 'score-desc') {
      list.sort((a, b) => b.score - a.score);
    } else if (sortMode === 'recent') {
      list.sort((a, b) => (b.createdAtMs || 0) - (a.createdAtMs || 0));
    } else {
      list.sort((a, b) => a.studentName.localeCompare(b.studentName, 'pt-BR'));
    }
    return list;
  }, [examResults, sortMode]);

  const reportStats = useMemo(() => {
    const count = examResults.length;
    if (count === 0) {
      return {
        count: 0,
        avg: 0,
        max: 0,
        min: 0,
        approvedCount: 0,
        approvalRate: 0,
        passScore: (exam.totalScore * passPercent) / 100,
        bands: { excellent: 0, good: 0, attention: 0, critical: 0 },
      };
    }

    const passScore = (exam.totalScore * passPercent) / 100;
    let sum = 0;
    let max = -Infinity;
    let min = Infinity;
    let approvedCount = 0;
    const bands = { excellent: 0, good: 0, attention: 0, critical: 0 };

    for (const r of examResults) {
      sum += r.score;
      if (r.score > max) max = r.score;
      if (r.score < min) min = r.score;
      if (r.score >= passScore) approvedCount += 1;

      const pct = r.totalScore > 0 ? (r.score / r.totalScore) * 100 : 0;
      if (pct >= 80) bands.excellent += 1;
      else if (pct >= 60) bands.good += 1;
      else if (pct >= 40) bands.attention += 1;
      else bands.critical += 1;
    }

    return {
      count,
      avg: sum / count,
      max,
      min,
      approvedCount,
      approvalRate: Math.round((approvedCount / count) * 100),
      passScore,
      bands,
    };
  }, [exam.totalScore, examResults, passPercent]);

  const questionDiagnostics = useMemo(() => {
    const total = examResults.length;
    if (total === 0) return [];

    return exam.questions.map((q) => {
      let hits = 0;
      const wrongCounts: Record<string, number> = {};

      for (const r of examResults) {
        const ans = r.answers.find((a) => a.num === q.num);
        if (q.type === 'open') {
          if (ans && (ans.openScore || 0) >= 0.7) hits += 1;
        } else {
          if (ans && ans.selected === q.answer) {
            hits += 1;
          } else {
            const wrongKey = ans?.selected ? ans.selected : 'Em branco';
            wrongCounts[wrongKey] = (wrongCounts[wrongKey] || 0) + 1;
          }
        }
      }

      const pct = Math.round((hits / total) * 100);
      let topDistractor = '';
      let topDistractorCount = 0;
      for (const [opt, c] of Object.entries(wrongCounts)) {
        if (c > topDistractorCount) {
          topDistractorCount = c;
          topDistractor = opt;
        }
      }

      return {
        q,
        hits,
        pct,
        topDistractor:
          topDistractorCount > 0 ? `${topDistractor} (${topDistractorCount})` : '—',
      };
    });
  }, [exam.questions, examResults]);

  if (!isOpen) return null;

  const generatedAtStr = new Date().toLocaleString('pt-BR', {
    dateStyle: 'short',
    timeStyle: 'short',
  });

  const handleCopySummary = async () => {
    const lines = [
      `RELATÓRIO DE CORREÇÕES — ${exam.title} (${exam.id})`,
      `Disciplina: ${exam.subject} | Turma: ${exam.studentClass} | Nota Máxima: ${exam.totalScore}`,
      `Emitido em: ${generatedAtStr}`,
      '',
      `RESUMO DA TURMA:`,
      `- Provas corrigidas: ${reportStats.count}`,
      `- Média da turma: ${reportStats.avg.toFixed(1)}`,
      `- Aprovação (>= ${reportStats.passScore.toFixed(1)}): ${reportStats.approvedCount}/${reportStats.count} (${reportStats.approvalRate}%)`,
      `- Maior nota: ${reportStats.max.toFixed(1)} | Menor nota: ${reportStats.min.toFixed(1)}`,
      '',
      `NOTAS DOS ALUNOS:`,
      ...sortedResults.map((r, idx) => {
        const passed = r.score >= reportStats.passScore ? 'Aprovado' : 'Abaixo da média';
        return `${idx + 1}. ${r.studentName}${r.studentCode ? ` (#${r.studentCode})` : ''} — ${r.score.toFixed(1)}/${r.totalScore} (${r.correctCount}/${r.totalQuestions} acertos · ${passed})`;
      }),
    ];

    try {
      await navigator.clipboard.writeText(lines.join('\n'));
      setCopiedSummary(true);
      onNotify('Resumo do relatório copiado para a área de transferência!', 'success');
      setTimeout(() => setCopiedSummary(false), 2500);
    } catch {
      onNotify('Não foi possível copiar automaticamente.', 'warning');
    }
  };

  const handlePrintReport = () => {
    const studentRowsHtml = sortedResults
      .map((r, idx) => {
        const passed = r.score >= reportStats.passScore;
        const detailsHtml = includeAnswersDetail
          ? `<div class="ans-strip">${r.answers
              .map((ans, qIdx) => {
                const q = exam.questions[qIdx];
                if (!q) return '';
                const num = Number(ans.num) || qIdx + 1;
                if (q.type === 'open') {
                  const ok = (ans.openScore || 0) >= 0.7;
                  const gab = escapeHtml((q.expectedAnswer || 'Livre').slice(0, 14));
                  return `<span class="ans-tag ${ok ? 'ok' : 'err'}">${num}. ${Math.round((ans.openScore || 0) * 100)}% (Gab:${gab}) ${ok ? '✓' : '✗'}</span>`;
                }
                const ok = ans.selected !== '' && ans.selected === q.answer;
                return `<span class="ans-tag ${ok ? 'ok' : 'err'}">${num}. ${escapeHtml(ans.selected || '-')} (Gab:${escapeHtml(q.answer)}) ${ok ? '✓' : '✗'}</span>`;
              })
              .join('')}</div>`
          : '';

        return `
          <tr>
            <td class="num">${idx + 1}</td>
            <td>
              <div class="stu-name">${escapeHtml(r.studentName)}${
                r.studentCode ? ` <span class="stu-code">#${escapeHtml(r.studentCode)}</span>` : ''
              }</div>
              ${detailsHtml}
            </td>
            <td class="num">${r.correctCount}/${r.totalQuestions}</td>
            <td class="num bold ${passed ? 'ok-txt' : 'err-txt'}">${r.score.toFixed(1)}</td>
            <td class="status ${passed ? 'ok-txt' : 'err-txt'}">${
              passed ? 'Aprovado' : 'Abaixo da média'
            }</td>
          </tr>
        `;
      })
      .join('');

    const questionRowsHtml = questionDiagnostics
      .map(({ q, hits, pct, topDistractor }) => {
        const level = pct >= 70 ? 'Forte' : pct >= 40 ? 'Atenção' : 'Crítica';
        const levelCls = pct >= 70 ? 'ok-txt' : pct >= 40 ? 'warn-txt' : 'err-txt';
        return `
          <tr>
            <td class="num bold">Q${String(q.num).padStart(2, '0')}</td>
            <td>${q.type === 'open' ? 'Aberta' : 'Objetiva'}</td>
            <td class="bold">${escapeHtml(
              q.type === 'open' ? q.expectedAnswer || 'Livre' : q.answer
            )}</td>
            <td class="num">${hits}/${reportStats.count}</td>
            <td class="num bold ${levelCls}">${pct}% (${level})</td>
            <td>${escapeHtml(topDistractor)}</td>
          </tr>
        `;
      })
      .join('');

    const printHtml = `<!DOCTYPE html>
<html lang="pt-BR">
<head>
  <meta charset="UTF-8" />
  <title>Relatório de Correções - ${escapeHtml(exam.title)}</title>
  <style>
    @page { size: A4 portrait; margin: 12mm; }
    * { box-sizing: border-box; }
    body {
      font-family: 'Plus Jakarta Sans', Arial, sans-serif;
      color: #0f172a;
      margin: 0;
      padding: 0;
      font-size: 11px;
      line-height: 1.4;
      -webkit-print-color-adjust: exact;
      print-color-adjust: exact;
    }
    .header {
      border-bottom: 2px solid #0f172a;
      padding-bottom: 10px;
      margin-bottom: 14px;
      display: flex;
      justify-content: space-between;
      align-items: flex-end;
      gap: 12px;
    }
    .kicker { font-size: 9px; font-weight: 700; text-transform: uppercase; letter-spacing: 0.08em; color: #4f46e5; margin: 0 0 2px 0; }
    h1 { font-size: 18px; margin: 0 0 4px 0; font-weight: 800; }
    .meta { font-size: 11px; color: #334155; margin: 0; }
    .date-box { text-align: right; font-size: 10px; color: #475569; }
    .kpis { display: grid; grid-template-columns: repeat(4, 1fr); gap: 8px; margin-bottom: 14px; }
    .kpi { border: 1px solid #cbd5e1; border-radius: 6px; padding: 8px 10px; background: #f8fafc; }
    .kpi-label { font-size: 9.5px; color: #64748b; font-weight: 600; text-transform: uppercase; }
    .kpi-val { font-size: 16px; font-weight: 800; margin-top: 2px; font-family: monospace; }
    .bands { display: grid; grid-template-columns: repeat(4, 1fr); gap: 8px; margin-bottom: 16px; }
    .band { border: 1px solid #e2e8f0; border-radius: 6px; padding: 6px 8px; font-size: 10px; }
    h2 { font-size: 12.5px; font-weight: 800; margin: 14px 0 6px 0; text-transform: uppercase; letter-spacing: 0.03em; color: #1e293b; border-bottom: 1px solid #e2e8f0; padding-bottom: 4px; }
    table { width: 100%; border-collapse: collapse; margin-bottom: 14px; }
    th, td { border-bottom: 1px solid #e2e8f0; padding: 6px 6px; text-align: left; vertical-align: top; }
    th { background: #f1f5f9; font-size: 10px; font-weight: 700; color: #334155; text-transform: uppercase; }
    .num { text-align: right; font-family: monospace; white-space: nowrap; }
    .bold { font-weight: 700; }
    .stu-name { font-weight: 700; color: #0f172a; }
    .stu-code { font-family: monospace; font-weight: 500; color: #64748b; font-size: 10px; }
    .ans-strip { display: flex; flex-wrap: wrap; gap: 3px; margin-top: 4px; }
    .ans-tag { font-family: monospace; font-size: 9px; padding: 1px 4px; border-radius: 3px; border: 1px solid #cbd5e1; }
    .ans-tag.ok { background: #ecfdf5; border-color: #a7f3d0; color: #047857; }
    .ans-tag.err { background: #fff1f2; border-color: #fecdd3; color: #be123c; }
    .ok-txt { color: #047857; }
    .warn-txt { color: #b45309; }
    .err-txt { color: #be123c; }
    .status { font-weight: 700; white-space: nowrap; }
    .footer { margin-top: 16px; border-top: 1px solid #cbd5e1; padding-top: 8px; font-size: 9.5px; color: #64748b; display: flex; justify-content: space-between; }
  </style>
</head>
<body>
  <div class="header">
    <div>
      <p class="kicker">ProvaFlash · Relatório Oficial de Correções</p>
      <h1>${escapeHtml(exam.title)}</h1>
      <p class="meta">Disciplina: <strong>${escapeHtml(exam.subject)}</strong> · Turma: <strong>${escapeHtml(exam.studentClass)}</strong> · Código: <strong>${escapeHtml(exam.id)}</strong> · Nota Máxima: <strong>${exam.totalScore}</strong></p>
    </div>
    <div class="date-box">
      <div>Emitido em ${escapeHtml(generatedAtStr)}</div>
      <div>Nota de aprovação: ${reportStats.passScore.toFixed(1)} (${passPercent}%)</div>
    </div>
  </div>

  <div class="kpis">
    <div class="kpi">
      <div class="kpi-label">Provas Corrigidas</div>
      <div class="kpi-val">${reportStats.count}</div>
    </div>
    <div class="kpi">
      <div class="kpi-label">Média da Turma</div>
      <div class="kpi-val">${reportStats.avg.toFixed(1)}</div>
    </div>
    <div class="kpi">
      <div class="kpi-label">Taxa de Aprovação</div>
      <div class="kpi-val">${reportStats.approvalRate}% (${reportStats.approvedCount}/${reportStats.count})</div>
    </div>
    <div class="kpi">
      <div class="kpi-label">Maior / Menor Nota</div>
      <div class="kpi-val">${reportStats.max.toFixed(1)} / ${reportStats.min.toFixed(1)}</div>
    </div>
  </div>

  <div class="bands">
    <div class="band"><strong>Excelente (≥80%):</strong> ${reportStats.bands.excellent} aluno(s)</div>
    <div class="band"><strong>Satisfatório (60–79%):</strong> ${reportStats.bands.good} aluno(s)</div>
    <div class="band"><strong>Atenção (40–59%):</strong> ${reportStats.bands.attention} aluno(s)</div>
    <div class="band"><strong>Crítico (&lt;40%):</strong> ${reportStats.bands.critical} aluno(s)</div>
  </div>

  <h2>Relação de Correções por Aluno</h2>
  <table>
    <thead>
      <tr>
        <th class="num">#</th>
        <th>Aluno</th>
        <th class="num">Acertos</th>
        <th class="num">Nota</th>
        <th>Situação</th>
      </tr>
    </thead>
    <tbody>
      ${studentRowsHtml}
    </tbody>
  </table>

  <h2>Diagnóstico por Questão</h2>
  <table>
    <thead>
      <tr>
        <th class="num">Questão</th>
        <th>Tipo</th>
        <th>Gabarito Oficial</th>
        <th class="num">Acertos</th>
        <th class="num">Aproveitamento</th>
        <th>Erro Mais Frequente</th>
      </tr>
    </thead>
    <tbody>
      ${questionRowsHtml}
    </tbody>
  </table>

  <div class="footer">
    <span>ProvaFlash · Relatório de Correção Óptica</span>
    <span>Total de ${reportStats.count} aluno(s) avaliado(s)</span>
  </div>

  <script>
    window.onload = function() {
      setTimeout(function() {
        window.focus();
        window.print();
      }, 250);
    };
  <\/script>
</body>
</html>`;

    let iframe = document.getElementById('hidden-report-print-frame') as HTMLIFrameElement | null;
    if (iframe) iframe.remove();
    iframe = document.createElement('iframe');
    iframe.id = 'hidden-report-print-frame';
    iframe.style.position = 'fixed';
    iframe.style.right = '0';
    iframe.style.bottom = '0';
    iframe.style.width = '0';
    iframe.style.height = '0';
    iframe.style.border = '0';
    document.body.appendChild(iframe);

    const frameDoc = iframe.contentWindow?.document;
    if (frameDoc) {
      frameDoc.open();
      frameDoc.write(printHtml);
      frameDoc.close();
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-slate-950/70 backdrop-blur-xs flex items-center justify-center p-3 sm:p-5">
      <div className="bg-white rounded-xl max-w-5xl w-full max-h-[92vh] flex flex-col border border-slate-200 shadow-2xl overflow-hidden">
        {/* Topo fixo do modal */}
        <div className="px-5 py-4 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3 bg-slate-50">
          <div>
            <h2 className="text-base font-bold text-slate-900">
              Relatório Completo das Correções
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              {exam.title} · {exam.studentClass} · Código{' '}
              <span className="font-mono font-semibold">{exam.id}</span>
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => {
                downloadExamResultsCsv(exam, sortedResults, passPercent);
                onNotify('Planilha detalhada baixada!', 'success');
              }}
              disabled={examResults.length === 0}
              className="px-3 py-2 rounded-lg bg-emerald-50 hover:bg-emerald-100 disabled:opacity-50 border border-emerald-200 text-emerald-800 text-xs font-semibold flex items-center gap-1.5 transition-colors"
            >
              <FileSpreadsheet className="w-3.5 h-3.5" />
              <span>Baixar Planilha</span>
            </button>

            <button
              type="button"
              onClick={() => {
                downloadClassReportPdf(exam, examResults, {
                  passPercent,
                  sortMode,
                  includeAnswersDetail,
                });
                onNotify('Relatório em PDF baixado!', 'success');
              }}
              disabled={examResults.length === 0}
              className="px-4 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 text-white text-xs font-semibold flex items-center gap-1.5 transition-colors"
            >
              <FileDown className="w-4 h-4" />
              <span>Baixar PDF</span>
            </button>

            <button
              type="button"
              onClick={handlePrintReport}
              disabled={examResults.length === 0}
              className="px-3 py-2 rounded-lg bg-white hover:bg-slate-100 disabled:opacity-50 border border-slate-300 text-slate-700 text-xs font-semibold flex items-center gap-1.5 transition-colors"
            >
              <Printer className="w-3.5 h-3.5" />
              <span>Imprimir</span>
            </button>

            <button
              type="button"
              onClick={handleCopySummary}
              className="px-3 py-2 rounded-lg bg-white hover:bg-slate-100 border border-slate-300 text-slate-700 text-xs font-semibold flex items-center gap-1.5 transition-colors"
            >
              {copiedSummary ? (
                <Check className="w-3.5 h-3.5 text-emerald-600" />
              ) : (
                <Copy className="w-3.5 h-3.5" />
              )}
              <span>{copiedSummary ? 'Copiado!' : 'Copiar'}</span>
            </button>

            <button
              type="button"
              onClick={onClose}
              aria-label="Fechar relatório"
              className="p-2 rounded-lg text-slate-500 hover:text-slate-900 hover:bg-slate-200/70 transition-colors"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Barra de Opções do Relatório */}
        <div className="px-5 py-3 border-b border-slate-200 bg-white flex flex-wrap items-center gap-4 text-xs">
          <label className="flex items-center gap-2 font-medium text-slate-700">
            <span>Média para aprovação:</span>
            <select
              value={passPercent}
              onChange={(e) => setPassPercent(Number(e.target.value))}
              className="px-2.5 py-1 rounded-md border border-slate-300 bg-white font-semibold"
            >
              <option value={50}>50% ({(exam.totalScore * 0.5).toFixed(1)})</option>
              <option value={60}>60% ({(exam.totalScore * 0.6).toFixed(1)})</option>
              <option value={70}>70% ({(exam.totalScore * 0.7).toFixed(1)})</option>
            </select>
          </label>

          <label className="flex items-center gap-2 font-medium text-slate-700">
            <span>Ordenar alunos:</span>
            <select
              value={sortMode}
              onChange={(e) => setSortMode(e.target.value as ReportSortMode)}
              className="px-2.5 py-1 rounded-md border border-slate-300 bg-white font-semibold"
            >
              <option value="name-asc">Ordem alfabética</option>
              <option value="score-desc">Maior nota</option>
              <option value="recent">Mais recentes</option>
            </select>
          </label>

          <label className="inline-flex items-center gap-2 font-medium text-slate-700 cursor-pointer">
            <input
              type="checkbox"
              checked={includeAnswersDetail}
              onChange={(e) => setIncludeAnswersDetail(e.target.checked)}
              className="w-4 h-4 rounded text-indigo-600 focus:ring-indigo-500"
            />
            <span>Mostrar respostas questão por questão</span>
          </label>
        </div>

        {/* Conteúdo Rolável */}
        <div className="flex-1 overflow-y-auto p-5 space-y-6">
          {examResults.length === 0 ? (
            <div className="py-12 text-center text-xs text-slate-500">
              Ainda não há provas corrigidas para gerar o relatório.
            </div>
          ) : (
            <>
              {/* KPIs */}
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                <div className="bg-slate-50 border border-slate-200 rounded-lg p-3.5">
                  <p className="text-[11px] font-semibold uppercase text-slate-500">
                    Provas Corrigidas
                  </p>
                  <p className="text-xl font-extrabold font-mono text-slate-900 mt-1">
                    {reportStats.count}
                  </p>
                </div>

                <div className="bg-slate-50 border border-slate-200 rounded-lg p-3.5">
                  <p className="text-[11px] font-semibold uppercase text-slate-500">
                    Média da Turma
                  </p>
                  <p className="text-xl font-extrabold font-mono text-indigo-700 mt-1">
                    {reportStats.avg.toFixed(1)}
                  </p>
                </div>

                <div className="bg-slate-50 border border-slate-200 rounded-lg p-3.5">
                  <p className="text-[11px] font-semibold uppercase text-slate-500">
                    Aprovação
                  </p>
                  <p className="text-xl font-extrabold font-mono text-emerald-700 mt-1">
                    {reportStats.approvalRate}%{' '}
                    <span className="text-xs font-medium text-slate-500">
                      ({reportStats.approvedCount}/{reportStats.count})
                    </span>
                  </p>
                </div>

                <div className="bg-slate-50 border border-slate-200 rounded-lg p-3.5">
                  <p className="text-[11px] font-semibold uppercase text-slate-500">
                    Maior / Menor
                  </p>
                  <p className="text-xl font-extrabold font-mono text-slate-900 mt-1">
                    {reportStats.max.toFixed(1)}{' '}
                    <span className="text-slate-400 font-normal">/</span>{' '}
                    <span className="text-rose-700">{reportStats.min.toFixed(1)}</span>
                  </p>
                </div>
              </div>

              {/* Faixas de Desempenho */}
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
                <div className="rounded-lg border border-emerald-200 bg-emerald-50/70 p-3">
                  <span className="font-semibold text-emerald-900">Excelente (≥80%)</span>
                  <p className="text-base font-bold font-mono text-emerald-700 mt-0.5">
                    {reportStats.bands.excellent} aluno(s)
                  </p>
                </div>
                <div className="rounded-lg border border-indigo-200 bg-indigo-50/70 p-3">
                  <span className="font-semibold text-indigo-900">Satisfatório (60–79%)</span>
                  <p className="text-base font-bold font-mono text-indigo-700 mt-0.5">
                    {reportStats.bands.good} aluno(s)
                  </p>
                </div>
                <div className="rounded-lg border border-amber-200 bg-amber-50/70 p-3">
                  <span className="font-semibold text-amber-900">Atenção (40–59%)</span>
                  <p className="text-base font-bold font-mono text-amber-700 mt-0.5">
                    {reportStats.bands.attention} aluno(s)
                  </p>
                </div>
                <div className="rounded-lg border border-rose-200 bg-rose-50/70 p-3">
                  <span className="font-semibold text-rose-900">Crítico (&lt;40%)</span>
                  <p className="text-base font-bold font-mono text-rose-700 mt-0.5">
                    {reportStats.bands.critical} aluno(s)
                  </p>
                </div>
              </div>

              {/* Gabarito Oficial de Comprovação */}
              <div className="rounded-lg border border-indigo-200 bg-indigo-50/70 p-3.5 space-y-1.5">
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                  <span className="font-bold text-indigo-900 uppercase tracking-wide">
                    Gabarito Oficial (Comprovação)
                  </span>
                  <span className="font-mono text-indigo-700 font-semibold">
                    Valor por questão:{' '}
                    {(exam.totalScore / Math.max(1, exam.questions.length)).toFixed(2)} pts
                  </span>
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {exam.questions.map((q) => (
                    <span
                      key={q.num}
                      className="px-2 py-0.5 rounded bg-white border border-indigo-200 text-[11px] font-mono font-semibold text-indigo-950"
                    >
                      Q{String(q.num).padStart(2, '0')}:{' '}
                      {q.type === 'open' ? q.expectedAnswer || 'Livre' : q.answer}
                    </span>
                  ))}
                </div>
              </div>

              {/* Tabela de Correções por Aluno */}
              <section className="space-y-3">
                <h3 className="text-sm font-bold text-slate-900 border-b border-slate-200 pb-2">
                  Relação de Correções por Aluno
                </h3>

                <div className="overflow-x-auto border border-slate-200 rounded-lg">
                  <table className="w-full text-left border-collapse text-xs">
                    <thead className="bg-slate-50 text-slate-600 font-semibold border-b border-slate-200">
                      <tr>
                        <th className="py-2.5 px-3 w-10 text-right">#</th>
                        <th className="py-2.5 px-3">Aluno e Respostas</th>
                        <th className="py-2.5 px-3 text-right">Acertos</th>
                        <th className="py-2.5 px-3 text-right">Nota</th>
                        <th className="py-2.5 px-3">Situação</th>
                        <th className="py-2.5 px-3 text-right">Comprovante</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {sortedResults.map((r, idx) => {
                        const passed = r.score >= reportStats.passScore;
                        const hasPhoto = photoIds.has(r.id);
                        return (
                          <tr key={r.id} className="align-top hover:bg-slate-50/70">
                            <td className="py-3 px-3 text-right font-mono text-slate-500">
                              {idx + 1}
                            </td>
                            <td className="py-3 px-3">
                              <div className="font-bold text-slate-900">
                                {r.studentName}
                                {r.studentCode && (
                                  <span className="ml-2 font-mono font-normal text-slate-500">
                                    #{r.studentCode}
                                  </span>
                                )}
                              </div>

                              {includeAnswersDetail && (
                                <div className="mt-1.5">
                                  <AnswerBadges
                                    answers={r.answers}
                                    questions={exam.questions}
                                    showOpenDetails
                                  />
                                </div>
                              )}
                            </td>
                            <td className="py-3 px-3 text-right font-mono text-slate-700 whitespace-nowrap">
                              {r.correctCount}/{r.totalQuestions}
                            </td>
                            <td
                              className={`py-3 px-3 text-right font-mono font-bold whitespace-nowrap ${
                                passed ? 'text-emerald-700' : 'text-rose-700'
                              }`}
                            >
                              {r.score.toFixed(1)}
                            </td>
                            <td className="py-3 px-3 whitespace-nowrap">
                              <span
                                className={`inline-block px-2 py-0.5 rounded text-[11px] font-semibold ${
                                  passed
                                    ? 'bg-emerald-100 text-emerald-800'
                                    : 'bg-rose-100 text-rose-800'
                                }`}
                              >
                                {passed ? 'Aprovado' : 'Abaixo da média'}
                              </span>
                            </td>
                            <td className="py-3 px-3 text-right whitespace-nowrap">
                              <div className="inline-flex items-center gap-1.5">
                                <button
                                  type="button"
                                  onClick={async () => {
                                    const stored = await getSheetPhoto(r.id);
                                    downloadStudentResultPdf(exam, r, {
                                      passPercent,
                                      photoDataUrl: stored?.dataUrl || null,
                                    });
                                    onNotify(`PDF de ${r.studentName} baixado!`, 'success');
                                  }}
                                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-slate-100 hover:bg-slate-200 text-slate-800 font-semibold transition-colors"
                                >
                                  <FileDown className="w-3.5 h-3.5" />
                                  <span>PDF</span>
                                </button>
                                {hasPhoto && (
                                  <button
                                    type="button"
                                    onClick={() => onViewPhoto(r)}
                                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-indigo-50 hover:bg-indigo-100 text-indigo-700 font-semibold transition-colors"
                                  >
                                    <ImageIcon className="w-3.5 h-3.5" />
                                    <span>Foto</span>
                                  </button>
                                )}
                              </div>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </section>

              {/* Diagnóstico por Questão */}
              <section className="space-y-3">
                <h3 className="text-sm font-bold text-slate-900 border-b border-slate-200 pb-2">
                  Diagnóstico por Questão
                </h3>

                <div className="overflow-x-auto border border-slate-200 rounded-lg">
                  <table className="w-full text-left border-collapse text-xs">
                    <thead className="bg-slate-50 text-slate-600 font-semibold border-b border-slate-200">
                      <tr>
                        <th className="py-2 px-3">Questão</th>
                        <th className="py-2 px-3">Tipo</th>
                        <th className="py-2 px-3">Gabarito</th>
                        <th className="py-2 px-3 text-right">Acertos</th>
                        <th className="py-2 px-3 text-right">Taxa</th>
                        <th className="py-2 px-3">Erro Mais Frequente</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {questionDiagnostics.map(({ q, hits, pct, topDistractor }) => (
                        <tr key={q.num} className="hover:bg-slate-50/70">
                          <td className="py-2 px-3 font-mono font-bold text-slate-900">
                            Q{String(q.num).padStart(2, '0')}
                          </td>
                          <td className="py-2 px-3 text-slate-600">
                            {q.type === 'open' ? 'Aberta' : 'Objetiva'}
                          </td>
                          <td className="py-2 px-3 font-semibold text-slate-800">
                            {q.type === 'open' ? q.expectedAnswer || 'Livre' : q.answer}
                          </td>
                          <td className="py-2 px-3 text-right font-mono text-slate-700">
                            {hits}/{reportStats.count}
                          </td>
                          <td className="py-2 px-3 text-right font-mono font-bold">
                            <span
                              className={
                                pct >= 70
                                  ? 'text-emerald-700'
                                  : pct >= 40
                                  ? 'text-amber-700'
                                  : 'text-rose-700'
                              }
                            >
                              {pct}%
                            </span>
                          </td>
                          <td className="py-2 px-3 text-slate-600">{topDistractor}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </section>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
