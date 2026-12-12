import { jsPDF } from 'jspdf';
import type { Exam, ExamQuestion, ExamResult, ScannedAnswer } from '../types';

function sanitizeFileSlug(raw: string): string {
  return (
    raw
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/[^a-zA-Z0-9_-]+/g, '_')
      .replace(/^_+|_+$/g, '')
      .slice(0, 40) || 'aluno'
  );
}

function csvCell(val: string | number): string {
  const str = String(val ?? '');
  return `"${str.replace(/"/g, '""')}"`;
}

function formatQuestionPoints(
  ans: ScannedAnswer | undefined,
  q: ExamQuestion,
  pointsPerQ: number
): { status: 'Certa' | 'Errada' | 'Parcial'; earned: number; studentVal: string; officialVal: string } {
  if (q.type === 'open') {
    const ratio = ans ? Number(ans.openScore) || 0 : 0;
    const earned = Number((pointsPerQ * ratio).toFixed(2));
    const status = ratio >= 0.7 ? 'Certa' : ratio > 0 ? 'Parcial' : 'Errada';
    return {
      status,
      earned,
      studentVal: ans?.writtenText ? `${ans.writtenText} (${Math.round(ratio * 100)}%)` : `(Em branco - 0%)`,
      officialVal: q.expectedAnswer || 'Livre',
    };
  }

  const selected = ans?.selected || '';
  const isOk = selected !== '' && selected === q.answer;
  return {
    status: isOk ? 'Certa' : 'Errada',
    earned: isOk ? Number(pointsPerQ.toFixed(2)) : 0,
    studentVal: selected || '-',
    officialVal: q.answer,
  };
}

export function downloadExamResultsCsv(
  exam: Exam,
  examResults: ExamResult[],
  passPercent = 60
): void {
  const qCount = Math.max(1, exam.questions.length);
  const pointsPerQ = exam.totalScore / qCount;
  const passScore = (exam.totalScore * passPercent) / 100;

  const baseHeaders = [
    'Aluno',
    'Matricula',
    'Prova',
    'Codigo',
    'Disciplina',
    'Turma',
    'Acertos',
    'Erros',
    'Total Questoes',
    'Nota Obtida',
    'Nota Maxima',
    'Situacao',
  ];

  const questionHeaders = exam.questions.flatMap((q) => {
    const label = `Q${String(q.num).padStart(2, '0')}`;
    return [
      `${label} Resposta Aluno`,
      `${label} Gabarito Oficial`,
      `${label} Resultado`,
      `${label} Pontuacao`,
    ];
  });

  const gabaritoRefRow = [
    'GABARITO OFICIAL',
    '-',
    exam.title,
    exam.id,
    exam.subject,
    exam.studentClass,
    qCount,
    0,
    qCount,
    exam.totalScore.toFixed(2).replace('.', ','),
    exam.totalScore.toFixed(2).replace('.', ','),
    `Valor por questao: ${pointsPerQ.toFixed(2).replace('.', ',')} pts`,
    ...exam.questions.flatMap((q) => [
      q.type === 'open' ? q.expectedAnswer || 'Livre' : q.answer,
      q.type === 'open' ? q.expectedAnswer || 'Livre' : q.answer,
      'Oficial',
      pointsPerQ.toFixed(2).replace('.', ','),
    ]),
  ];

  const studentRows = examResults.map((r) => {
    const passed = r.score >= passScore;
    const base = [
      r.studentName,
      r.studentCode || '',
      exam.title,
      exam.id,
      exam.subject,
      exam.studentClass,
      r.correctCount,
      r.wrongCount,
      r.totalQuestions,
      r.score.toFixed(2).replace('.', ','),
      exam.totalScore.toFixed(2).replace('.', ','),
      passed ? 'Aprovado' : 'Abaixo da media',
    ];

    const qCols = exam.questions.flatMap((q, idx) => {
      const ans = r.answers.find((a) => Number(a.num) === Number(q.num)) || r.answers[idx];
      const info = formatQuestionPoints(ans, q, pointsPerQ);
      return [
        info.studentVal,
        info.officialVal,
        info.status,
        info.earned.toFixed(2).replace('.', ','),
      ];
    });

    return [...base, ...qCols];
  });

  const allRows = [baseHeaders.concat(questionHeaders), gabaritoRefRow, ...studentRows];
  const csvContent = allRows.map((row) => row.map(csvCell).join(';')).join('\r\n');

  const blob = new Blob(['\uFEFF' + csvContent], {
    type: 'text/csv;charset=utf-8;',
  });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `planilha_notas_${exam.id}.csv`;
  a.click();
  URL.revokeObjectURL(url);
}

