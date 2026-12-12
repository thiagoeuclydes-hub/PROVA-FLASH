import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import jsQR from 'jsqr';
import {
  Aperture,
  CheckCircle2,
  Cpu,
  FileBarChart2,
  FileDown,
  FileSpreadsheet,
  Flashlight,
  Images,
  Loader2,
  QrCode,
  RefreshCw,
  RotateCcw,
  Save,
  Trash2,
  Upload,
  Video,
  XCircle,
  AlertCircle,
} from 'lucide-react';
import {
  LIMITS,
  OPTIONS,
  type Exam,
  type ExamResult,
  type ScannedAnswer,
} from '../types';
import {
  downloadClassReportPdf,
  downloadExamResultsCsv,
  downloadStudentResultPdf,
} from '../lib/reportExport';
import {
  DEFAULT_TFLITE_MODEL_URL,
  loadExternalTfliteModel,
  loadTfliteModelFromFile,
  readSheetTextWithTflite,
  runTfliteInferenceOnImage,
  TfliteModelNotFoundError,
  type TfliteModelMetadata,
  type TfliteOutputTensorData,
} from '../lib/tfliteRunner';
import { readAnswerSheetOmrFromDataUrl } from '../lib/omrReader';
import { AnswerBadges } from './AnswerBadges';

export interface SaveResultOptions {
  photoDataUrl?: string;
  silent?: boolean;
}

interface ScannerTabProps {
  exam: Exam;
  allExams: Exam[];
  onSelectExamByCode: (code: string, selectInUi?: boolean) => Promise<Exam | null>;
  onSaveResult: (
    result: Omit<ExamResult, 'id' | 'ownerId' | 'createdAt' | 'updatedAt'>,
    options?: SaveResultOptions
  ) => Promise<boolean>;
  onOpenReport: (examId?: string) => void;
  onNotify: (msg: string, type: 'success' | 'error' | 'info' | 'warning') => void;
}

function createBlankScannedAnswers(targetExam: Exam): ScannedAnswer[] {
  return targetExam.questions.map((q) => ({
    num: q.num,
    type: q.type,
    selected: '',
    writtenText: '',
    openScore: 0,
    feedback: '',
    expectedAnswer: q.type === 'open' ? q.expectedAnswer || '' : '',
  }));
}

type BatchItemStatus = 'queued' | 'processing' | 'saved' | 'graded' | 'error';

interface BatchPhotoItem {
  id: string;
  fileName: string;
  dataUrl: string;
  examId: string;
  examTitle: string;
  detectedQr: string | null;
  status: BatchItemStatus;
  studentName: string;
  studentCode: string;
  score: number;
  totalScore: number;
  correctCount: number;
  wrongCount: number;
  totalQuestions: number;
  answers: ScannedAnswer[];
  errorMessage?: string;
}

function extractExamCodeFromQr(rawText: string): string | null {
  const clean = rawText.trim().toUpperCase();
  if (clean.startsWith('FLASH:')) {
    return clean.replace('FLASH:', '').trim();
  }
  if (clean.startsWith('PRV-')) {
    return clean;
  }
  return null;
}

function computeGradeTotals(scannedAnswers: ScannedAnswer[], targetExam: Exam) {
  if (scannedAnswers.length === 0 || targetExam.questions.length === 0) {
    return { score: 0, correctCount: 0, wrongCount: 0 };
  }
  const qCount = targetExam.questions.length;
  const pointsPerQ = targetExam.totalScore / qCount;
  let earned = 0;
  let correct = 0;
  let wrong = 0;

  scannedAnswers.forEach((ans, idx) => {
    const q = targetExam.questions[idx];
    if (!q) return;
    if (q.type === 'open') {
      const ratio = ans.openScore || 0;
      earned += pointsPerQ * ratio;
      if (ratio >= 0.7) correct++;
      else wrong++;
    } else {
      if (ans.selected !== '' && ans.selected === q.answer) {
        earned += pointsPerQ;
        correct++;
      } else {
        wrong++;
      }
    }
  });

  return {
    score: Number(earned.toFixed(2)),
    correctCount: correct,
    wrongCount: wrong,
  };
}

async function prepareImageFromFile(
  file: File
): Promise<{ dataUrl: string; qrCode: string | null }> {
  const rawDataUrl = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') resolve(reader.result);
      else reject(new Error('Não foi possível ler o arquivo de imagem.'));
    };
    reader.onerror = () => reject(new Error('Erro ao abrir o arquivo selecionado.'));
    reader.readAsDataURL(file);
  });

  const img = await new Promise<HTMLImageElement>((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error('Imagem inválida ou corrompida.'));
    image.src = rawDataUrl;
  });

  const canvas = document.createElement('canvas');
  const MAX_DIM = 1024;
  const scale = Math.min(1, MAX_DIM / Math.max(img.width, img.height));
  canvas.width = Math.max(1, Math.round(img.width * scale));
  canvas.height = Math.max(1, Math.round(img.height * scale));
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) {
    throw new Error('Falha ao processar imagem no navegador.');
  }
  ctx.drawImage(img, 0, 0, canvas.width, canvas.height);

  const dataUrl = canvas.toDataURL('image/jpeg', 0.82);
  let qrCode: string | null = null;
  try {
    const imgData = ctx.getImageData(0, 0, canvas.width, canvas.height);
    const decoded = jsQR(imgData.data, imgData.width, imgData.height, {
      inversionAttempts: 'dontInvert',
    });
    if (decoded?.data) {
      qrCode = extractExamCodeFromQr(decoded.data);
    }
  } catch {
    qrCode = null;
  }

  return { dataUrl, qrCode };
}

