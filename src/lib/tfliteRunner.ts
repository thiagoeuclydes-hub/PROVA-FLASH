import {
  CompiledModel,
  Environment,
  loadAndCompile,
  loadLiteRt,
  Tensor,
  type DType,
} from '@litertjs/core';
import { OPTIONS, type Exam, type ScannedAnswer } from '../types';
import {
  extractSheetCharacterBoxesFromDataUrl,
  type CharacterBoxPatch,
} from './omrReader';

export const DEFAULT_TFLITE_MODEL_URLS = ['/letras_ia.tflite', '/modelo.tflite'] as const;
export const DEFAULT_TFLITE_MODEL_URL = DEFAULT_TFLITE_MODEL_URLS[0];
export const LITERT_WASM_PATH = '/litert/';

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';

export interface TfliteTensorSpec {
  name: string;
  shape: number[];
  dtype: string;
}

export type TfliteModelMode = 'letter-ocr' | 'sheet-classifier';

export interface TfliteModelMetadata {
  url: string;
  byteSize: number;
  mode: TfliteModelMode;
  inputs: TfliteTensorSpec[];
  outputs: TfliteTensorSpec[];
  loadedAt: number;
}

export type TfliteModelLoadResult =
  | {
      status: 'loaded';
      metadata: TfliteModelMetadata;
      model: CompiledModel;
    }
  | {
      status: 'missing';
      url: string;
      message: string;
    }
  | {
      status: 'error';
      url: string;
      message: string;
    };

export interface TfliteOutputTensorData {
  name: string;
  shape: number[];
  values: number[];
}

export interface TfliteInferenceResult {
  answers: ScannedAnswer[];
  decodedFromModel: boolean;
  inferenceMs: number;
  outputs: TfliteOutputTensorData[];
  modelMetadata: TfliteModelMetadata;
}

export interface TfliteSheetTextResult {
  detected: boolean;
  studentName: string;
  openTexts: Record<number, { writtenText: string; autoScore: number; feedback: string }>;
  inferenceMs: number;
  boxesRead: number;
  modelMetadata: TfliteModelMetadata;
}

export class TfliteModelNotFoundError extends Error {
  readonly url: string;

  constructor(url: string, message: string) {
    super(message);
    this.name = 'TfliteModelNotFoundError';
    this.url = url;
  }
}

let litertLoadPromise: Promise<void> | null = null;
let cachedEntry: {
  url: string;
  model: CompiledModel;
  metadata: TfliteModelMetadata;
} | null = null;
let inflightLoad: Promise<TfliteModelLoadResult> | null = null;

function ensureLiteRtReady(): Promise<void> {
  if (!litertLoadPromise) {
    litertLoadPromise = loadLiteRt(LITERT_WASM_PATH).then(() => undefined);
  }
  return litertLoadPromise;
}

function looksLikeHtmlDocument(buffer: ArrayBuffer): boolean {
  if (buffer.byteLength < 16) return true;
  const bytes = new Uint8Array(buffer, 0, Math.min(64, buffer.byteLength));
  let start = 0;
  while (
    start < bytes.length &&
    (bytes[start] === 0x20 || bytes[start] === 0x09 || bytes[start] === 0x0a || bytes[start] === 0x0d)
  ) {
    start += 1;
  }
  return bytes[start] === 0x3c || bytes[start] === 0x7b;
}

function detectModelMode(inputs: TfliteTensorSpec[], outputs: TfliteTensorSpec[]): TfliteModelMode {
  const inShape = inputs[0]?.shape ?? [];
  const outShape = outputs[0]?.shape ?? [];
  const is28x28x1 =
    inShape.length === 4 &&
    Math.abs(inShape[1]) === 28 &&
    Math.abs(inShape[2]) === 28 &&
    Math.abs(inShape[3]) === 1;
  const is26Letters =
    (outShape.length === 2 && outShape[1] === 26) || (outShape.length === 1 && outShape[0] === 26);
  if (is28x28x1 && is26Letters) {
    return 'letter-ocr';
  }
  return 'sheet-classifier';
}