export function downloadStudentResultPdf(
  exam: Exam,
  result: ExamResult,
  options?: { passPercent?: number; photoDataUrl?: string | null }
): void {
  const passPercent = options?.passPercent ?? 60;
  const passScore = (exam.totalScore * passPercent) / 100;
  const passed = result.score >= passScore;
  const qCount = Math.max(1, exam.questions.length);
  const pointsPerQ = exam.totalScore / qCount;
  const dateStr = new Date(result.createdAtMs || Date.now()).toLocaleString('pt-BR', {
    dateStyle: 'short',
    timeStyle: 'short',
  });

  const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
  const pageW = doc.internal.pageSize.getWidth();
  const pageH = doc.internal.pageSize.getHeight();
  const margin = 14;
  const contentW = pageW - margin * 2;
  let y = 14;

  const ensureSpace = (needed: number) => {
    if (y + needed > pageH - 14) {
      doc.addPage();
      y = 14;
    }
  };

  // Cabeçalho institucional
  doc.setFillColor(15, 23, 42);
  doc.roundedRect(margin, y, contentW, 24, 2, 2, 'F');
  doc.setTextColor(199, 210, 254);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(8);
  doc.text('PROVAFLASH - COMPROVANTE DE PROVA CORRIGIDA', margin + 5, y + 6);

  doc.setTextColor(255, 255, 255);
  doc.setFontSize(13);
  doc.text(exam.title.slice(0, 62), margin + 5, y + 13);

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8.5);
  doc.setTextColor(226, 232, 240);
  doc.text(
    `Disciplina: ${exam.subject}  |  Turma: ${exam.studentClass}  |  Codigo: ${exam.id}  |  Data: ${dateStr}`,
    margin + 5,
    y + 19.5
  );
  y += 29;

  // Cartão de identificação e nota do aluno
  doc.setFillColor(248, 250, 252);
  doc.setDrawColor(203, 213, 225);
  doc.roundedRect(margin, y, contentW, 24, 2, 2, 'FD');

  doc.setTextColor(100, 116, 139);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(7.5);
  doc.text('ALUNO(A)', margin + 4, y + 5.5);
  doc.text('ACERTOS / ERROS', margin + 102, y + 5.5);
  doc.text('PONTUACAO FINAL', pageW - margin - 4, y + 5.5, { align: 'right' });

  doc.setTextColor(15, 23, 42);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(11);
  const nameLine = `${result.studentName}${result.studentCode ? ` (#${result.studentCode})` : ''}`;
  doc.text(nameLine.slice(0, 44), margin + 4, y + 12);

  doc.setFontSize(10);
  doc.text(
    `${result.correctCount} certa(s) / ${result.wrongCount} errada(s) (de ${result.totalQuestions})`,
    margin + 102,
    y + 12
  );

  doc.setFontSize(14);
  if (passed) doc.setTextColor(4, 120, 87);
  else doc.setTextColor(190, 18, 60);
  doc.text(`${result.score.toFixed(2)} / ${exam.totalScore.toFixed(2)}`, pageW - margin - 4, y + 13, {
    align: 'right',
  });

  doc.setFontSize(8);
  doc.setTextColor(71, 85, 105);
  doc.setFont('helvetica', 'normal');
  doc.text(
    `Valor por questao: ${pointsPerQ.toFixed(2)} pts  |  Situacao: ${
      passed ? 'APROVADO' : 'ABAIXO DA MEDIA'
    } (corte ${passScore.toFixed(1)})`,
    margin + 4,
    y + 19.5
  );
  y += 30;

  // Título da tabela de comprovação
  doc.setTextColor(15, 23, 42);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(10);
  doc.text('Detalhamento Questao por Questao (Comprovacao de Gabarito)', margin, y);
  y += 4;

  // Cabeçalho da tabela
  const colX = {
    q: margin + 3,
    type: margin + 20,
    student: margin + 42,
    official: margin + 96,
    status: margin + 134,
    pts: pageW - margin - 3,
  };

  doc.setFillColor(241, 245, 249);
  doc.rect(margin, y, contentW, 7.5, 'F');
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(8);
  doc.setTextColor(51, 65, 85);
  doc.text('Questao', colX.q, y + 5);
  doc.text('Tipo', colX.type, y + 5);
  doc.text('Resposta do Aluno', colX.student, y + 5);
  doc.text('Gabarito Oficial', colX.official, y + 5);
  doc.text('Situacao', colX.status, y + 5);
  doc.text('Pontos', colX.pts, y + 5, { align: 'right' });
  y += 7.5;

  exam.questions.forEach((q, idx) => {
    const ans = result.answers.find((a) => Number(a.num) === Number(q.num)) || result.answers[idx];
    const info = formatQuestionPoints(ans, q, pointsPerQ);

    const studentLines = doc.splitTextToSize(info.studentVal, 50);
    const officialLines = doc.splitTextToSize(info.officialVal, 34);
    const feedbackLines =
      q.type === 'open' && ans?.feedback ? doc.splitTextToSize(`Obs: ${ans.feedback}`, 110) : [];
    const maxLines = Math.max(1, studentLines.length, officialLines.length);
    const rowH = maxLines * 4.2 + (feedbackLines.length > 0 ? feedbackLines.length * 3.8 + 1 : 0) + 3.5;

    ensureSpace(rowH + 4);

    if (idx % 2 === 1) {
      doc.setFillColor(248, 250, 252);
      doc.rect(margin, y, contentW, rowH, 'F');
    }
    doc.setDrawColor(226, 232, 240);
    doc.line(margin, y + rowH, pageW - margin, y + rowH);

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(8.5);
    doc.setTextColor(15, 23, 42);
    doc.text(`Q${String(q.num).padStart(2, '0')}`, colX.q, y + 5);

    doc.setFont('helvetica', 'normal');
    doc.setTextColor(71, 85, 105);
    doc.text(q.type === 'open' ? 'Aberta' : 'Objetiva', colX.type, y + 5);

    doc.setTextColor(15, 23, 42);
    doc.setFont('helvetica', 'bold');
    doc.text(studentLines, colX.student, y + 5);

    doc.setTextColor(51, 65, 85);
    doc.text(officialLines, colX.official, y + 5);

    // Status pill
    if (info.status === 'Certa') {
      doc.setFillColor(209, 250, 229);
      doc.setTextColor(4, 120, 87);
    } else if (info.status === 'Parcial') {
      doc.setFillColor(254, 243, 199);
      doc.setTextColor(180, 83, 9);
    } else {
      doc.setFillColor(255, 228, 230);
      doc.setTextColor(190, 18, 60);
    }
    doc.roundedRect(colX.status, y + 1.6, 18, 4.8, 1, 1, 'F');
    doc.setFontSize(7.5);
    doc.setFont('helvetica', 'bold');
    doc.text(info.status.toUpperCase(), colX.status + 9, y + 5, { align: 'center' });

    doc.setFontSize(8.5);
    doc.setTextColor(info.earned > 0 ? 4 : 100, info.earned > 0 ? 120 : 116, info.earned > 0 ? 87 : 139);
    doc.text(`${info.earned.toFixed(2)}`, colX.pts, y + 5, { align: 'right' });

    if (feedbackLines.length > 0) {
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(7.5);
      doc.setTextColor(100, 116, 139);
      doc.text(feedbackLines, colX.student, y + 5 + maxLines * 4.2);
    }

    y += rowH;
  });

  // Foto do cartão-resposta (se disponível localmente)
  if (options?.photoDataUrl) {
    try {
      const props = doc.getImageProperties(options.photoDataUrl);
      const maxImgW = 90;
      const maxImgH = 115;
      const ratio = Math.min(maxImgW / props.width, maxImgH / props.height);
      const imgW = props.width * ratio;
      const imgH = props.height * ratio;

      ensureSpace(imgH + 18);
      y += 6;
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(9.5);
      doc.setTextColor(15, 23, 42);
      doc.text('Comprovante Visual - Foto do Cartao-Resposta', margin, y);
      y += 4;
      doc.setDrawColor(203, 213, 225);
      doc.rect(margin, y, imgW + 2, imgH + 2);
      doc.addImage(options.photoDataUrl, 'JPEG', margin + 1, y + 1, imgW, imgH);
      y += imgH + 6;
    } catch {
      // ignore invalid image
    }
  }

  // Rodapé
  ensureSpace(10);
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(7.5);
  doc.setTextColor(100, 116, 139);
  doc.text(
    `ProvaFlash - Documento gerado em ${new Date().toLocaleString('pt-BR')}`,
    margin,
    pageH - 8
  );

  doc.save(`prova_corrigida_${sanitizeFileSlug(result.studentName)}_${exam.id}.pdf`);
}

