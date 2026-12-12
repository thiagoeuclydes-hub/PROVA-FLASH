import { useEffect, useState } from 'react';
import QRCode from 'qrcode';
import { OPTIONS, type Exam } from '../types';

interface AnswerSheetA5Props {
  exam: Exam;
}

export function printAnswerSheetElement(examTitle: string) {
  const sheetEl = document.getElementById('printable-sheet');
  if (!sheetEl) return;

  const printHtml = `<!DOCTYPE html>
<html lang="pt-BR">
<head>
  <meta charset="UTF-8" />
  <title>Cartão-Resposta A5 - ${examTitle || 'Prova'}</title>
  <style>
    @page { size: A5 portrait; margin: 5mm; }
    * { box-sizing: border-box; }
    html, body {
      width: 148mm;
      background: #ffffff;
      margin: 0 auto;
      padding: 0;
      font-family: 'Plus Jakarta Sans', Arial, sans-serif;
      color: #0f172a;
      -webkit-print-color-adjust: exact;
      print-color-adjust: exact;
    }
    .sheet-root {
      width: 100%;
      max-width: 138mm;
      padding: 4mm;
      border: 1px solid #cbd5e1;
      margin: 0 auto;
      background: #ffffff;
    }
    .header-box { border-bottom: 2px solid #0f172a; padding-bottom: 6px; margin-bottom: 8px; }
    .kicker { font-size: 8px; font-weight: 700; letter-spacing: 0.08em; text-transform: uppercase; color: #475569; margin: 0; }
    .title { font-size: 14px; font-weight: 800; text-transform: uppercase; margin: 2px 0; line-height: 1.2; }
    .meta { font-size: 9.5px; font-weight: 600; color: #334155; margin: 2px 0 6px 0; }
    .meta-grid { display: flex; align-items: flex-end; justify-content: space-between; gap: 8px; }
    .code-txt { font-family: monospace; font-size: 9px; font-weight: 800; color: #3730a3; }
    .box-label { font-size: 8.5px; font-weight: 700; text-transform: uppercase; display: block; margin-bottom: 2px; }
    .grid-4 { display: grid; grid-template-columns: repeat(4, 18px); border-top: 1px solid #0f172a; border-left: 1px solid #0f172a; }
    .grid-16 { display: grid; grid-template-columns: repeat(16, 1fr); border-top: 1px solid #0f172a; border-left: 1px solid #0f172a; }
    .cell { height: 17px; border-right: 1px solid #0f172a; border-bottom: 1px solid #0f172a; }
    .date-line { font-size: 9px; font-weight: 700; border-bottom: 1px solid #0f172a; padding-bottom: 2px; min-width: 80px; text-align: center; }
    .instr { background: #f1f5f9; border: 1px solid #cbd5e1; border-radius: 6px; padding: 5px 8px; margin: 8px 0; font-size: 8.5px; display: flex; justify-content: space-between; align-items: center; }
    .dot-ok { width: 11px; height: 11px; border-radius: 50%; background: #0f172a; display: inline-block; vertical-align: middle; margin-left: 4px; }
    .middle-flex { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin-bottom: 10px; }
    .col-bubbles { flex: 1; }
    .q-row { display: flex; align-items: center; justify-content: space-between; padding: 2px 0; border-bottom: 1px solid #e2e8f0; }
    .q-num { font-family: monospace; font-size: 10px; font-weight: 800; width: 20px; }
    .bubbles-wrap { display: flex; gap: 3px; }
    .bubble { width: 19px; height: 19px; border: 1.5px solid #0f172a; border-radius: 50%; display: inline-flex; align-items: center; justify-content: center; font-size: 9px; font-weight: 700; color: #334155; }
    .qr-frame { border: 2px solid #0f172a; padding: 5px; text-align: center; background: #fff; flex-shrink: 0; }
    .qr-frame img { width: 88px; height: 88px; display: block; }
    .qr-caption { font-size: 8.5px; font-weight: 800; letter-spacing: 0.06em; margin-top: 3px; display: block; }
    .open-wrap { border-top: 1px solid #cbd5e1; padding-top: 8px; margin-top: 6px; }
    .open-q { margin-bottom: 8px; }
    .footer-note { text-align: center; font-size: 8px; color: #64748b; margin-top: 6px; }
  </style>
</head>
<body>
  ${sheetEl.innerHTML}
  <script>
    window.onload = function() {
      setTimeout(function() {
        window.focus();
        window.print();
      }, 300);
    };
  <\/script>
</body>
</html>`;

  let iframe = document.getElementById('hidden-print-frame') as HTMLIFrameElement | null;
  if (iframe) iframe.remove();
  iframe = document.createElement('iframe');
  iframe.id = 'hidden-print-frame';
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
}