function extractMetadata(
  url: string,
  byteSize: number,
  model: CompiledModel
): TfliteModelMetadata {
  const inputs: TfliteTensorSpec[] = model.getInputDetails().map((info) => ({
    name: info.name,
    shape: Array.from(info.shape),
    dtype: info.dtype,
  }));
  const outputs: TfliteTensorSpec[] = model.getOutputDetails().map((info) => ({
    name: info.name,
    shape: Array.from(info.shape),
    dtype: info.dtype,
  }));
  return {
    url,
    byteSize,
    mode: detectModelMode(inputs, outputs),
    inputs,
    outputs,
    loadedAt: Date.now(),
  };
}

type LiteRtHandle = Tensor['liteRtTensorHandle'];

interface InternalCompiledModelBridge {
  liteRtCompiledModel?: {
    run: (signatureIndex: number, inputTensors: LiteRtHandle[]) => Promise<LiteRtHandle[]>;
  };
  options?: {
    environment?: Environment;
  };
}

async function runCompiledModel(
  model: CompiledModel,
  inputTensors: Tensor[]
): Promise<Tensor[]> {
  const inputDetails = model.getInputDetails();
  const hasDynamicDim = inputDetails.some((d) => Array.from(d.shape).some((s) => s < 0));

  if (!hasDynamicDim) {
    return model.run(inputTensors);
  }

  // LiteRT.js's high-level shape check rejects concrete [1, ...] tensors when the model
  // signature uses -1 for dynamic batch dimensions; invoke the compiled WASM runner directly.
  const bridge = model as unknown as InternalCompiledModelBridge;
  if (!bridge.liteRtCompiledModel) {
    return model.run(inputTensors);
  }

  const outHandles = await bridge.liteRtCompiledModel.run(
    0,
    inputTensors.map((t) => t.liteRtTensorHandle)
  );
  return outHandles.map((handle) => new Tensor(handle, bridge.options?.environment));
}

export function getCachedTfliteMetadata(): TfliteModelMetadata | null {
  return cachedEntry?.metadata ?? null;
}

async function tryFetchAndCompileUrl(url: string): Promise<TfliteModelLoadResult> {
  const response = await fetch(url, { cache: 'no-store' });
  if (response.status === 404) {
    return {
      status: 'missing',
      url,
      message: `Arquivo ${url} não encontrado.`,
    };
  }
  if (!response.ok) {
    return {
      status: 'error',
      url,
      message: `Falha ao baixar ${url} (HTTP ${response.status}).`,
    };
  }

  const contentType = (response.headers.get('content-type') || '').toLowerCase();
  if (contentType.includes('text/html') || contentType.includes('application/json')) {
    return {
      status: 'missing',
      url,
      message: `Nenhum modelo .tflite publicado em ${url}.`,
    };
  }

  const buffer = await response.arrayBuffer();
  if (looksLikeHtmlDocument(buffer)) {
    return {
      status: 'missing',
      url,
      message: `Nenhum modelo .tflite válido encontrado em ${url}.`,
    };
  }

  const bytes = new Uint8Array(buffer);
  const model = await loadAndCompile(bytes, { accelerator: 'wasm' });
  const metadata = extractMetadata(url, buffer.byteLength, model);
  return { status: 'loaded', metadata, model };
}