export function downloadClassReportPdf(
  exam: Exam,
  examResults: ExamResult[],
  options?: {
    passPercent?: number;
    sortMode?: 'name-asc' | 'score-desc' | 'recent';
    includeAnswersDetail?: boolean;
  }
): void {
  const passPercent = options?.passPercent ?? 60;
  const sortMode = options?.sortMode ?? 'name-asc';
  const includeAnswersDetail = options?.includeAnswersDetail ?? true;

  const sorted = [...examResults];
  if (sortMode === 'score-desc') sorted.sort((a, b) => b.score - a.score);
  else if (sortMode === 'recent') sorted.sort((a, b) => (b.createdAtMs || 0) - (a.createdAtMs || 0));
  else sorted.sort((a, b) => a.studentName.localeCompare(b.studentName, 'pt-BR'));

  const qCount = Math.max(1, exam.questions.length);
  const pointsPerQ = exam.totalScore / qCount;
  const passScore = (exam.totalScore * passPercent) / 100;
  const count = sorted.length;
  const avg = count > 0 ? sorted.reduce((acc, r) => acc + r.score, 0) / count : 0;
  const max = count > 0 ? Math.max(...sorted.map((r) => r.score)) : 0;
  const min = count > 0 ? Math.min(...sorted.map((r) => r.score)) : 0;
  const approvedCount = sorted.filter((r) => r.score >= passScore).length;
  const approvalRate = count > 0 ? Math.round((approvedCount / count) * 100) : 0;

  const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
  const pageW = doc.internal.pageSize.getWidth();
  const pageH = doc.internal.pageSize.getHeight();
  const margin = 12;
  const contentW = pageW - margin * 2;
  let y = 12;

  const ensureSpace = (needed: number) => {
    if (y + needed > pageH - 14) {
      doc.addPage();
      y = 14;
    }
  };

  // Cabeçalho
  doc.setFillColor(15, 23, 42);
  doc.roundedRect(margin, y, contentW, 22, 2, 2, 'F');
  doc.setTextColor(199, 210, 254);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(8);
  doc.text('PROVAFLASH - RELATORIO OFICIAL DE CORRECOES DA TURMA', margin + 4, y + 6);

  doc.setTextColor(255, 255, 255);
  doc.setFontSize(13);
  doc.text(exam.title.slice(0, 62), margin + 4, y + 12.5);

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8);
  doc.setTextColor(226, 232, 240);
  doc.text(
    `Disciplina: ${exam.subject}  |  Turma: ${exam.studentClass}  |  Codigo: ${exam.id}  |  Nota Max: ${exam.totalScore} (${pointsPerQ.toFixed(2)} pts/questao)`,
    margin + 4,
    y + 18.5
  );
  y += 26;

  // KPIs
  const kpiW = (contentW - 9) / 4;
  const kpis = [
    { label: 'PROVAS CORRIGIDAS', value: String(count) },
    { label: 'MEDIA DA TURMA', value: avg.toFixed(2) },
    { label: `APROVACAO (>=${passScore.toFixed(1)})`, value: `${approvalRate}% (${approvedCount}/${count})` },
    { label: 'MAIOR / MENOR NOTA', value: `${max.toFixed(1)} / ${min.toFixed(1)}` },
  ];
  kpis.forEach((k, i) => {
    const x = margin + i * (kpiW + 3);
    doc.setFillColor(248, 250, 252);
    doc.setDrawColor(203, 213, 225);
    doc.roundedRect(x, y, kpiW, 14, 1.5, 1.5, 'FD');
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(6.8);
    doc.setTextColor(100, 116, 139);
    doc.text(k.label, x + 3, y + 4.8);
    doc.setFontSize(10.5);
    doc.setTextColor(15, 23, 42);
    doc.text(k.value, x + 3, y + 11);
  });
  y += 18;

  // Gabarito Oficial de Comprovação
  const keyText = exam.questions
    .map((q) => `Q${String(q.num).padStart(2, '0')}:${q.type === 'open' ? q.expectedAnswer || 'Livre' : q.answer}`)
    .join('   ');
  const keyLines = doc.splitTextToSize(keyText, contentW - 8);
  const keyBoxH = 7 + keyLines.length * 4;
  ensureSpace(keyBoxH + 4);
  doc.setFillColor(238, 242, 255);
  doc.setDrawColor(199, 210, 254);
  doc.roundedRect(margin, y, contentW, keyBoxH, 1.5, 1.5, 'FD');
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(7.5);
  doc.setTextColor(55, 48, 163);
  doc.text('GABARITO OFICIAL PARA COMPROVACAO:', margin + 4, y + 4.8);
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8);
  doc.setTextColor(30, 41, 59);
  doc.text(keyLines, margin + 4, y + 9.2);
  y += keyBoxH + 6;

  // Seção Alunos
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(9.5);
  doc.setTextColor(15, 23, 42);
  doc.text('Notas, Pontuacao e Questoes Certas/Erradas por Aluno', margin, y);
  y += 4;

  const drawStudentsHeader = () => {
    doc.setFillColor(241, 245, 249);
    doc.rect(margin, y, contentW, 7, 'F');
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(7.8);
    doc.setTextColor(51, 65, 85);
    doc.text('#', margin + 3, y + 4.8);
    doc.text('Aluno e Respostas', margin + 11, y + 4.8);
    doc.text('Acertos', pageW - margin - 46, y + 4.8, { align: 'right' });
    doc.text('Nota', pageW - margin - 26, y + 4.8, { align: 'right' });
    doc.text('Situacao', pageW - margin - 3, y + 4.8, { align: 'right' });
    y += 7;
  };
  drawStudentsHeader();

  sorted.forEach((r, idx) => {
    const passed = r.score >= passScore;
    const itemEntries = includeAnswersDetail
      ? exam.questions.map((q, qIdx) => {
          const ans = r.answers.find((a) => Number(a.num) === Number(q.num)) || r.answers[qIdx];
          const info = formatQuestionPoints(ans, q, pointsPerQ);
          const ansDisplay =
            q.type === 'open' ? `${Math.round((ans?.openScore || 0) * 100)}%` : info.studentVal;
          const gabDisplay =
            q.type === 'open'
              ? (q.expectedAnswer || 'Livre').slice(0, 14)
              : info.officialVal;
          const label = `${q.num}. ${ansDisplay} (Gab:${gabDisplay})`;
          return { label, status: info.status };
        })
      : [];

    const colCount = 3;
    const colW = (contentW - 14) / colCount;
    const detailRows = itemEntries.length > 0 ? Math.ceil(itemEntries.length / colCount) : 0;
    const rowH = 7.5 + (detailRows > 0 ? detailRows * 4.4 + 1.5 : 1.5);

    if (y + rowH > pageH - 14) {
      doc.addPage();
      y = 14;
      drawStudentsHeader();
    }

    if (idx % 2 === 1) {
      doc.setFillColor(248, 250, 252);
      doc.rect(margin, y, contentW, rowH, 'F');
    }
    doc.setDrawColor(226, 232, 240);
    doc.line(margin, y + rowH, pageW - margin, y + rowH);

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8);
    doc.setTextColor(100, 116, 139);
    doc.text(String(idx + 1), margin + 3, y + 4.8);

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(8.5);
    doc.setTextColor(15, 23, 42);
    const stuLabel = `${r.studentName}${r.studentCode ? ` (#${r.studentCode})` : ''}`;
    doc.text(stuLabel.slice(0, 48), margin + 11, y + 4.8);

    doc.setFont('helvetica', 'normal');
    doc.setTextColor(51, 65, 85);
    doc.text(`${r.correctCount}/${r.totalQuestions}`, pageW - margin - 46, y + 4.8, { align: 'right' });

    doc.setFont('helvetica', 'bold');
    if (passed) doc.setTextColor(4, 120, 87);
    else doc.setTextColor(190, 18, 60);
    doc.text(r.score.toFixed(2), pageW - margin - 26, y + 4.8, { align: 'right' });
    doc.setFontSize(7.5);
    doc.text(passed ? 'Aprovado' : 'Abaixo', pageW - margin - 3, y + 4.8, { align: 'right' });

    if (itemEntries.length > 0) {
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(7.5);
      itemEntries.forEach((entry, entryIdx) => {
        const colIdx = entryIdx % colCount;
        const lineIdx = Math.floor(entryIdx / colCount);
        const cellX = margin + 11 + colIdx * colW;
        const cellY = y + 9.2 + lineIdx * 4.4;

        let displayText = entry.label;
        while (doc.getTextWidth(displayText) > colW - 6 && displayText.length > 8) {
          displayText = displayText.slice(0, -2) + ')';
        }

        if (entry.status === 'Certa') {
          doc.setTextColor(4, 120, 87);
        } else if (entry.status === 'Parcial') {
          doc.setTextColor(180, 83, 9);
        } else {
          doc.setTextColor(51, 65, 85);
        }
        doc.text(displayText, cellX, cellY);

        const iconX = cellX + doc.getTextWidth(displayText) + 1.5;
        if (entry.status === 'Certa') {
          doc.setDrawColor(4, 120, 87);
          doc.setLineWidth(0.48);
          doc.line(iconX, cellY - 1.0, iconX + 0.9, cellY - 0.1);
          doc.line(iconX + 0.9, cellY - 0.1, iconX + 2.5, cellY - 2.1);
        } else if (entry.status === 'Parcial') {
          doc.setTextColor(180, 83, 9);
          doc.text('~', iconX, cellY);
        } else {
          doc.setDrawColor(190, 18, 60);
          doc.setLineWidth(0.42);
          doc.line(iconX, cellY - 1.9, iconX + 1.8, cellY - 0.1);
          doc.line(iconX + 1.8, cellY - 1.9, iconX, cellY - 0.1);
        }
      });
    }

    y += rowH;
  });

  // Diagnóstico por Questão
  y += 6;
  ensureSpace(22);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(9.5);
  doc.setTextColor(15, 23, 42);
  doc.text('Diagnostico por Questao', margin, y);
  y += 4;

  doc.setFillColor(241, 245, 249);
  doc.rect(margin, y, contentW, 7, 'F');
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(7.8);
  doc.setTextColor(51, 65, 85);
  doc.text('Questao', margin + 3, y + 4.8);
  doc.text('Tipo', margin + 22, y + 4.8);
  doc.text('Gabarito Oficial', margin + 45, y + 4.8);
  doc.text('Acertos', margin + 100, y + 4.8, { align: 'right' });
  doc.text('Taxa', margin + 122, y + 4.8, { align: 'right' });
  doc.text('Erro Mais Frequente', margin + 130, y + 4.8);
  y += 7;

  exam.questions.forEach((q, idx) => {
    ensureSpace(8);
    let hits = 0;
    const wrongCounts: Record<string, number> = {};
    for (const r of sorted) {
      const ans = r.answers.find((a) => Number(a.num) === Number(q.num));
      if (q.type === 'open') {
        if (ans && (ans.openScore || 0) >= 0.7) hits += 1;
      } else if (ans && ans.selected === q.answer) {
        hits += 1;
      } else {
        const key = ans?.selected ? ans.selected : 'Em branco';
        wrongCounts[key] = (wrongCounts[key] || 0) + 1;
      }
    }
    const pct = count > 0 ? Math.round((hits / count) * 100) : 0;
    let topWrong = '-';
    let topCount = 0;
    for (const [k, c] of Object.entries(wrongCounts)) {
      if (c > topCount) {
        topCount = c;
        topWrong = `${k} (${c})`;
      }
    }

    if (idx % 2 === 1) {
      doc.setFillColor(248, 250, 252);
      doc.rect(margin, y, contentW, 6.5, 'F');
    }
    doc.setDrawColor(226, 232, 240);
    doc.line(margin, y + 6.5, pageW - margin, y + 6.5);

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(8);
    doc.setTextColor(15, 23, 42);
    doc.text(`Q${String(q.num).padStart(2, '0')}`, margin + 3, y + 4.5);

    doc.setFont('helvetica', 'normal');
    doc.setTextColor(71, 85, 105);
    doc.text(q.type === 'open' ? 'Aberta' : 'Objetiva', margin + 22, y + 4.5);

    doc.setFont('helvetica', 'bold');
    doc.setTextColor(15, 23, 42);
    doc.text(
      (q.type === 'open' ? q.expectedAnswer || 'Livre' : q.answer).slice(0, 24),
      margin + 45,
      y + 4.5
    );

    doc.setFont('helvetica', 'normal');
    doc.text(`${hits}/${count}`, margin + 100, y + 4.5, { align: 'right' });

    doc.setFont('helvetica', 'bold');
    if (pct >= 70) doc.setTextColor(4, 120, 87);
    else if (pct >= 40) doc.setTextColor(180, 83, 9);
    else doc.setTextColor(190, 18, 60);
    doc.text(`${pct}%`, margin + 122, y + 4.5, { align: 'right' });

    doc.setFont('helvetica', 'normal');
    doc.setTextColor(71, 85, 105);
    doc.text(topWrong, margin + 130, y + 4.5);
    y += 6.5;
  });

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(7.5);
  doc.setTextColor(100, 116, 139);
  doc.text(
    `ProvaFlash - Relatorio emitido em ${new Date().toLocaleString('pt-BR')}`,
    margin,
    pageH - 7
  );

  doc.save(`relatorio_correcoes_${exam.id}.pdf`);
}
