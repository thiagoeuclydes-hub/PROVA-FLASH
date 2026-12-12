import { useEffect, useMemo, useState } from 'react';
import QRCode from 'qrcode';
import { Check, Copy, QrCode, Smartphone, X } from 'lucide-react';
import type { Exam } from '../types';
import { encodeExamPayload, encodeExamTransferCode } from '../lib/transfer';

interface ShareExamModalProps {
  isOpen: boolean;
  exam: Exam;
  onClose: () => void;
  onNotify: (msg: string, type: 'success' | 'error' | 'info' | 'warning') => void;
}

export function ShareExamModal({ isOpen, exam, onClose, onNotify }: ShareExamModalProps) {
  const [qrUrl, setQrUrl] = useState<string>('');
  const [copiedLink, setCopiedLink] = useState(false);
  const [copiedCode, setCopiedCode] = useState(false);

  const shareUrl = useMemo(() => {
    if (typeof window === 'undefined') return '';
    try {
      const encoded = encodeExamPayload(exam);
      return `${window.location.origin}${window.location.pathname}#import=${encodeURIComponent(encoded)}`;
    } catch {
      return '';
    }
  }, [exam]);

  const transferCode = useMemo(() => {
    try {
      return encodeExamTransferCode(exam);
    } catch {
      return '';
    }
  }, [exam]);

  useEffect(() => {
    if (!isOpen || !shareUrl) return;
    let active = true;
    QRCode.toDataURL(shareUrl, {
      width: 260,
      margin: 2,
      color: { dark: '#0f172a', light: '#ffffff' },
      errorCorrectionLevel: 'L',
    })
      .then((url) => {
        if (active) setQrUrl(url);
      })
      .catch(() => {
        if (active) setQrUrl('');
      });
    return () => {
      active = false;
    };
  }, [isOpen, shareUrl]);

  if (!isOpen) return null;

  const handleCopyLink = async () => {
    if (!shareUrl) return;
    try {
      await navigator.clipboard.writeText(shareUrl);
      setCopiedLink(true);
      onNotify('Link da prova copiado!', 'success');
      setTimeout(() => setCopiedLink(false), 2000);
    } catch {
      onNotify('Não foi possível copiar automaticamente.', 'warning');
    }
  };

  const handleCopyTransferCode = async () => {
    if (!transferCode) return;
    try {
      await navigator.clipboard.writeText(transferCode);
      setCopiedCode(true);
      onNotify('Código de transferência copiado! Cole em "Minhas Provas" na Vercel.', 'success');
      setTimeout(() => setCopiedCode(false), 2500);
    } catch {
      onNotify('Não foi possível copiar automaticamente.', 'warning');
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-xs flex items-center justify-center p-4">
      <div className="bg-white rounded-xl max-w-md w-full p-6 border border-slate-200 space-y-5">
        <div className="flex items-center justify-between border-b border-slate-100 pb-3">
          <div className="flex items-center gap-2">
            <Smartphone className="w-5 h-5 text-indigo-600" />
            <h2 className="text-base font-bold text-slate-900">Transferir ou Abrir no Celular</h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Fechar janela"
            className="p-1.5 rounded-lg hover:bg-slate-100 text-slate-500 transition-colors"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <p className="text-xs text-slate-600 leading-relaxed">
          Aponte a câmera do celular para abrir <strong>{exam.title}</strong> ({exam.id}) neste
          mesmo endereço, ou copie o código de transferência para colar em outro site (como a
          Vercel).
        </p>

        <div className="flex flex-col items-center justify-center bg-slate-50 border border-slate-200 rounded-xl p-5">
          {qrUrl ? (
            <img
              src={qrUrl}
              alt={`QR Code para abrir ${exam.title} no celular`}
              className="w-52 h-52 rounded-lg bg-white p-2 border border-slate-200"
            />
          ) : (
            <div className="w-52 h-52 flex items-center justify-center text-slate-400">
              <QrCode className="w-10 h-10" />
            </div>
          )}
          <span className="text-xs font-mono font-semibold text-slate-600 mt-3">
            {exam.id} · {exam.questions.length} questões
          </span>
        </div>

        <div className="space-y-2">
          <button
            type="button"
            onClick={handleCopyTransferCode}
            className="w-full py-2.5 px-4 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-semibold flex items-center justify-center gap-2 transition-colors"
          >
            {copiedCode ? (
              <Check className="w-4 h-4 text-emerald-300" />
            ) : (
              <Copy className="w-4 h-4" />
            )}
            <span>
              {copiedCode ? 'Código Copiado!' : 'Copiar Código para Colar na Vercel'}
            </span>
          </button>

          <button
            type="button"
            onClick={handleCopyLink}
            className="w-full py-2.5 px-4 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-800 text-xs font-semibold flex items-center justify-center gap-2 transition-colors"
          >
            {copiedLink ? (
              <Check className="w-4 h-4 text-emerald-600" />
            ) : (
              <Copy className="w-4 h-4" />
            )}
            <span>{copiedLink ? 'Link Copiado' : 'Copiar Link Direto'}</span>
          </button>
        </div>
      </div>
    </div>
  );
}