export async function loadExternalTfliteModel(
  preferredUrl?: string,
  forceReload = false
): Promise<TfliteModelLoadResult> {
  if (!forceReload && cachedEntry) {
    if (!preferredUrl || cachedEntry.url === preferredUrl || cachedEntry.url.startsWith('local:')) {
      return {
        status: 'loaded',
        metadata: cachedEntry.metadata,
        model: cachedEntry.model,
      };
    }
  }

  if (forceReload && cachedEntry) {
    cachedEntry.model.delete();
    cachedEntry = null;
  }

  if (inflightLoad && !forceReload) {
    return inflightLoad;
  }

  const urlsToTry = preferredUrl
    ? [preferredUrl]
    : [...DEFAULT_TFLITE_MODEL_URLS];

  const promise = (async (): Promise<TfliteModelLoadResult> => {
    try {
      await ensureLiteRtReady();

      let lastError: TfliteModelLoadResult | null = null;
      for (const candidateUrl of urlsToTry) {
        try {
          const result = await tryFetchAndCompileUrl(candidateUrl);
          if (result.status === 'loaded') {
            cachedEntry = {
              url: candidateUrl,
              model: result.model,
              metadata: result.metadata,
            };
            return result;
          }
          if (result.status === 'error') {
            lastError = result;
          }
        } catch (err) {
          const msg = err instanceof Error ? err.message : 'Erro desconhecido ao inicializar .tflite.';
          lastError = {
            status: 'error',
            url: candidateUrl,
            message: `Erro ao inicializar ${candidateUrl}: ${msg}`,
          };
        }
      }

      if (lastError) {
        return lastError;
      }

      return {
        status: 'missing',
        url: urlsToTry[0],
        message: 'Nenhum arquivo .tflite encontrado em public/letras_ia.tflite ou public/modelo.tflite.',
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Erro ao iniciar motor LiteRT WebAssembly.';
      return {
        status: 'error',
        url: urlsToTry[0],
        message: msg,
      };
    } finally {
      inflightLoad = null;
    }
  })();

  inflightLoad = promise;
  return promise;
}

export async function loadTfliteModelFromFile(file: File): Promise<TfliteModelLoadResult> {
  const sourceLabel = `local:${file.name}`;
  try {
    await ensureLiteRtReady();
    const buffer = await file.arrayBuffer();
    if (looksLikeHtmlDocument(buffer)) {
      return {
        status: 'error',
        url: sourceLabel,
        message: `O arquivo "${file.name}" não parece ser um modelo .tflite válido.`,
      };
    }

    const bytes = new Uint8Array(buffer);
    const model = await loadAndCompile(bytes, { accelerator: 'wasm' });
    const metadata = extractMetadata(sourceLabel, buffer.byteLength, model);

    if (cachedEntry) {
      cachedEntry.model.delete();
    }
    cachedEntry = { url: sourceLabel, model, metadata };
    return {
      status: 'loaded',
      metadata,
      model,
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Erro desconhecido ao abrir .tflite.';
    return {
      status: 'error',
      url: sourceLabel,
      message: `Erro ao carregar "${file.name}": ${msg}`,
    };
  }
}

async function classifyLetterBoxes(
  model: CompiledModel,
  boxes: Array<CharacterBoxPatch | null>
): Promise<{ text: string; nonEmptyCount: number }> {
  let raw = '';
  let nonEmptyCount = 0;

  for (const box of boxes) {
    if (!box) {
      raw += ' ';
      continue;
    }

    nonEmptyCount += 1;
    const inputTensor = new Tensor(box.patch, [1, 28, 28, 1], 'float32');
    let outputTensors: Tensor[] = [];
    try {
      outputTensors = await runCompiledModel(model, [inputTensor]);
      if (outputTensors.length > 0) {
        const probs = await outputTensors[0].data();
        let bestIdx = 0;
        let bestVal = -Infinity;
        for (let i = 0; i < Math.min(26, probs.length); i++) {
          const v = Number(probs[i]);
          if (v > bestVal) {
            bestVal = v;
            bestIdx = i;
          }
        }
        raw += ALPHABET[bestIdx] || '?';
      } else {
        raw += '?';
      }
    } finally {
      inputTensor.delete();
      for (const out of outputTensors) {
        out.delete();
      }
    }
  }

  return {
    text: raw.replace(/\s+/g, ' ').trim(),
    nonEmptyCount,
  };
}

function normalizePortugueseCompare(text: string): string {
  return text
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '');
}

function scoreOpenTextSimilarity(predicted: string, expected: string): { score: number; feedback: string } {
  const cleanPred = normalizePortugueseCompare(predicted);
  const cleanExp = normalizePortugueseCompare(expected);
  if (!cleanExp) {
    return { score: 0, feedback: cleanPred ? 'Texto lido — atribua a nota (0%, 50%, 100%)' : '' };
  }
  if (!cleanPred) {
    return { score: 0, feedback: 'Sem resposta nas caixas' };
  }
  if (cleanPred === cleanExp) {
    return { score: 1, feedback: 'Correspondência exata com o gabarito' };
  }

  // Levenshtein ratio for tolerance to occasional handwritten letter confusion
  const n = cleanPred.length;
  const m = cleanExp.length;
  const dp: number[] = Array.from({ length: m + 1 }, (_, j) => j);
  for (let i = 1; i <= n; i++) {
    let prev = dp[0];
    dp[0] = i;
    for (let j = 1; j <= m; j++) {
      const tmp = dp[j];
      const cost = cleanPred[i - 1] === cleanExp[j - 1] ? 0 : 1;
      dp[j] = Math.min(dp[j] + 1, dp[j - 1] + 1, prev + cost);
      prev = tmp;
    }
  }
  const dist = dp[m];
  const sim = 1 - dist / Math.max(n, m);

  if (sim >= 0.72) {
    return { score: 1, feedback: `Leitura local compatível (${Math.round(sim * 100)}%) — confira` };
  }
  if (sim >= 0.45) {
    return { score: 0.5, feedback: `Parcialmente compatível (${Math.round(sim * 100)}%) — confira` };
  }
  return { score: 0, feedback: 'Divergente do gabarito — confira' };
}

export async function readSheetTextWithTflite(
  dataUrl: string,
  targetExam: Exam
): Promise<TfliteSheetTextResult | null> {
  const loadResult = await loadExternalTfliteModel();
  if (loadResult.status !== 'loaded' || loadResult.metadata.mode !== 'letter-ocr') {
    return null;
  }

  const t0 = performance.now();
  const extracted = await extractSheetCharacterBoxesFromDataUrl(dataUrl, targetExam);
  if (!extracted.detected) {
    return {
      detected: false,
      studentName: '',
      openTexts: {},
      inferenceMs: Math.round((performance.now() - t0) * 10) / 10,
      boxesRead: 0,
      modelMetadata: loadResult.metadata,
    };
  }

  const nameRes = await classifyLetterBoxes(loadResult.model, extracted.nameBoxes);
  let boxesRead = nameRes.nonEmptyCount;

  const openTexts: TfliteSheetTextResult['openTexts'] = {};
  for (const openQ of extracted.openQuestionBoxes) {
    const qRes = await classifyLetterBoxes(loadResult.model, openQ.boxes);
    boxesRead += qRes.nonEmptyCount;
    const { score, feedback } = scoreOpenTextSimilarity(qRes.text, openQ.expectedAnswer);
    openTexts[openQ.questionNum] = {
      writtenText: qRes.text,
      autoScore: score,
      feedback,
    };
  }

  return {
    detected: true,
    studentName: nameRes.text,
    openTexts,
    inferenceMs: Math.round((performance.now() - t0) * 10) / 10,
    boxesRead,
    modelMetadata: loadResult.metadata,
  };
}

interface ResolvedInputLayout {
  height: number;
  width: number;
  channels: 1 | 3;
  hasBatchDim: boolean;
  isNchw: boolean;
}

function resolveInputLayout(shape: number[]): ResolvedInputLayout {
  if (shape.length === 4) {
    const [, d1, d2, d3] = shape;
    if ((Math.abs(d1) === 1 || Math.abs(d1) === 3) && Math.abs(d3) !== 1 && Math.abs(d3) !== 3) {
      return {
        channels: Math.abs(d1) === 1 ? 1 : 3,
        height: d2 > 0 ? d2 : 224,
        width: d3 > 0 ? d3 : 224,
        hasBatchDim: true,
        isNchw: true,
      };
    }
    return {
      height: d1 > 0 ? d1 : 224,
      width: d2 > 0 ? d2 : 224,
      channels: Math.abs(d3) === 1 ? 1 : 3,
      hasBatchDim: true,
      isNchw: false,
    };
  }

  if (shape.length === 3) {
    const [d0, d1, d2] = shape;
    if ((Math.abs(d0) === 1 || Math.abs(d0) === 3) && Math.abs(d2) !== 1 && Math.abs(d2) !== 3) {
      return {
        channels: Math.abs(d0) === 1 ? 1 : 3,
        height: d1 > 0 ? d1 : 224,
        width: d2 > 0 ? d2 : 224,
        hasBatchDim: false,
        isNchw: true,
      };
    }
    return {
      height: d0 > 0 ? d0 : 224,
      width: d1 > 0 ? d1 : 224,
      channels: Math.abs(d2) === 1 ? 1 : 3,
      hasBatchDim: false,
      isNchw: false,
    };
  }

  return {
    height: 224,
    width: 224,
    channels: 3,
    hasBatchDim: true,
    isNchw: false,
  };
}

function loadImageElement(dataUrl: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('Não foi possível decodificar a imagem do cartão-resposta.'));
    img.src = dataUrl;
  });
}

