import '@tensorflow/tfjs-backend-cpu';
import * as tf from '@tensorflow/tfjs-core';
import * as tflite from '@tensorflow/tfjs-tflite';
import { OPTIONS, type Exam, type ScannedAnswer } from '../types';

export const DEFAULT_TFLITE_MODEL_URL = '/modelo.tflite';
export const TFLITE_WASM_PATH = '/tflite/';

export interface TfliteTensorSpec {
  name: string;
  shape: number[];
  dtype: string;
}

export interface TfliteModelMetadata {
  url: string;
  byteSize: number;
  inputs: TfliteTensorSpec[];
  outputs: TfliteTensorSpec[];
  loadedAt: number;
}

export type TfliteModelLoadResult =
  | {
      status: 'loaded';
      metadata: TfliteModelMetadata;
      model: tflite.TFLiteModel;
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

export class TfliteModelNotFoundError extends Error {
  readonly url: string;

  constructor(url: string, message: string) {
    super(message);
    this.name = 'TfliteModelNotFoundError';
    this.url = url;
  }
}

let wasmConfigured = false;
let cachedEntry: {
  url: string;
  model: tflite.TFLiteModel;
  metadata: TfliteModelMetadata;
} | null = null;
let inflightLoad: Promise<TfliteModelLoadResult> | null = null;

function ensureTfliteRuntimeReady(): Promise<void> {
  if (!wasmConfigured) {
    tflite.setWasmPath(TFLITE_WASM_PATH);
    wasmConfigured = true;
  }
  return (async () => {
    if (tf.getBackend() !== 'cpu') {
      await tf.setBackend('cpu');
    }
    await tf.ready();
  })();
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
  // HTML / XML / JSON responses start with '<' or '{'
  return bytes[start] === 0x3c || bytes[start] === 0x7b;
}

export function getCachedTfliteMetadata(): TfliteModelMetadata | null {
  return cachedEntry?.metadata ?? null;
}

export async function loadExternalTfliteModel(
  url: string = DEFAULT_TFLITE_MODEL_URL,
  forceReload = false
): Promise<TfliteModelLoadResult> {
  if (!forceReload && cachedEntry && (cachedEntry.url === url || cachedEntry.url.startsWith('local:'))) {
    return {
      status: 'loaded',
      metadata: cachedEntry.metadata,
      model: cachedEntry.model,
    };
  }

  if (forceReload) {
    cachedEntry = null;
  }

  if (inflightLoad && !forceReload) {
    return inflightLoad;
  }

  const promise = (async (): Promise<TfliteModelLoadResult> => {
    try {
      await ensureTfliteRuntimeReady();

      const response = await fetch(url, { cache: 'no-store' });
      if (response.status === 404) {
        return {
          status: 'missing',
          url,
          message: `Arquivo ${url} não encontrado. Coloque seu modelo em public/modelo.tflite.`,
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
          message: `Nenhum modelo .tflite publicado em ${url}. Adicione o arquivo em public/modelo.tflite.`,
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

      const model = await tflite.loadTFLiteModel(buffer);
      const metadata: TfliteModelMetadata = {
        url,
        byteSize: buffer.byteLength,
        inputs: model.inputs.map((info) => ({
          name: info.name,
          shape: [...(info.shape ?? [])],
          dtype: String(info.dtype),
        })),
        outputs: model.outputs.map((info) => ({
          name: info.name,
          shape: [...(info.shape ?? [])],
          dtype: String(info.dtype),
        })),
        loadedAt: Date.now(),
      };

      cachedEntry = { url, model, metadata };
      return {
        status: 'loaded',
        metadata,
        model,
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Erro desconhecido ao carregar modelo TFLite.';
      return {
        status: 'error',
        url,
        message: `Erro ao inicializar ${url}: ${msg}`,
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
    await ensureTfliteRuntimeReady();
    const buffer = await file.arrayBuffer();
    if (looksLikeHtmlDocument(buffer)) {
      return {
        status: 'error',
        url: sourceLabel,
        message: `O arquivo "${file.name}" não parece ser um modelo .tflite válido.`,
      };
    }

    const model = await tflite.loadTFLiteModel(buffer);
    const metadata: TfliteModelMetadata = {
      url: sourceLabel,
      byteSize: buffer.byteLength,
      inputs: model.inputs.map((info) => ({
        name: info.name,
        shape: [...(info.shape ?? [])],
        dtype: String(info.dtype),
      })),
      outputs: model.outputs.map((info) => ({
        name: info.name,
        shape: [...(info.shape ?? [])],
        dtype: String(info.dtype),
      })),
      loadedAt: Date.now(),
    };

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
    if ((d1 === 1 || d1 === 3) && d3 !== 1 && d3 !== 3) {
      return {
        channels: d1 === 1 ? 1 : 3,
        height: d2 > 0 ? d2 : 224,
        width: d3 > 0 ? d3 : 224,
        hasBatchDim: true,
        isNchw: true,
      };
    }
    return {
      height: d1 > 0 ? d1 : 224,
      width: d2 > 0 ? d2 : 224,
      channels: d3 === 1 ? 1 : 3,
      hasBatchDim: true,
      isNchw: false,
    };
  }

  if (shape.length === 3) {
    const [d0, d1, d2] = shape;
    if ((d0 === 1 || d0 === 3) && d2 !== 1 && d2 !== 3) {
      return {
        channels: d0 === 1 ? 1 : 3,
        height: d1 > 0 ? d1 : 224,
        width: d2 > 0 ? d2 : 224,
        hasBatchDim: false,
        isNchw: true,
      };
    }
    return {
      height: d0 > 0 ? d0 : 224,
      width: d1 > 0 ? d1 : 224,
      channels: d2 === 1 ? 1 : 3,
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
  modelUrl: string = DEFAULT_TFLITE_MODEL_URL
): Promise<TfliteInferenceResult> {
  const loadResult = await loadExternalTfliteModel(modelUrl);
  if (loadResult.status === 'missing') {
    throw new TfliteModelNotFoundError(modelUrl, loadResult.message);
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

  const tensorsToDispose: tf.Tensor[] = [];
  try {
    const inputTensor = tf.tidy(() => {
      let t: tf.Tensor = tf.browser.fromPixels(canvas, layout.channels);
      if (layout.isNchw) {
        t = tf.transpose(t, [2, 0, 1]);
      }

      if (primaryInput.dtype === 'int32') {
        t = tf.cast(t, 'int32');
      } else if (primaryInput.dtype === 'bool') {
        t = tf.greater(t, 127);
      } else {
        t = tf.div(tf.cast(t, 'float32'), 255);
      }

      return layout.hasBatchDim ? tf.expandDims(t, 0) : t;
    });
    tensorsToDispose.push(inputTensor);

    const t0 = performance.now();
    const rawOutput = model.predict(inputTensor);
    const inferenceMs = Math.round((performance.now() - t0) * 10) / 10;

    const outputEntries: Array<[string, tf.Tensor]> = [];
    if (rawOutput instanceof tf.Tensor) {
      outputEntries.push([metadata.outputs[0]?.name || 'output_0', rawOutput]);
      tensorsToDispose.push(rawOutput);
    } else if (Array.isArray(rawOutput)) {
      rawOutput.forEach((tensor, idx) => {
        outputEntries.push([metadata.outputs[idx]?.name || `output_${idx}`, tensor]);
        tensorsToDispose.push(tensor);
      });
    } else {
      for (const [name, tensor] of Object.entries(rawOutput)) {
        outputEntries.push([name, tensor]);
        tensorsToDispose.push(tensor);
      }
    }

    const outputs: TfliteOutputTensorData[] = [];
    for (const [name, tensor] of outputEntries) {
      const typedArray = await tensor.data();
      outputs.push({
        name,
        shape: [...tensor.shape],
        values: Array.from(typedArray),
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
    tf.dispose(tensorsToDispose);
  }
}