export function ScannerTab({
  exam,
  allExams,
  onSelectExamByCode,
  onSaveResult,
  onOpenReport,
  onNotify,
}: ScannerTabProps) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const captureCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const detectCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const qrTimerRef = useRef<number | null>(null);
  const stableFramesRef = useRef<number>(0);
  const lastQrRef = useRef<string | null>(null);
  const isProcessingRef = useRef<boolean>(false);
  const batchRunningRef = useRef<boolean>(false);

  const [scanMode, setScanMode] = useState<'single' | 'batch'>('single');
  const [cameraActive, setCameraActive] = useState(false);
  const [torchSupported, setTorchSupported] = useState(false);
  const [torchOn, setTorchOn] = useState(false);
  const [autoCapture, setAutoCapture] = useState(true);
  const [detectedQr, setDetectedQr] = useState<string | null>(null);
  const [qrConfirmed, setQrConfirmed] = useState(false);
  const [previewDataUrl, setPreviewDataUrl] = useState<string | null>(null);
  const [isAnalyzing, setIsAnalyzing] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [savedSuccess, setSavedSuccess] = useState(false);
  const [scanStatusLabel, setScanStatusLabel] = useState('Aguardando leitura');

  const [modelStatus, setModelStatus] = useState<'loading' | 'loaded' | 'missing' | 'error'>(
    'loading'
  );
  const [modelMetadata, setModelMetadata] = useState<TfliteModelMetadata | null>(null);
  const [modelMessage, setModelMessage] = useState<string>(
    `Verificando ${DEFAULT_TFLITE_MODEL_URL}...`
  );
  const [lastInference, setLastInference] = useState<{
    inferenceMs: number;
    decodedFromModel: boolean;
    summary?: string;
    outputs: TfliteOutputTensorData[];
  } | null>(null);

  const [studentName, setStudentName] = useState('');
  const [studentCode, setStudentCode] = useState('');
  const [scannedAnswers, setScannedAnswers] = useState<ScannedAnswer[]>([]);

  // Batch states
  const [batchItems, setBatchItems] = useState<BatchPhotoItem[]>([]);
  const [batchAutoSave, setBatchAutoSave] = useState(true);
  const [isBatchProcessing, setIsBatchProcessing] = useState(false);
  const [isDraggingFiles, setIsDraggingFiles] = useState(false);

  const stopCamera = useCallback(() => {
    if (qrTimerRef.current !== null) {
      window.clearInterval(qrTimerRef.current);
      qrTimerRef.current = null;
    }
    stableFramesRef.current = 0;
    lastQrRef.current = null;

    if (streamRef.current) {
      streamRef.current.getTracks().forEach((track) => track.stop());
      streamRef.current = null;
    }
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
    setCameraActive(false);
    setTorchOn(false);
    setTorchSupported(false);
  }, []);

  const refreshTfliteModel = useCallback(
    async (forceReload = false) => {
      setModelStatus('loading');
      setModelMessage(`Carregando ${DEFAULT_TFLITE_MODEL_URL}...`);
      const res = await loadExternalTfliteModel(undefined, forceReload);
      if (res.status === 'loaded') {
        setModelStatus('loaded');
        setModelMetadata(res.metadata);
        const inputSummary = res.metadata.inputs
          .map((i) => `[${i.shape.join('×')}] ${i.dtype}`)
          .join(', ');
        const modeLabel =
          res.metadata.mode === 'letter-ocr' ? 'OCR Letras A–Z' : 'Classificador de folha';
        setModelMessage(
          `Modelo pronto (${Math.round(res.metadata.byteSize / 1024)} KB · ${modeLabel} · entrada ${inputSummary})`
        );
        if (forceReload) {
          onNotify(`Modelo ${res.metadata.url} carregado no navegador!`, 'success');
        }
      } else if (res.status === 'missing') {
        setModelStatus('missing');
        setModelMetadata(null);
        setModelMessage(res.message);
        if (forceReload) {
          onNotify(res.message, 'warning');
        }
      } else {
        setModelStatus('error');
        setModelMetadata(null);
        setModelMessage(res.message);
        if (forceReload) {
          onNotify(res.message, 'error');
        }
      }
    },
    [onNotify]
  );

  useEffect(() => {
    void refreshTfliteModel(false);
    return () => {
      stopCamera();
    };
  }, [refreshTfliteModel, stopCamera]);

  const handleUploadTfliteFile = useCallback(
    async (e: React.ChangeEvent<HTMLInputElement>) => {
      const file = e.target.files?.[0];
      e.target.value = '';
      if (!file) return;

      setModelStatus('loading');
      setModelMessage(`Carregando ${file.name}...`);
      const res = await loadTfliteModelFromFile(file);
      if (res.status === 'loaded') {
        setModelStatus('loaded');
        setModelMetadata(res.metadata);
        const inputSummary = res.metadata.inputs
          .map((i) => `[${i.shape.join('×')}] ${i.dtype}`)
          .join(', ');
        setModelMessage(
          `Modelo "${file.name}" pronto (${Math.round(res.metadata.byteSize / 1024)} KB · entrada ${inputSummary})`
        );
        onNotify(`Modelo "${file.name}" carregado no navegador!`, 'success');
      } else {
        setModelStatus('error');
        setModelMetadata(null);
        setModelMessage(res.message);
        onNotify(res.message, 'error');
      }
    },
    [onNotify]
  );

  const totals = useMemo(() => computeGradeTotals(scannedAnswers, exam), [scannedAnswers, exam]);

  const gradeSheetImage = useCallback(
    async (
      dataUrl: string,
      targetExam: Exam
    ): Promise<{
      studentName: string;
      answers: ScannedAnswer[];
      source: 'tflite-omr' | 'tflite' | 'omr' | 'manual';
      omrDetected: boolean;
      openCount: number;
      objectiveReadCount: number;
      inference?: {
        inferenceMs: number;
        decodedFromModel: boolean;
        summary?: string;
        outputs: TfliteOutputTensorData[];
      };
    }> => {
      const modelRes = await loadExternalTfliteModel();
      if (modelRes.status === 'loaded') {
        setModelStatus('loaded');
        setModelMetadata(modelRes.metadata);

        if (modelRes.metadata.mode === 'letter-ocr') {
          const [omr, textRes] = await Promise.all([
            readAnswerSheetOmrFromDataUrl(dataUrl, targetExam),
            readSheetTextWithTflite(dataUrl, targetExam),
          ]);

          if (!omr.detected) {
            return {
              studentName: '',
              answers: createBlankScannedAnswers(targetExam),
              source: 'manual',
              omrDetected: false,
              openCount: omr.openCount,
              objectiveReadCount: 0,
            };
          }

          const mergedAnswers: ScannedAnswer[] = omr.answers.map((ans) => {
            if (ans.type !== 'open') return ans;
            const openRead = textRes?.openTexts[ans.num];
            if (!openRead) return ans;
            return {
              ...ans,
              writtenText: openRead.writtenText,
              openScore: openRead.autoScore,
              feedback: openRead.feedback,
            };
          });

          const openReadCount = mergedAnswers.filter(
            (a) => a.type === 'open' && a.writtenText.trim().length > 0
          ).length;

          return {
            studentName: textRes?.studentName || '',
            answers: mergedAnswers,
            source: 'tflite-omr',
            omrDetected: true,
            openCount: omr.openCount,
            objectiveReadCount: omr.objectiveReadCount,
            inference: textRes
              ? {
                  inferenceMs: textRes.inferenceMs,
                  decodedFromModel: true,
                  summary: `${textRes.boxesRead} letra(s) lida(s) em caixas · ${omr.objectiveReadCount} objetiva(s) · ${openReadCount} aberta(s)`,
                  outputs: [],
                }
              : undefined,
          };
        }
      } else if (modelRes.status === 'missing') {
        setModelStatus('missing');
        setModelMetadata(null);
        setModelMessage(modelRes.message);
      } else {
        setModelStatus('error');
        setModelMetadata(null);
        setModelMessage(modelRes.message);
      }

      // Sheet-classifier model or fallback OMR-only
      if (modelRes.status === 'loaded') {
        try {
          const result = await runTfliteInferenceOnImage(dataUrl, targetExam);
          if (result.decodedFromModel) {
            return {
              studentName: '',
              answers: result.answers,
              source: 'tflite',
              omrDetected: true,
              openCount: targetExam.questions.filter((q) => q.type === 'open').length,
              objectiveReadCount: result.answers.filter((a) => a.type === 'objective' && a.selected)
                .length,
              inference: {
                inferenceMs: result.inferenceMs,
                decodedFromModel: result.decodedFromModel,
                outputs: result.outputs,
              },
            };
          }
          const omr = await readAnswerSheetOmrFromDataUrl(dataUrl, targetExam);
          return {
            studentName: '',
            answers: omr.detected ? omr.answers : result.answers,
            source: omr.detected ? 'omr' : 'tflite',
            omrDetected: omr.detected,
            openCount: omr.openCount,
            objectiveReadCount: omr.objectiveReadCount,
            inference: {
              inferenceMs: result.inferenceMs,
              decodedFromModel: result.decodedFromModel,
              outputs: result.outputs,
            },
          };
        } catch (err) {
          if (!(err instanceof TfliteModelNotFoundError)) {
            throw err;
          }
        }
      }

      const omr = await readAnswerSheetOmrFromDataUrl(dataUrl, targetExam);
      if (omr.detected) {
        return {
          studentName: '',
          answers: omr.answers,
          source: 'omr',
          omrDetected: true,
          openCount: omr.openCount,
          objectiveReadCount: omr.objectiveReadCount,
        };
      }
      return {
        studentName: '',
        answers: createBlankScannedAnswers(targetExam),
        source: 'manual',
        omrDetected: false,
        openCount: omr.openCount,
        objectiveReadCount: 0,
      };
    },
    []
  );

  const analyzeImageWithTflite = useCallback(
    async (dataUrl: string, targetExam: Exam) => {
      setIsAnalyzing(true);
      setSavedSuccess(false);
      setLastInference(null);
      setScanStatusLabel('Lendo cartão-resposta...');

      try {
        const graded = await gradeSheetImage(dataUrl, targetExam);
        if (graded.inference) {
          setLastInference(graded.inference);
        }
        setStudentName(graded.studentName);
        setStudentCode('');
        setScannedAnswers(graded.answers);

        if (graded.source === 'tflite-omr') {
          setScanStatusLabel(
            `Leitura via ${modelMetadata?.url || DEFAULT_TFLITE_MODEL_URL} + OMR (${graded.inference?.inferenceMs ?? 0} ms) · ${targetExam.id}`
          );
          onNotify(
            graded.studentName
              ? `Cartão de ${graded.studentName} lido! Confira e salve a nota.`
              : 'Cartão lido com o modelo .tflite e leitura óptica! Confira e salve.',
            'success'
          );
        } else if (graded.source === 'tflite' && graded.inference?.decodedFromModel) {
          setScanStatusLabel(
            `Lido via TFLite (${graded.inference.inferenceMs} ms) · ${targetExam.id}`
          );
          onNotify('Cartão analisado pelo modelo .tflite! Confira e salve a nota.', 'success');
        } else if (graded.source === 'omr') {
          setScanStatusLabel(`Leitura óptica local · ${targetExam.id}`);
          if (graded.openCount > 0) {
            onNotify(
              `${graded.objectiveReadCount} objetiva(s) lida(s) automaticamente! Confira as questões abertas e salve.`,
              'success'
            );
          } else {
            onNotify('Bolinhas lidas automaticamente! Confira e salve a nota.', 'success');
          }
        } else {
          setScanStatusLabel(`Conferência manual · ${targetExam.id}`);
          onNotify(
            'QR Code não localizado na folha — confira as respostas manualmente antes de salvar.',
            'warning'
          );
        }
      } catch (err) {
        const message =
          err instanceof Error ? err.message : 'Erro ao executar leitura do cartão-resposta.';
        setScanStatusLabel('Falha na leitura');
        onNotify(message, 'error');
      } finally {
        setIsAnalyzing(false);
        isProcessingRef.current = false;
      }
    },
    [gradeSheetImage, modelMetadata?.url, onNotify]
  );

  const processBatchQueue = useCallback(
    async (itemsSnapshot: BatchPhotoItem[], autoSaveEnabled: boolean) => {
      if (batchRunningRef.current) return;
      const queued = itemsSnapshot.filter((it) => it.status === 'queued');
      if (queued.length === 0) return;

      batchRunningRef.current = true;
      setIsBatchProcessing(true);

      let correctedCount = 0;
      let savedCount = 0;
      let errorCount = 0;
      let lastExamId = exam.id;

      try {
        for (const item of queued) {
          setBatchItems((prev) =>
            prev.map((p) =>
              p.id === item.id ? { ...p, status: 'processing', errorMessage: undefined } : p
            )
          );

          try {
            let targetExam = allExams.find((e) => e.id === item.examId) || exam;
            if (item.detectedQr && targetExam.id !== item.detectedQr) {
              const matched = await onSelectExamByCode(item.detectedQr, false);
              if (matched) targetExam = matched;
            }
            lastExamId = targetExam.id;

            const graded = await gradeSheetImage(item.dataUrl, targetExam);
            const itemTotals = computeGradeTotals(graded.answers, targetExam);
            const cleanName = graded.studentName.trim().toUpperCase() || 'ALUNO SEM NOME';

            let nextStatus: BatchItemStatus = 'graded';
            if (autoSaveEnabled && graded.source !== 'manual') {
              const savedOk = await onSaveResult(
                {
                  examId: targetExam.id,
                  studentName: cleanName.slice(0, LIMITS.STUDENT_NAME_MAX),
                  studentCode: '',
                  score: itemTotals.score,
                  totalScore: targetExam.totalScore,
                  correctCount: itemTotals.correctCount,
                  wrongCount: itemTotals.wrongCount,
                  totalQuestions: targetExam.questions.length,
                  answers: graded.answers,
                },
                { photoDataUrl: item.dataUrl, silent: true }
              );
              if (savedOk) {
                nextStatus = 'saved';
                savedCount += 1;
              }
            }

            correctedCount += 1;
            setBatchItems((prev) =>
              prev.map((p) =>
                p.id === item.id
                  ? {
                      ...p,
                      examId: targetExam.id,
                      examTitle: targetExam.title,
                      status: nextStatus,
                      studentName: cleanName,
                      studentCode: '',
                      score: itemTotals.score,
                      totalScore: targetExam.totalScore,
                      correctCount: itemTotals.correctCount,
                      wrongCount: itemTotals.wrongCount,
                      totalQuestions: targetExam.questions.length,
                      answers: graded.answers,
                      errorMessage:
                        graded.source === 'manual'
                          ? 'QR Code não localizado — preencha no modo 1 cartão.'
                          : undefined,
                    }
                  : p
              )
            );
          } catch (err) {
            errorCount += 1;
            const msg = err instanceof Error ? err.message : 'Erro ao processar foto.';
            setBatchItems((prev) =>
              prev.map((p) =>
                p.id === item.id ? { ...p, status: 'error', errorMessage: msg } : p
              )
            );
          }

          await new Promise((r) => setTimeout(r, 80));
        }

        if (lastExamId !== exam.id) {
          await onSelectExamByCode(lastExamId, true);
        }

        if (correctedCount > 0) {
          if (autoSaveEnabled && savedCount > 0) {
            onNotify(
              `${savedCount} gabarito(s) corrigido(s) e salvo(s)!${
                errorCount > 0 ? ` (${errorCount} com erro)` : ''
              }`,
              errorCount > 0 ? 'warning' : 'success'
            );
          } else {
            onNotify(`${correctedCount} gabarito(s) lido(s). Confira e salve!`, 'success');
          }
        } else if (errorCount > 0) {
          onNotify(`Não foi possível processar ${errorCount} foto(s).`, 'error');
        }
      } finally {
        batchRunningRef.current = false;
        setIsBatchProcessing(false);
      }
    },
    [allExams, exam, gradeSheetImage, onNotify, onSaveResult, onSelectExamByCode]
  );

  const enqueueBatchFiles = useCallback(
    async (files: FileList | File[]) => {
      const imageFiles = Array.from(files).filter((f) => f.type.startsWith('image/'));
      if (imageFiles.length === 0) {
        onNotify('Selecione arquivos de imagem (JPG, PNG, HEIC, WebP).', 'warning');
        return;
      }

      stopCamera();
      setScanMode('batch');

      const prepared: BatchPhotoItem[] = [];
      for (const file of imageFiles.slice(0, 40)) {
        try {
          const { dataUrl, qrCode } = await prepareImageFromFile(file);
          const matchedLocal = qrCode ? allExams.find((e) => e.id === qrCode) : null;
          const target = matchedLocal || exam;
          prepared.push({
            id: crypto.randomUUID(),
            fileName: file.name,
            dataUrl,
            examId: qrCode || target.id,
            examTitle: target.title,
            detectedQr: qrCode,
            status: 'queued',
            studentName: '',
            studentCode: '',
            score: 0,
            totalScore: target.totalScore,
            correctCount: 0,
            wrongCount: 0,
            totalQuestions: target.questions.length,
            answers: [],
          });
        } catch {
          onNotify(`Não foi possível abrir a foto "${file.name}".`, 'warning');
        }
      }

      if (prepared.length === 0) return;

      setBatchItems((prev) => [...prepared, ...prev]);
      void processBatchQueue(prepared, batchAutoSave);
    },
    [allExams, batchAutoSave, exam, onNotify, processBatchQueue, stopCamera]
  );

  const handleRetryBatchItem = (itemId: string) => {
    const target = batchItems.find((it) => it.id === itemId);
    if (!target || isBatchProcessing) return;
    const resetItem: BatchPhotoItem = { ...target, status: 'queued', errorMessage: undefined };
    setBatchItems((prev) => prev.map((it) => (it.id === itemId ? resetItem : it)));
    void processBatchQueue([resetItem], batchAutoSave);
  };

  const handleSaveAllPendingBatch = async () => {
    const pending = batchItems.filter((it) => it.status === 'graded');
    if (pending.length === 0) return;

    let saved = 0;
    for (const item of pending) {
      const ok = await onSaveResult(
        {
          examId: item.examId,
          studentName: (item.studentName || 'ALUNO SEM NOME').slice(0, LIMITS.STUDENT_NAME_MAX),
          studentCode: item.studentCode.slice(0, LIMITS.STUDENT_CODE_MAX),
          score: item.score,
          totalScore: item.totalScore,
          correctCount: item.correctCount,
          wrongCount: item.wrongCount,
          totalQuestions: item.totalQuestions,
          answers: item.answers,
        },
        { photoDataUrl: item.dataUrl, silent: true }
      );
      if (ok) {
        saved += 1;
        setBatchItems((prev) =>
          prev.map((p) => (p.id === item.id ? { ...p, status: 'saved' } : p))
        );
      }
    }
    if (saved > 0) {
      onNotify(`${saved} nota(s) salva(s) com as fotos!`, 'success');
    }
  };

  const captureAndAnalyze = useCallback(
    async (preDetectedQrCode: string | null) => {
      const video = videoRef.current;
      const canvas = captureCanvasRef.current;
      if (!video || !canvas || !video.videoWidth || !video.videoHeight || isProcessingRef.current) {
        return;
      }

      isProcessingRef.current = true;
      const MAX_DIM = 1024;
      const scale = Math.min(1, MAX_DIM / Math.max(video.videoWidth, video.videoHeight));
      canvas.width = Math.round(video.videoWidth * scale);
      canvas.height = Math.round(video.videoHeight * scale);

      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      if (!ctx) {
        isProcessingRef.current = false;
        return;
      }
      ctx.drawImage(video, 0, 0, canvas.width, canvas.height);

      let activeExam = exam;
      let qrCode = preDetectedQrCode;

      if (!qrCode) {
        const imgData = ctx.getImageData(0, 0, canvas.width, canvas.height);
        const decoded = jsQR(imgData.data, imgData.width, imgData.height, {
          inversionAttempts: 'dontInvert',
        });
        if (decoded?.data) {
          qrCode = extractExamCodeFromQr(decoded.data);
        }
      }

      if (qrCode) {
        setDetectedQr(qrCode);
        setQrConfirmed(true);
        if (exam.id !== qrCode) {
          const matched = await onSelectExamByCode(qrCode, true);
          if (matched) activeExam = matched;
        }
      }

      const dataUrl = canvas.toDataURL('image/jpeg', 0.82);
      stopCamera();
      setPreviewDataUrl(dataUrl);
      await analyzeImageWithTflite(dataUrl, activeExam);
    },
    [analyzeImageWithTflite, exam, onSelectExamByCode, stopCamera]
  );

  const startCamera = useCallback(async () => {
    try {
      stopCamera();
      isProcessingRef.current = false;
      setPreviewDataUrl(null);
      setDetectedQr(null);
      setQrConfirmed(false);

      let stream: MediaStream;
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: { ideal: 'environment' } },
          audio: false,
        });
      } catch {
        stream = await navigator.mediaDevices.getUserMedia({ video: true, audio: false });
      }

      streamRef.current = stream;
      const video = videoRef.current;
      if (!video) return;

      video.srcObject = stream;
      video.muted = true;
      await video.play();
      setCameraActive(true);

      const videoTrack = stream.getVideoTracks()[0];
      const caps =
        videoTrack && typeof videoTrack.getCapabilities === 'function'
          ? (videoTrack.getCapabilities() as MediaTrackCapabilities & { torch?: boolean })
          : {};
      setTorchSupported(Boolean(caps.torch) || /Android|iPhone|iPad/i.test(navigator.userAgent));

      qrTimerRef.current = window.setInterval(async () => {
        const vid = videoRef.current;
        const dCanvas = detectCanvasRef.current;
        if (!vid || !dCanvas || isProcessingRef.current || vid.readyState < 2 || !vid.videoWidth) {
          return;
        }

        const scale = Math.min(1, 720 / vid.videoWidth);
        dCanvas.width = Math.floor(vid.videoWidth * scale);
        dCanvas.height = Math.floor(vid.videoHeight * scale);
        const dCtx = dCanvas.getContext('2d', { willReadFrequently: true });
        if (!dCtx) return;

        dCtx.drawImage(vid, 0, 0, dCanvas.width, dCanvas.height);
        const imgData = dCtx.getImageData(0, 0, dCanvas.width, dCanvas.height);
        const code = jsQR(imgData.data, imgData.width, imgData.height, {
          inversionAttempts: 'dontInvert',
        });

        const parsedCode = code?.data ? extractExamCodeFromQr(code.data) : null;

        if (parsedCode) {
          if (parsedCode === lastQrRef.current) {
            stableFramesRef.current += 1;
          } else {
            lastQrRef.current = parsedCode;
            stableFramesRef.current = 1;
          }

          setDetectedQr(parsedCode);
          const foundLocally = allExams.find((e) => e.id === parsedCode);
          if (foundLocally && exam.id !== parsedCode) {
            await onSelectExamByCode(parsedCode, true);
          }

          const ready = autoCapture && stableFramesRef.current >= 2;
          setQrConfirmed(ready);

          if (ready && !isProcessingRef.current) {
            if (qrTimerRef.current !== null) {
              window.clearInterval(qrTimerRef.current);
              qrTimerRef.current = null;
            }
            captureAndAnalyze(parsedCode);
          }
        } else {
          stableFramesRef.current = 0;
          lastQrRef.current = null;
          setDetectedQr(null);
          setQrConfirmed(false);
        }
      }, 350);
    } catch {
      onNotify(
        'Não foi possível acessar a câmera. Verifique as permissões ou use "Enviar Foto".',
        'error'
      );
    }
  }, [allExams, autoCapture, captureAndAnalyze, exam.id, onNotify, onSelectExamByCode, stopCamera]);

  const handleToggleTorch = async () => {
    const stream = streamRef.current;
    if (!stream) return;
    const track = stream.getVideoTracks()[0];
    if (!track) return;

    try {
      const next = !torchOn;
      await track.applyConstraints({
        advanced: [{ torch: next } as MediaTrackConstraintSet],
      });
      setTorchOn(next);
    } catch {
      onNotify('Lanterna não suportada neste navegador ou câmera.', 'warning');
    }
  };

  const handleFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files;
    if (!files || files.length === 0) return;

    if (files.length > 1) {
      await enqueueBatchFiles(files);
      e.target.value = '';
      return;
    }

    const file = files[0];
    e.target.value = '';
    stopCamera();

    try {
      const { dataUrl, qrCode } = await prepareImageFromFile(file);
      setPreviewDataUrl(dataUrl);

      let activeExam = exam;
      if (qrCode) {
        setDetectedQr(qrCode);
        setQrConfirmed(true);
        if (exam.id !== qrCode) {
          const matched = await onSelectExamByCode(qrCode, true);
          if (matched) activeExam = matched;
        }
      }

      await analyzeImageWithTflite(dataUrl, activeExam);
    } catch {
      onNotify('Não foi possível abrir a imagem selecionada.', 'error');
    }
  };

  const handleOverrideObjective = (idx: number, opt: string) => {
    setScannedAnswers((prev) =>
      prev.map((item, i) =>
        i === idx
          ? {
              ...item,
              selected: item.selected === opt ? '' : opt,
              feedback: '',
            }
          : item
      )
    );
    setSavedSuccess(false);
  };

  const handleOverrideOpenScore = (idx: number, ratio: number) => {
    setScannedAnswers((prev) =>
      prev.map((item, i) => (i === idx ? { ...item, openScore: ratio } : item))
    );
    setSavedSuccess(false);
  };

  const handleOverrideOpenText = (idx: number, text: string) => {
    setScannedAnswers((prev) =>
      prev.map((item, i) =>
        i === idx
          ? { ...item, writtenText: text.toUpperCase().slice(0, LIMITS.OPEN_ANSWER_MAX) }
          : item
      )
    );
    setSavedSuccess(false);
  };

  const handleSave = async () => {
    if (scannedAnswers.length === 0) return;
    setIsSaving(true);
    const cleanName = studentName.trim().toUpperCase() || 'ALUNO SEM NOME';
    const ok = await onSaveResult(
      {
        examId: exam.id,
        studentName: cleanName.slice(0, LIMITS.STUDENT_NAME_MAX),
        studentCode: studentCode.slice(0, LIMITS.STUDENT_CODE_MAX),
        score: totals.score,
        totalScore: exam.totalScore,
        correctCount: totals.correctCount,
        wrongCount: totals.wrongCount,
        totalQuestions: exam.questions.length,
        answers: scannedAnswers,
      },
      { photoDataUrl: previewDataUrl || undefined }
    );
    setIsSaving(false);
    if (ok) {
      setSavedSuccess(true);
      setScanStatusLabel('Nota e foto salvas');
    }
  };

  const batchSummary = useMemo(() => {
    const total = batchItems.length;
    const saved = batchItems.filter((i) => i.status === 'saved').length;
    const graded = batchItems.filter((i) => i.status === 'graded').length;
    const errors = batchItems.filter((i) => i.status === 'error').length;
    const processing = batchItems.filter(
      (i) => i.status === 'processing' || i.status === 'queued'
    ).length;
    const finished = batchItems.filter((i) => i.status === 'saved' || i.status === 'graded');
    const avg =
      finished.length > 0
        ? finished.reduce((acc, item) => acc + item.score, 0) / finished.length
        : 0;
    return { total, saved, graded, errors, processing, finishedCount: finished.length, avg };
  }, [batchItems]);

  return (
    <div className="space-y-5">
      {/* Seletor de Modo: Câmera 1 a 1 vs Receber Várias Fotos em Lote */}
      <div className="bg-white rounded-xl border border-slate-200 p-3 sm:p-4 flex flex-wrap items-center justify-between gap-3">
        <div>
          <p className="text-xs font-semibold text-slate-500">
            Prova selecionada:{' '}
            <span className="text-slate-900 font-bold">{exam.title}</span>{' '}
            <span className="font-mono text-indigo-700">({exam.id})</span>
          </p>
        </div>

        <div className="inline-flex rounded-lg bg-slate-100 p-1 border border-slate-200">
          <button
            type="button"
            onClick={() => setScanMode('single')}
            className={`px-3.5 py-1.5 rounded-md text-xs font-semibold flex items-center gap-1.5 transition-colors ${
              scanMode === 'single'
                ? 'bg-white text-slate-900 shadow-xs'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <Video className="w-3.5 h-3.5" />
            <span>Câmera / 1 Cartão</span>
          </button>

          <button
            type="button"
            onClick={() => {
              stopCamera();
              setScanMode('batch');
            }}
            className={`px-3.5 py-1.5 rounded-md text-xs font-semibold flex items-center gap-1.5 transition-colors ${
              scanMode === 'batch'
                ? 'bg-indigo-600 text-white shadow-xs'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <Images className="w-3.5 h-3.5" />
            <span>Receber Fotos (Lote)</span>
            {batchItems.length > 0 && (
              <span
                className={`ml-1 px-1.5 py-0.5 rounded text-[10px] font-mono ${
                  scanMode === 'batch'
                    ? 'bg-indigo-500 text-white'
                    : 'bg-slate-200 text-slate-800'
                }`}
              >
                {batchItems.length}
              </span>
            )}
          </button>
        </div>
      </div>

      {/* Status do modelo externo .tflite */}
      <div
        className={`rounded-xl border px-4 py-3 flex flex-wrap items-center justify-between gap-3 ${
          modelStatus === 'loaded'
            ? 'bg-emerald-50/70 border-emerald-200 text-emerald-950'
            : modelStatus === 'error'
            ? 'bg-rose-50 border-rose-200 text-rose-950'
            : 'bg-slate-50 border-slate-200 text-slate-800'
        }`}
      >
        <div className="flex items-start sm:items-center gap-2.5 min-w-0">
          <Cpu
            className={`w-4 h-4 shrink-0 mt-0.5 sm:mt-0 ${
              modelStatus === 'loaded'
                ? 'text-emerald-600'
                : modelStatus === 'error'
                ? 'text-rose-600'
                : 'text-indigo-600'
            }`}
          />
          <div className="min-w-0">
            <p className="text-xs font-bold">
              Modelo local TFLite (
              <span className="font-mono">{modelMetadata?.url || DEFAULT_TFLITE_MODEL_URL}</span>)
            </p>
            <p className="text-xs opacity-85 break-words">
              {modelStatus === 'missing'
                ? 'Sem .tflite publicado — usando leitura óptica local das bolinhas automaticamente.'
                : modelMessage}
            </p>
            {modelMetadata && modelMetadata.outputs.length > 0 && (
              <p className="text-[11px] font-mono opacity-75 mt-0.5">
                Saída:{' '}
                {modelMetadata.outputs
                  .map((o) => `${o.name} [${o.shape.join('×')}] (${o.dtype})`)
                  .join(' · ')}
              </p>
            )}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <label className="px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-semibold flex items-center gap-1.5 cursor-pointer transition-colors">
            <Upload className="w-3.5 h-3.5" />
            <span>Carregar .tflite</span>
            <input
              type="file"
              accept=".tflite"
              onChange={(e) => void handleUploadTfliteFile(e)}
              className="hidden"
            />
          </label>

          <button
            type="button"
            disabled={modelStatus === 'loading'}
            onClick={() => void refreshTfliteModel(true)}
            className="px-3 py-1.5 rounded-lg bg-white hover:bg-slate-100 disabled:opacity-60 border border-slate-300 text-slate-800 text-xs font-semibold flex items-center gap-1.5 transition-colors"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${modelStatus === 'loading' ? 'animate-spin' : ''}`} />
            <span>Recarregar</span>
          </button>
        </div>
      </div>

      {scanMode === 'batch' ? (
        <div className="space-y-5">
          {/* Área de Recebimento de Várias Fotos */}
          <div
            onDragOver={(e) => {
              e.preventDefault();
              setIsDraggingFiles(true);
            }}
            onDragLeave={() => setIsDraggingFiles(false)}
            onDrop={(e) => {
              e.preventDefault();
              setIsDraggingFiles(false);
              if (e.dataTransfer.files?.length) {
                void enqueueBatchFiles(e.dataTransfer.files);
              }
            }}
            className={`bg-white rounded-xl border-2 border-dashed p-6 sm:p-8 text-center transition-colors space-y-4 ${
              isDraggingFiles
                ? 'border-indigo-500 bg-indigo-50/70'
                : 'border-slate-300 hover:border-indigo-400'
            }`}
          >
            <div className="w-12 h-12 rounded-xl bg-indigo-50 text-indigo-600 flex items-center justify-center mx-auto">
              <Images className="w-6 h-6" />
            </div>

            <div className="space-y-1 max-w-lg mx-auto">
              <h1 className="text-base font-bold text-slate-900">
                Receber Fotos dos Gabaritos e Corrigir Automaticamente
              </h1>
              <p className="text-xs text-slate-500 leading-relaxed">
                Selecione várias fotos da galeria do celular ou arraste para cá. O sistema salva
                cada foto, identifica a prova pelo QR Code, corrige todas as questões e gera o
                relatório completo da turma.
              </p>
            </div>

            <div className="flex flex-wrap items-center justify-center gap-3">
              <label className="px-5 py-2.5 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-xs sm:text-sm font-semibold flex items-center gap-2 cursor-pointer transition-colors">
                <Upload className="w-4 h-4" />
                <span>Selecionar Fotos dos Gabaritos</span>
                <input
                  type="file"
                  accept="image/*"
                  multiple
                  onChange={(e) => {
                    if (e.target.files?.length) {
                      void enqueueBatchFiles(e.target.files);
                    }
                    e.target.value = '';
                  }}
                  className="hidden"
                />
              </label>

              <label className="inline-flex items-center gap-2 text-xs font-medium text-slate-700 bg-slate-50 border border-slate-200 rounded-lg px-3.5 py-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={batchAutoSave}
                  onChange={(e) => setBatchAutoSave(e.target.checked)}
                  className="w-4 h-4 rounded text-indigo-600 focus:ring-indigo-500"
                />
                <span>Salvar notas automaticamente após ler</span>
              </label>
            </div>
          </div>

          {/* Resumo + Ações do Lote */}
          {batchItems.length > 0 && (
            <div className="bg-white rounded-xl border border-slate-200 p-5 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 pb-4">
                <div>
                  <h2 className="text-sm font-bold text-slate-900 flex items-center gap-2">
                    {isBatchProcessing && (
                      <Loader2 className="w-4 h-4 text-indigo-600 animate-spin" />
                    )}
                    <span>
                      {isBatchProcessing
                        ? `Corrigindo gabaritos (${batchSummary.total - batchSummary.processing}/${batchSummary.total})...`
                        : `Lote de Correções (${batchSummary.total} foto${batchSummary.total === 1 ? '' : 's'})`}
                    </span>
                  </h2>
                  <p className="text-xs text-slate-500 mt-0.5">
                    Salvas: <strong className="text-emerald-700">{batchSummary.saved}</strong>{' '}
                    {batchSummary.graded > 0 && (
                      <>
                        · Aguardando salvar:{' '}
                        <strong className="text-amber-700">{batchSummary.graded}</strong>{' '}
                      </>
                    )}
                    {batchSummary.errors > 0 && (
                      <>
                        · Erros: <strong className="text-rose-700">{batchSummary.errors}</strong>{' '}
                      </>
                    )}
                    {batchSummary.finishedCount > 0 && (
                      <>
                        · Média do lote:{' '}
                        <strong className="text-indigo-700 font-mono">
                          {batchSummary.avg.toFixed(1)}
                        </strong>
                      </>
                    )}
                  </p>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  {batchSummary.graded > 0 && (
                    <button
                      type="button"
                      onClick={handleSaveAllPendingBatch}
                      className="px-3.5 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold flex items-center gap-1.5 transition-colors"
                    >
                      <Save className="w-3.5 h-3.5" />
                      <span>Salvar Pendentes ({batchSummary.graded})</span>
                    </button>
                  )}

                  {batchSummary.finishedCount > 0 && (
                    <>
                      <button
                        type="button"
                        onClick={() => {
                          const firstExam =
                            allExams.find(
                              (e) =>
                                e.id ===
                                batchItems.find(
                                  (i) => i.status === 'saved' || i.status === 'graded'
                                )?.examId
                            ) || exam;
                          const batchAsResults: ExamResult[] = batchItems
                            .filter(
                              (i) =>
                                (i.status === 'saved' || i.status === 'graded') &&
                                i.examId === firstExam.id
                            )
                            .map((i) => ({
                              id: i.id,
                              examId: i.examId,
                              ownerId: 'professor',
                              studentName: i.studentName || 'ALUNO SEM NOME',
                              studentCode: i.studentCode,
                              score: i.score,
                              totalScore: i.totalScore,
                              correctCount: i.correctCount,
                              wrongCount: i.wrongCount,
                              totalQuestions: i.totalQuestions,
                              answers: i.answers,
                              createdAtMs: Date.now(),
                            }));
                          downloadExamResultsCsv(firstExam, batchAsResults);
                          onNotify('Planilha do lote baixada!', 'success');
                        }}
                        className="px-3.5 py-2 rounded-lg bg-emerald-50 hover:bg-emerald-100 border border-emerald-200 text-emerald-800 text-xs font-semibold flex items-center gap-1.5 transition-colors"
                      >
                        <FileSpreadsheet className="w-3.5 h-3.5" />
                        <span>Planilha</span>
                      </button>

                      <button
                        type="button"
                        onClick={() => {
                          const firstExam =
                            allExams.find(
                              (e) =>
                                e.id ===
                                batchItems.find(
                                  (i) => i.status === 'saved' || i.status === 'graded'
                                )?.examId
                            ) || exam;
                          const batchAsResults: ExamResult[] = batchItems
                            .filter(
                              (i) =>
                                (i.status === 'saved' || i.status === 'graded') &&
                                i.examId === firstExam.id
                            )
                            .map((i) => ({
                              id: i.id,
                              examId: i.examId,
                              ownerId: 'professor',
                              studentName: i.studentName || 'ALUNO SEM NOME',
                              studentCode: i.studentCode,
                              score: i.score,
                              totalScore: i.totalScore,
                              correctCount: i.correctCount,
                              wrongCount: i.wrongCount,
                              totalQuestions: i.totalQuestions,
                              answers: i.answers,
                              createdAtMs: Date.now(),
                            }));
                          downloadClassReportPdf(firstExam, batchAsResults);
                          onNotify('Relatório em PDF do lote baixado!', 'success');
                        }}
                        className="px-3.5 py-2 rounded-lg bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold flex items-center gap-1.5 transition-colors"
                      >
                        <FileDown className="w-3.5 h-3.5" />
                        <span>Baixar PDF</span>
                      </button>
                    </>
                  )}

                  {batchSummary.saved > 0 && (
                    <button
                      type="button"
                      onClick={() => onOpenReport(batchItems.find((i) => i.status === 'saved')?.examId)}
                      className="px-4 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-semibold flex items-center gap-1.5 transition-colors"
                    >
                      <FileBarChart2 className="w-4 h-4" />
                      <span>Ver Relatório</span>
                    </button>
                  )}

                  {!isBatchProcessing && (
                    <button
                      type="button"
                      onClick={() => setBatchItems([])}
                      className="px-3 py-2 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-semibold flex items-center gap-1.5 transition-colors"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                      <span>Limpar Fila</span>
                    </button>
                  )}
                </div>
              </div>

              {/* Lista de fotos do lote */}
              <div className="divide-y divide-slate-100 max-h-[520px] overflow-y-auto">
                {batchItems.map((item) => {
                  const itemExam = allExams.find((e) => e.id === item.examId) || exam;
                  return (
                    <div key={item.id} className="py-3 space-y-2.5">
                      <div className="flex flex-wrap sm:flex-nowrap items-center justify-between gap-3">
                        <div className="flex items-center gap-3 min-w-0">
                          <img
                            src={item.dataUrl}
                            alt={item.fileName}
                            className="w-14 h-18 object-cover rounded-lg border border-slate-200 bg-slate-100 shrink-0"
                          />
                          <div className="min-w-0">
                            <p className="text-xs sm:text-sm font-bold text-slate-900 truncate">
                              {item.studentName || item.fileName}
                            </p>
                            <p className="text-xs text-slate-500 truncate mt-0.5">
                              Prova: <span className="font-mono font-semibold">{item.examId}</span>
                              {item.studentCode ? ` · Mat: #${item.studentCode}` : ''}
                              {item.detectedQr ? ' · QR detectado' : ' · Prova ativa'}
                            </p>
                            {item.errorMessage && (
                              <p className="text-xs text-rose-600 mt-1">{item.errorMessage}</p>
                            )}
                          </div>
                        </div>

                        <div className="flex items-center gap-2.5 shrink-0 ml-auto">
                          {item.status === 'queued' && (
                            <span className="px-2.5 py-1 rounded-md bg-slate-100 text-slate-600 text-xs font-semibold">
                              Na fila
                            </span>
                          )}

                          {item.status === 'processing' && (
                            <span className="px-2.5 py-1 rounded-md bg-indigo-50 text-indigo-700 text-xs font-semibold flex items-center gap-1.5">
                              <Loader2 className="w-3.5 h-3.5 animate-spin" />
                              <span>Corrigindo...</span>
                            </span>
                          )}

                          {(item.status === 'saved' || item.status === 'graded') && (
                            <div className="flex items-center gap-2.5">
                              <button
                                type="button"
                                onClick={() => {
                                  downloadStudentResultPdf(
                                    itemExam,
                                    {
                                      id: item.id,
                                      examId: item.examId,
                                      ownerId: 'professor',
                                      studentName: item.studentName || 'ALUNO SEM NOME',
                                      studentCode: item.studentCode,
                                      score: item.score,
                                      totalScore: item.totalScore,
                                      correctCount: item.correctCount,
                                      wrongCount: item.wrongCount,
                                      totalQuestions: item.totalQuestions,
                                      answers: item.answers,
                                      createdAtMs: Date.now(),
                                    },
                                    { photoDataUrl: item.dataUrl }
                                  );
                                  onNotify(
                                    `Comprovante PDF de ${item.studentName || 'Aluno'} baixado!`,
                                    'success'
                                  );
                                }}
                                title="Baixar PDF desta prova corrigida"
                                className="px-2.5 py-1.5 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-800 text-xs font-semibold flex items-center gap-1 transition-colors"
                              >
                                <FileDown className="w-3.5 h-3.5" />
                                <span>PDF</span>
                              </button>
                              <div className="text-right">
                                <div className="text-sm font-extrabold font-mono text-slate-900 tabular-nums">
                                  {item.score.toFixed(1)}{' '}
                                  <span className="text-xs font-normal text-slate-500">
                                    / {item.totalScore}
                                  </span>
                                </div>
                                <div className="text-[11px] font-semibold text-emerald-700 flex items-center justify-end gap-1">
                                  <CheckCircle2 className="w-3 h-3" />
                                  <span>
                                    {item.status === 'saved'
                                      ? `Salva · ${item.correctCount}/${item.totalQuestions}`
                                      : `Lida · ${item.correctCount}/${item.totalQuestions}`}
                                  </span>
                                </div>
                              </div>
                            </div>
                          )}

                          {item.status === 'error' && (
                            <button
                              type="button"
                              disabled={isBatchProcessing}
                              onClick={() => handleRetryBatchItem(item.id)}
                              className="px-3 py-1.5 rounded-lg bg-rose-50 hover:bg-rose-100 text-rose-700 border border-rose-200 text-xs font-semibold flex items-center gap-1 transition-colors"
                            >
                              <RotateCcw className="w-3.5 h-3.5" />
                              <span>Tentar novamente</span>
                            </button>
                          )}
                        </div>
                      </div>

                      {(item.status === 'saved' || item.status === 'graded') &&
                        item.answers.length > 0 && (
                          <div className="pl-0 sm:pl-17">
                            <AnswerBadges
                              answers={item.answers}
                              questions={itemExam.questions}
                              showOpenDetails
                            />
                          </div>
                        )}
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          {/* Coluna Esquerda: Câmera / Upload */}
          <div className="lg:col-span-6 bg-white rounded-xl p-5 border border-slate-200 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-3">
              <div>
                <h1 className="text-base font-bold text-slate-900">Leitura Óptica por Câmera</h1>
                <p className="text-xs text-slate-500 mt-0.5">
                  Prova ativa: <span className="font-semibold text-slate-800">{exam.title}</span>{' '}
                  <span aria-hidden="true">·</span>{' '}
                  <span className="font-mono font-semibold text-indigo-700">{exam.id}</span>
                </p>
              </div>
            </div>

            {/* Status do QR Code */}
            <div className="bg-slate-50 border border-slate-200 rounded-lg px-3.5 py-2.5 flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-xs font-medium text-slate-700">
                <QrCode
                  className={`w-4 h-4 shrink-0 ${
                    detectedQr ? 'text-emerald-600' : 'text-slate-400'
                  }`}
                />
                <span>
                  {detectedQr
                    ? qrConfirmed
                      ? `QR Code confirmado (${detectedQr}) — iniciando leitura...`
                      : `QR Code detectado (${detectedQr}) — mantenha firme`
                    : cameraActive
                    ? 'Procurando QR Code central do cartão...'
                    : 'Abra a câmera ou envie uma ou várias fotos dos cartões'}
                </span>
              </div>
              {detectedQr && (
                <span className="text-xs font-mono font-bold text-indigo-700">{detectedQr}</span>
              )}
            </div>

            {/* Toggle Captura Automática */}
            <div className="flex items-center justify-between bg-slate-50 border border-slate-200 rounded-lg px-3.5 py-2.5">
              <label
                htmlFor="toggle-auto-capture"
                className="text-xs font-semibold text-slate-700 flex items-center gap-2 cursor-pointer"
              >
                <input
                  id="toggle-auto-capture"
                  type="checkbox"
                  checked={autoCapture}
                  onChange={(e) => setAutoCapture(e.target.checked)}
                  className="w-4 h-4 rounded text-indigo-600 focus:ring-indigo-500"
                />
                <span>Capturar automaticamente ao reconhecer o QR Code</span>
              </label>
            </div>

            {/* Área da Câmera / Prévia */}
            <div className="relative w-full aspect-[3/4] max-h-[460px] bg-slate-900 rounded-xl overflow-hidden flex items-center justify-center border border-slate-800">
              <video
                ref={videoRef}
                autoPlay
                muted
                playsInline
                className={`w-full h-full object-cover ${cameraActive ? 'block' : 'hidden'}`}
              />

              <canvas ref={captureCanvasRef} className="hidden" />
              <canvas ref={detectCanvasRef} className="hidden" />

              {previewDataUrl && !cameraActive && (
                <img
                  src={previewDataUrl}
                  alt="Prévia do cartão-resposta capturado"
                  className="w-full h-full object-contain bg-slate-950"
                />
              )}

              {!cameraActive && !previewDataUrl && (
                <div className="text-center p-6 space-y-3 max-w-xs">
                  <div className="w-14 h-14 rounded-xl bg-slate-800 text-indigo-400 flex items-center justify-center mx-auto">
                    <QrCode className="w-7 h-7" />
                  </div>
                  <p className="text-sm font-semibold text-slate-200">
                    Aponte a câmera para o cartão-resposta
                  </p>
                  <p className="text-xs text-slate-400 leading-relaxed">
                    O sistema identifica a prova pelo QR Code central, lê o nome, as bolinhas e as
                    questões abertas automaticamente.
                  </p>
                </div>
              )}

              {cameraActive && (
                <div className="absolute inset-0 pointer-events-none p-4 flex flex-col justify-between">
                  <div className="flex justify-between items-start">
                    <div className="w-7 h-7 border-t-3 border-l-3 border-emerald-400 rounded-tl-md" />
                    <div
                      className={`px-2.5 py-1 rounded-md border text-[11px] font-semibold flex items-center gap-1.5 ${
                        detectedQr
                          ? 'border-emerald-400 bg-emerald-950/85 text-emerald-200'
                          : 'border-amber-300/80 bg-black/65 text-amber-200'
                      }`}
                    >
                      <QrCode className="w-3.5 h-3.5" />
                      <span>{detectedQr ? detectedQr : 'Enquadre o QR Code'}</span>
                    </div>
                    <div className="w-7 h-7 border-t-3 border-r-3 border-emerald-400 rounded-tr-md" />
                  </div>

                  <div className="scanner-laser absolute left-5 right-5 top-12 h-0.5 bg-emerald-400/90" />

                  <div className="flex justify-between items-end">
                    <div className="w-7 h-7 border-b-3 border-l-3 border-emerald-400 rounded-bl-md" />
                    <span className="bg-black/75 text-white text-[11px] font-medium px-3 py-1 rounded-md">
                      Mantenha toda a folha A5 visível e sem sombras
                    </span>
                    <div className="w-7 h-7 border-b-3 border-r-3 border-emerald-400 rounded-br-md" />
                  </div>
                </div>
              )}

              {isAnalyzing && (
                <div className="absolute inset-0 bg-slate-950/85 backdrop-blur-xs flex flex-col items-center justify-center text-white p-6 text-center z-20">
                  <div className="w-12 h-12 border-4 border-indigo-400 border-t-transparent rounded-full animate-spin mb-4" />
                  <p className="text-base font-bold">Analisando cartão-resposta...</p>
                  <p className="text-xs text-slate-300 mt-1 max-w-xs">
                    Conferindo marcações objetivas, nome do aluno e respostas nas caixas
                  </p>
                </div>
              )}
            </div>

            {/* Botões de Controle */}
            <div className="flex flex-wrap gap-2.5">
              {!cameraActive && (
                <button
                  type="button"
                  onClick={startCamera}
                  className="flex-1 py-2.5 px-4 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-xs sm:text-sm font-semibold flex items-center justify-center gap-2 whitespace-nowrap transition-colors"
                >
                  {previewDataUrl ? (
                    <RefreshCw className="w-4 h-4" />
                  ) : (
                    <Video className="w-4 h-4" />
                  )}
                  <span>{previewDataUrl ? 'Ler Próximo Cartão' : 'Abrir Câmera'}</span>
                </button>
              )}

              {cameraActive && (
                <>
                  <button
                    type="button"
                    onClick={() => captureAndAnalyze(detectedQr)}
                    className="flex-1 py-2.5 px-4 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs sm:text-sm font-semibold flex items-center justify-center gap-2 whitespace-nowrap transition-colors"
                  >
                    <Aperture className="w-4 h-4" />
                    <span>Capturar Agora</span>
                  </button>

                  {torchSupported && (
                    <button
                      type="button"
                      onClick={handleToggleTorch}
                      className={`py-2.5 px-4 rounded-lg text-xs sm:text-sm font-semibold flex items-center justify-center gap-1.5 whitespace-nowrap border transition-colors ${
                        torchOn
                          ? 'bg-amber-400 border-amber-500 text-slate-950'
                          : 'bg-slate-100 border-slate-300 text-slate-800 hover:bg-slate-200'
                      }`}
                    >
                      <Flashlight className="w-4 h-4" />
                      <span>{torchOn ? 'Lanterna Ligada' : 'Lanterna'}</span>
                    </button>
                  )}

                  <button
                    type="button"
                    onClick={stopCamera}
                    className="py-2.5 px-4 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs sm:text-sm font-semibold whitespace-nowrap transition-colors"
                  >
                    Fechar
                  </button>
                </>
              )}

              <label className="flex-1 py-2.5 px-4 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-800 text-xs sm:text-sm font-semibold flex items-center justify-center gap-2 cursor-pointer border border-slate-300 whitespace-nowrap transition-colors">
                <Upload className="w-4 h-4" />
                <span>Enviar Foto(s)</span>
                <input
                  type="file"
                  accept="image/*"
                  multiple
                  onChange={handleFileUpload}
                  className="hidden"
                />
              </label>
            </div>
          </div>

          {/* Coluna Direita: Conferência e Ajuste Manual */}
          <div className="lg:col-span-6 bg-white rounded-xl p-5 border border-slate-200 space-y-5">
            <div className="flex items-center justify-between border-b border-slate-100 pb-3">
              <div>
                <h2 className="text-base font-bold text-slate-900">Conferência e Nota</h2>
                <p className="text-xs text-slate-500 mt-0.5">{scanStatusLabel}</p>
              </div>
              {savedSuccess && (
                <button
                  type="button"
                  onClick={() => onOpenReport(exam.id)}
                  className="text-xs font-semibold text-indigo-700 hover:text-indigo-800 flex items-center gap-1"
                >
                  <FileBarChart2 className="w-4 h-4" />
                  <span>Ver Relatório</span>
                </button>
              )}
            </div>

            {lastInference && (
              <div className="bg-slate-50 border border-slate-200 rounded-lg px-3.5 py-2.5 text-xs space-y-1">
                <div className="flex items-center justify-between gap-2 font-semibold text-slate-800">
                  <span>Inferência local TFLite ({lastInference.inferenceMs} ms)</span>
                  <span className="font-mono text-[11px] text-indigo-700">
                    {lastInference.decodedFromModel ? 'Respostas decodificadas' : 'Tensores brutos'}
                  </span>
                </div>
                {lastInference.summary && (
                  <p className="text-[11px] text-slate-600">{lastInference.summary}</p>
                )}
                {lastInference.outputs.map((out) => (
                  <p key={out.name} className="text-[11px] font-mono text-slate-600 truncate">
                    {out.name} [{out.shape.join('×')}]:{' '}
                    {out.values
                      .slice(0, 8)
                      .map((v) => (Number.isInteger(v) ? String(v) : v.toFixed(3)))
                      .join(', ')}
                    {out.values.length > 8 ? ', ...' : ''}
                  </p>
                ))}
              </div>
            )}

            {/* Dados do Aluno */}
            <div className="grid grid-cols-1 sm:grid-cols-12 gap-3">
              <div className="sm:col-span-8">
                <label
                  htmlFor="scanned-student-name"
                  className="block text-xs font-semibold text-slate-700 mb-1"
                >
                  Nome do Aluno
                </label>
                <input
                  id="scanned-student-name"
                  type="text"
                  maxLength={LIMITS.STUDENT_NAME_MAX}
                  value={studentName}
                  onChange={(e) => {
                    setStudentName(e.target.value.toUpperCase());
                    setSavedSuccess(false);
                  }}
                  placeholder="EX: MARIA CLARA SILVA"
                  className="w-full px-3.5 py-2.5 rounded-lg border border-slate-300 text-sm font-semibold uppercase focus:ring-2 focus:ring-indigo-500 outline-none"
                />
              </div>
              <div className="sm:col-span-4">
                <label
                  htmlFor="scanned-student-code"
                  className="block text-xs font-semibold text-slate-700 mb-1"
                >
                  Nº / Matrícula
                </label>
                <input
                  id="scanned-student-code"
                  type="text"
                  maxLength={LIMITS.STUDENT_CODE_MAX}
                  value={studentCode}
                  onChange={(e) => {
                    setStudentCode(e.target.value.slice(0, LIMITS.STUDENT_CODE_MAX));
                    setSavedSuccess(false);
                  }}
                  placeholder="0000"
                  className="w-full px-3.5 py-2.5 rounded-lg border border-slate-300 text-sm font-mono tabular-nums focus:ring-2 focus:ring-indigo-500 outline-none"
                />
              </div>
            </div>

            {/* Resumo Numérico */}
            <div className="grid grid-cols-3 gap-3 border-y border-slate-100 py-4">
              <div>
                <p className="text-xs font-medium text-slate-500">Nota Final</p>
                <p className="text-2xl font-extrabold text-indigo-700 font-mono tabular-nums mt-0.5">
                  {scannedAnswers.length > 0 ? totals.score.toFixed(1) : '--'}
                </p>
              </div>
              <div>
                <p className="text-xs font-medium text-slate-500">Acertos</p>
                <p className="text-2xl font-extrabold text-emerald-700 font-mono tabular-nums mt-0.5">
                  {scannedAnswers.length > 0
                    ? `${totals.correctCount}/${exam.questions.length}`
                    : '--'}
                </p>
              </div>
              <div>
                <p className="text-xs font-medium text-slate-500">Erros</p>
                <p className="text-2xl font-extrabold text-rose-700 font-mono tabular-nums mt-0.5">
                  {scannedAnswers.length > 0 ? totals.wrongCount : '--'}
                </p>
              </div>
            </div>

            {/* Lista de Questões Lidas */}
            <div>
              <p className="text-xs font-semibold text-slate-700 mb-2">
                Conferência por Questão (clique para ajustar manualmente se necessário):
              </p>

              {scannedAnswers.length === 0 ? (
                <div className="text-center py-10 px-4 text-xs text-slate-500 bg-slate-50 rounded-lg border border-dashed border-slate-300">
                  Capture ou envie a foto de um cartão-resposta para conferir cada questão.
                </div>
              ) : (
                <div className="divide-y divide-slate-100 max-h-[340px] overflow-y-auto pr-1">
                  {scannedAnswers.map((ans, idx) => {
                    const q = exam.questions[idx];
                    if (!q) return null;

                    if (q.type === 'open') {
                      const ratio = ans.openScore || 0;
                      return (
                        <div key={ans.num} className="py-3 space-y-2">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="flex items-center gap-2">
                              <span className="w-7 h-7 rounded-md bg-indigo-600 text-white text-xs font-mono font-bold flex items-center justify-center tabular-nums">
                                {String(ans.num).padStart(2, '0')}
                              </span>
                              <span className="text-xs font-bold text-slate-800">
                                Aberta · Gab: {q.expectedAnswer || 'Livre'}
                              </span>
                            </div>

                            <div className="flex items-center gap-1">
                              {[0, 0.5, 1].map((val) => (
                                <button
                                  key={val}
                                  type="button"
                                  onClick={() => handleOverrideOpenScore(idx, val)}
                                  className={`px-2.5 py-1 rounded-md text-xs font-semibold border transition-colors ${
                                    ratio === val
                                      ? val === 1
                                        ? 'bg-emerald-600 border-emerald-600 text-white'
                                        : val === 0.5
                                        ? 'bg-amber-500 border-amber-500 text-white'
                                        : 'bg-rose-600 border-rose-600 text-white'
                                      : 'bg-white border-slate-300 text-slate-700 hover:bg-slate-50'
                                  }`}
                                >
                                  {val * 100}%
                                </button>
                              ))}
                            </div>
                          </div>

                          <input
                            type="text"
                            maxLength={LIMITS.OPEN_ANSWER_MAX}
                            value={ans.writtenText}
                            onChange={(e) => handleOverrideOpenText(idx, e.target.value)}
                            placeholder="(Em branco)"
                            className="w-full px-3 py-1.5 rounded-md border border-slate-200 bg-slate-50 text-xs font-mono uppercase text-slate-900 focus:bg-white focus:ring-2 focus:ring-indigo-500 outline-none"
                          />

                          {ans.feedback && (
                            <p className="text-xs text-slate-600">
                              <span className="font-semibold">Avaliação:</span> {ans.feedback}
                            </p>
                          )}
                        </div>
                      );
                    }

                    const official = q.answer;
                    const isCorrect = ans.selected !== '' && ans.selected === official;
                    const isBlank = ans.selected === '';

                    return (
                      <div
                        key={ans.num}
                        className="py-2.5 flex flex-wrap items-center justify-between gap-2"
                      >
                        <div className="flex items-center gap-2.5">
                          <span
                            className={`w-7 h-7 rounded-md text-xs font-mono font-bold flex items-center justify-center tabular-nums ${
                              isCorrect
                                ? 'bg-emerald-600 text-white'
                                : isBlank
                                ? 'bg-amber-500 text-white'
                                : 'bg-rose-600 text-white'
                            }`}
                          >
                            {String(ans.num).padStart(2, '0')}
                          </span>

                          <div className="text-xs">
                            <div className="flex items-center gap-1.5 font-semibold text-slate-800">
                              {isCorrect ? (
                                <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600" />
                              ) : isBlank ? (
                                <AlertCircle className="w-3.5 h-3.5 text-amber-600" />
                              ) : (
                                <XCircle className="w-3.5 h-3.5 text-rose-600" />
                              )}
                              <span>
                                {isCorrect ? 'Correta' : isBlank ? 'Em branco' : 'Incorreta'}
                              </span>
                              <span aria-hidden="true">·</span>
                              <span className="text-slate-500">Gab: {official}</span>
                            </div>
                            {ans.feedback && (
                              <p className="text-[11px] text-amber-700 mt-0.5">{ans.feedback}</p>
                            )}
                          </div>
                        </div>

                        <div className="flex items-center gap-1">
                          {OPTIONS.map((opt) => {
                            const isSelected = ans.selected === opt;
                            let style =
                              'bg-white border-slate-300 text-slate-700 hover:border-indigo-400';
                            if (isSelected && opt === official) {
                              style = 'bg-emerald-600 border-emerald-600 text-white font-bold';
                            } else if (isSelected && opt !== official) {
                              style = 'bg-rose-600 border-rose-600 text-white font-bold';
                            }
                            return (
                              <button
                                key={opt}
                                type="button"
                                onClick={() => handleOverrideObjective(idx, opt)}
                                className={`w-8 h-8 rounded-lg text-xs border transition-colors ${style}`}
                              >
                                {opt}
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            {/* Ação Final */}
            <div className="pt-2 border-t border-slate-100 flex flex-wrap gap-2.5">
              <button
                type="button"
                disabled={scannedAnswers.length === 0 || isSaving}
                onClick={handleSave}
                className="flex-1 py-3 px-5 rounded-lg bg-emerald-600 hover:bg-emerald-700 disabled:bg-slate-300 disabled:cursor-not-allowed text-white text-sm font-semibold flex items-center justify-center gap-2 transition-colors"
              >
                <Save className="w-4 h-4" />
                <span>{isSaving ? 'Salvando...' : 'Salvar Nota e Foto'}</span>
              </button>

              <button
                type="button"
                disabled={scannedAnswers.length === 0}
                onClick={() => {
                  const cleanName = studentName.trim().toUpperCase() || 'ALUNO SEM NOME';
                  downloadStudentResultPdf(
                    exam,
                    {
                      id: crypto.randomUUID(),
                      examId: exam.id,
                      ownerId: 'professor',
                      studentName: cleanName.slice(0, LIMITS.STUDENT_NAME_MAX),
                      studentCode: studentCode.slice(0, LIMITS.STUDENT_CODE_MAX),
                      score: totals.score,
                      totalScore: exam.totalScore,
                      correctCount: totals.correctCount,
                      wrongCount: totals.wrongCount,
                      totalQuestions: exam.questions.length,
                      answers: scannedAnswers,
                      createdAtMs: Date.now(),
                    },
                    { photoDataUrl: previewDataUrl || null }
                  );
                  onNotify(`Comprovante PDF de ${cleanName} baixado!`, 'success');
                }}
                className="py-3 px-4 rounded-lg bg-slate-900 hover:bg-slate-800 disabled:bg-slate-300 disabled:cursor-not-allowed text-white text-sm font-semibold flex items-center justify-center gap-2 transition-colors"
              >
                <FileDown className="w-4 h-4" />
                <span>Baixar PDF</span>
              </button>

              {savedSuccess && (
                <button
                  type="button"
                  onClick={startCamera}
                  className="py-3 px-5 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-sm font-semibold flex items-center justify-center gap-2 transition-colors"
                >
                  <Video className="w-4 h-4" />
                  <span>Próximo Aluno</span>
                </button>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