function createBlankAnswers(targetExam: Exam, feedback = ''): ScannedAnswer[] {
  return targetExam.questions.map((q) => ({
    num: q.num,
    type: q.type,
    selected: '',
    writtenText: '',
    openScore: 0,
    feedback,
    expectedAnswer: q.type === 'open' ? q.expectedAnswer || '' : '',
  }));
}

function decodeOutputsToAnswers(
  outputs: TfliteOutputTensorData[],
  targetExam: Exam
): { answers: ScannedAnswer[]; decodedFromModel: boolean } {
  const qCount = targetExam.questions.length;
  if (outputs.length === 0 || qCount === 0) {
    return { answers: createBlankAnswers(targetExam), decodedFromModel: false };
  }

  const primary = outputs[0];
  const { shape, values } = primary;

  // Format 1: [1, Q, K] or [Q, K] where K >= 5 (class probabilities/logits for A..E [, blank])
  const dims = shape.length === 3 && shape[0] === 1 ? shape.slice(1) : shape;
  if (dims.length === 2 && dims[0] >= qCount && (dims[1] === 5 || dims[1] === 6)) {
    const numClasses = dims[1];
    const answers: ScannedAnswer[] = targetExam.questions.map((q, qIdx) => {
      if (q.type === 'open') {
        return {
          num: q.num,
          type: 'open',
          selected: '',
          writtenText: '',
          openScore: 0,
          feedback: '',
          expectedAnswer: q.expectedAnswer || '',
        };
      }
      const offset = qIdx * numClasses;
      let bestIdx = 0;
      let bestVal = values[offset] ?? -Infinity;
      for (let c = 1; c < numClasses; c++) {
        const val = values[offset + c] ?? -Infinity;
        if (val > bestVal) {
          bestVal = val;
          bestIdx = c;
        }
      }
      const selected = bestIdx < OPTIONS.length ? OPTIONS[bestIdx] : '';
      return {
        num: q.num,
        type: 'objective',
        selected,
        writtenText: '',
        openScore: 0,
        feedback: selected ? `TFLite (${bestVal.toFixed(2)})` : '',
        expectedAnswer: '',
      };
    });
    return { answers, decodedFromModel: true };
  }

  // Format 2: Flattened [1, Q * 5] or [1, Q * 6]
  if (
    (shape.length === 2 && shape[0] === 1 && (shape[1] === qCount * 5 || shape[1] === qCount * 6)) ||
    (shape.length === 1 && (shape[0] === qCount * 5 || shape[0] === qCount * 6))
  ) {
    const totalLen = values.length;
    const stride = totalLen === qCount * 6 ? 6 : 5;
    const answers: ScannedAnswer[] = targetExam.questions.map((q, qIdx) => {
      if (q.type === 'open') {
        return {
          num: q.num,
          type: 'open',
          selected: '',
          writtenText: '',
          openScore: 0,
          feedback: '',
          expectedAnswer: q.expectedAnswer || '',
        };
      }
      const offset = qIdx * stride;
      let bestIdx = 0;
      let bestVal = values[offset] ?? -Infinity;
      for (let c = 1; c < stride; c++) {
        const val = values[offset + c] ?? -Infinity;
        if (val > bestVal) {
          bestVal = val;
          bestIdx = c;
        }
      }
      const selected = bestIdx < OPTIONS.length ? OPTIONS[bestIdx] : '';
      return {
        num: q.num,
        type: 'objective',
        selected,
        writtenText: '',
        openScore: 0,
        feedback: selected ? `TFLite (${bestVal.toFixed(2)})` : '',
        expectedAnswer: '',
      };
    });
    return { answers, decodedFromModel: true };
  }

  // Format 3: Direct class indices [1, Q] or [Q] with integers in [-1..5]
  const flatLen = shape.length === 2 && shape[0] === 1 ? shape[1] : shape.length === 1 ? shape[0] : -1;
  if (
    flatLen >= qCount &&
    values.slice(0, qCount).every((v) => Number.isInteger(v) && v >= -1 && v <= 5)
  ) {
    const answers: ScannedAnswer[] = targetExam.questions.map((q, qIdx) => {
      if (q.type === 'open') {
        return {
          num: q.num,
          type: 'open',
          selected: '',
          writtenText: '',
          openScore: 0,
          feedback: '',
          expectedAnswer: q.expectedAnswer || '',
        };
      }
      const cls = values[qIdx];
      const selected = cls >= 0 && cls < OPTIONS.length ? OPTIONS[cls] : '';
      return {
        num: q.num,
        type: 'objective',
        selected,
        writtenText: '',
        openScore: 0,
        feedback: '',
        expectedAnswer: '',
      };
    });
    return { answers, decodedFromModel: true };
  }

  return {
    answers: createBlankAnswers(targetExam),
    decodedFromModel: false,
  };
}