export function AnswerSheetA5({ exam }: AnswerSheetA5Props) {
  const [qrDataUrl, setQrDataUrl] = useState<string>('');

  useEffect(() => {
    let active = true;
    QRCode.toDataURL(`FLASH:${exam.id}`, {
      width: 220,
      margin: 1,
      color: {
        dark: '#0f172a',
        light: '#ffffff',
      },
      errorCorrectionLevel: 'M',
    })
      .then((url) => {
        if (active) setQrDataUrl(url);
      })
      .catch((err) => {
        console.error('Erro ao gerar QR Code:', err);
      });
    return () => {
      active = false;
    };
  }, [exam.id]);

  const objQuestions = exam.questions.filter((q) => q.type !== 'open');
  const openQuestions = exam.questions.filter((q) => q.type === 'open');
  const half = Math.ceil(objQuestions.length / 2);
  const leftCol = objQuestions.slice(0, half);
  const rightCol = objQuestions.slice(half);

  return (
    <div
      id="printable-sheet"
      className="bg-white w-full max-w-[460px] p-5 rounded-xl border border-slate-300 text-slate-900"
    >
      <div className="sheet-root">
        {/* Cabeçalho Oficial */}
        <div className="header-box border-b-2 border-slate-900 pb-2.5 mb-3">
          <p className="kicker text-[9px] font-bold tracking-widest uppercase text-slate-500">
            Folha de Respostas Oficial
          </p>
          <h2 className="title text-base font-extrabold uppercase tracking-tight text-slate-900 mt-0.5 leading-snug">
            {exam.title || 'AVALIAÇÃO OBJETIVA'}
          </h2>
          <div className="meta flex flex-wrap items-center gap-2 text-[10px] font-semibold text-slate-700 mt-1">
            <span>Disciplina: {exam.subject || 'Geral'}</span>
            <span aria-hidden="true">·</span>
            <span>Turma: {exam.studentClass || '______'}</span>
          </div>

          <div className="meta-grid grid grid-cols-12 gap-2 items-end mt-2">
            <div className="col-span-4">
              <p className="code-txt text-[9.5px] font-mono font-bold text-indigo-700">
                CÓD: {exam.id}
              </p>
            </div>
            <div className="col-span-4">
              <span className="box-label font-bold text-[9px] text-slate-800 uppercase block mb-0.5">
                Nº / Matrícula:
              </span>
              <div className="grid-4 grid grid-cols-4 border-l border-t border-slate-800 w-24">
                {[0, 1, 2, 3].map((idx) => (
                  <div key={idx} className="cell h-5 border-r border-b border-slate-800" />
                ))}
              </div>
            </div>
            <div className="col-span-4 flex items-center gap-1 pb-0.5">
              <span className="font-bold text-[9px] text-slate-800 uppercase">Data:</span>
              <div className="date-line flex-1 border-b border-slate-800 h-4 text-center text-[9px] text-slate-400">
                ___/___/20___
              </div>
            </div>
          </div>
        </div>

        {/* Nome do Aluno (16 caixas) */}
        <div className="mb-2.5">
          <span className="box-label font-bold text-[9.5px] text-slate-800 uppercase block mb-1">
            Nome do Aluno{' '}
            <span className="font-normal text-slate-500">
              (Letra maiúscula de fôrma, 1 por caixa)
            </span>
            :
          </span>
          <div
            className="grid-16 grid border-l border-t border-slate-800"
            style={{ gridTemplateColumns: 'repeat(16, minmax(0, 1fr))' }}
          >
            {Array.from({ length: 16 }, (_, idx) => (
              <div key={idx} className="cell h-5 border-r border-b border-slate-800" />
            ))}
          </div>
        </div>

        {/* Instruções */}
        <div className="instr bg-slate-100 border border-slate-300 rounded-lg px-2.5 py-1.5 mb-3 flex items-center justify-between text-[9px] text-slate-700">
          <span>
            <strong>INSTRUÇÕES:</strong> Preencha o círculo por completo ou escreva em MAIÚSCULA nas
            caixas.
          </span>
          <span className="inline-flex items-center gap-1 font-bold shrink-0 ml-2">
            Certo:
            <span className="dot-ok w-3.5 h-3.5 rounded-full bg-slate-900 inline-block" />
          </span>
        </div>

        {/* Bloco Central: Bolinhas Esquerda + QR Code Central + Bolinhas Direita */}
        <div className="mb-3">
          {objQuestions.length > 0 && (
            <p className="text-[9.5px] font-bold uppercase text-slate-600 mb-1.5">
              Questões Objetivas:
            </p>
          )}
          <div className="middle-flex flex items-center justify-between gap-2">
            <div className="col-bubbles flex-1 space-y-1.5">
              {leftCol.map((q) => (
                <div
                  key={q.num}
                  className="q-row flex items-center justify-between py-0.5 border-b border-slate-200"
                >
                  <span className="q-num font-mono text-[10.5px] font-bold w-6 text-slate-900 tabular-nums">
                    {String(q.num).padStart(2, '0')}.
                  </span>
                  <div className="bubbles-wrap flex items-center gap-1">
                    {OPTIONS.map((opt) => (
                      <span
                        key={opt}
                        className="bubble w-5 h-5 border-[1.75px] border-slate-900 rounded-full inline-flex items-center justify-center text-[10px] font-bold text-slate-700 select-none"
                      >
                        {opt}
                      </span>
                    ))}
                  </div>
                </div>
              ))}
            </div>

            <div className="qr-frame flex flex-col items-center justify-center shrink-0 bg-white p-1.5 border-2 border-slate-900 mx-1">
              {qrDataUrl ? (
                <img
                  src={qrDataUrl}
                  alt={`QR Code da prova ${exam.id}`}
                  className="w-24 h-24 block"
                />
              ) : (
                <div className="w-24 h-24 bg-slate-100 flex items-center justify-center text-[9px] text-slate-400">
                  QR
                </div>
              )}
              <span className="qr-caption text-[9px] font-extrabold uppercase tracking-wider text-slate-900 mt-1">
                QR PROVA
              </span>
            </div>

            <div className="col-bubbles flex-1 space-y-1.5">
              {rightCol.map((q) => (
                <div
                  key={q.num}
                  className="q-row flex items-center justify-between py-0.5 border-b border-slate-200"
                >
                  <span className="q-num font-mono text-[10.5px] font-bold w-6 text-slate-900 tabular-nums">
                    {String(q.num).padStart(2, '0')}.
                  </span>
                  <div className="bubbles-wrap flex items-center gap-1">
                    {OPTIONS.map((opt) => (
                      <span
                        key={opt}
                        className="bubble w-5 h-5 border-[1.75px] border-slate-900 rounded-full inline-flex items-center justify-center text-[10px] font-bold text-slate-700 select-none"
                      >
                        {opt}
                      </span>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>

        {/* Questões Abertas (32 quadrículos) */}
        {openQuestions.length > 0 && (
          <div className="open-wrap pt-2.5 border-t border-slate-300 mb-2">
            <p className="text-[9.5px] font-bold uppercase text-slate-700 mb-2">
              Questões Abertas (Letra maiúscula de fôrma, 1 por caixa · Máx. 32 letras):
            </p>
            <div className="space-y-2.5">
              {openQuestions.map((q) => (
                <div key={q.num} className="open-q bg-white">
                  <span className="text-[10px] font-extrabold text-slate-900 uppercase block mb-1">
                    Questão {String(q.num).padStart(2, '0')}{' '}
                    <span className="font-normal text-slate-500">(Máx. 32 caracteres)</span>:
                  </span>
                  <div
                    className="grid-16 grid border-l border-t border-slate-800"
                    style={{ gridTemplateColumns: 'repeat(16, minmax(0, 1fr))' }}
                  >
                    {Array.from({ length: 32 }, (_, idx) => (
                      <div key={idx} className="cell h-5 border-r border-b border-slate-800" />
                    ))}
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}

        <p className="footer-note text-center text-[8.5px] text-slate-400 font-medium pt-1">
          ProvaFlash · Mantenha o QR Code central e toda a folha visíveis na câmera
        </p>
      </div>
    </div>
  );
}