export async function runTfliteInferenceOnImage(
  dataUrl: string,
  targetExam: Exam,
  modelUrl?: string
): Promise<TfliteInferenceResult> {
  const loadResult = await loadExternalTfliteModel(modelUrl);
  if (loadResult.status === 'missing') {
    throw new TfliteModelNotFoundError(loadResult.url, loadResult.message);
  }
  if (loadResult.status === 'error') {
    throw new Error(loadResult.message);
  }

  const { model, metadata } = loadResult;
  if (metadata.inputs.length === 0) {
    throw new Error('O modelo .tflite carregado não possui tensores de entrada.');
  }

  const primaryInput = metadata.inputs[0];
  const layout = resolveInputLayout(primaryInput.shape);

  const img = await loadImageElement(dataUrl);
  const canvas = document.createElement('canvas');
  canvas.width = layout.width;
  canvas.height = layout.height;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) {
    throw new Error('Falha ao preparar canvas para inferência TFLite.');
  }
  ctx.drawImage(img, 0, 0, layout.width, layout.height);
  const rgba = ctx.getImageData(0, 0, layout.width, layout.height).data;

  const pixelCount = layout.width * layout.height;
  const elemCount = pixelCount * layout.channels;
  const f32 = new Float32Array(elemCount);

  for (let i = 0; i < pixelCount; i++) {
    const r = rgba[i * 4];
    const g = rgba[i * 4 + 1];
    const b = rgba[i * 4 + 2];
    if (layout.channels === 1) {
      f32[i] = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
    } else if (layout.isNchw) {
      f32[i] = r / 255;
      f32[pixelCount + i] = g / 255;
      f32[pixelCount * 2 + i] = b / 255;
    } else {
      f32[i * 3] = r / 255;
      f32[i * 3 + 1] = g / 255;
      f32[i * 3 + 2] = b / 255;
    }
  }

  const concreteShape = primaryInput.shape.map((d) => (d < 0 ? 1 : d));
  const dtype: DType = primaryInput.dtype === 'uint8' ? 'uint8' : primaryInput.dtype === 'int32' ? 'int32' : 'float32';
  const typedData =
    dtype === 'uint8'
      ? Uint8Array.from(f32, (v) => Math.round(v * 255))
      : dtype === 'int32'
      ? Int32Array.from(f32, (v) => Math.round(v * 255))
      : f32;

  const inputTensor = new Tensor(typedData, concreteShape, dtype);
  let outputTensors: Tensor[] = [];

  try {
    const t0 = performance.now();
    outputTensors = await runCompiledModel(model, [inputTensor]);
    const inferenceMs = Math.round((performance.now() - t0) * 10) / 10;

    const outputs: TfliteOutputTensorData[] = [];
    for (let idx = 0; idx < outputTensors.length; idx++) {
      const outTensor = outputTensors[idx];
      const typedArray = await outTensor.data();
      outputs.push({
        name: metadata.outputs[idx]?.name || `output_${idx}`,
        shape: Array.from(outTensor.shape),
        values: Array.from(typedArray as Float32Array),
      });
    }

    const decoded = decodeOutputsToAnswers(outputs, targetExam);
    return {
      answers: decoded.answers,
      decodedFromModel: decoded.decodedFromModel,
      inferenceMs,
      outputs,
      modelMetadata: metadata,
    };
  } finally {
    inputTensor.delete();
    for (const out of outputTensors) {
      out.delete();
    }
  }
}
