import jsQR from 'jsqr';
import { OPTIONS, type Exam, type ScannedAnswer } from '../types';

export interface OmrBubbleReadResult {
  detected: boolean;
  qrCode: string | null;
  answers: ScannedAnswer[];
  objectiveReadCount: number;
  openCount: number;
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

function createBlankAnswers(targetExam: Exam): ScannedAnswer[] {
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

function loadImage(dataUrl: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('Não foi possível abrir a imagem do cartão.'));
    img.src = dataUrl;
  });
}

function estimatePaperBackground(
  data: Uint8ClampedArray,
  width: number,
  height: number,
  uvToPx: (u: number, v: number) => { x: number; y: number }
): { r: number; g: number; b: number; luma: number } {
  const samples: Array<{ r: number; g: number; b: number; luma: number }> = [];
  const sampleCoords = [
    [-0.56, -0.56],
    [0.56, -0.56],
    [-0.56, 0.56],
    [0.56, 0.56],
    [0, -0.58],
    [-0.75, 0],
    [0.75, 0],
  ];

  for (const [u, v] of sampleCoords) {
    const p = uvToPx(u, v);
    const x = Math.round(p.x);
    const y = Math.round(p.y);
    if (x < 0 || x >= width || y < 0 || y >= height) continue;
    const i = (y * width + x) * 4;
    const r = data[i];
    const g = data[i + 1];
    const b = data[i + 2];
    const luma = 0.299 * r + 0.587 * g + 0.114 * b;
    samples.push({ r, g, b, luma });
  }

  if (samples.length === 0) {
    return { r: 255, g: 255, b: 255, luma: 255 };
  }

  samples.sort((a, b) => a.luma - b.luma);
  return samples[Math.min(samples.length - 1, Math.floor(samples.length * 0.75))];
}

function measureCircleInk(
  data: Uint8ClampedArray,
  width: number,
  height: number,
  px: number,
  py: number,
  radius: number,
  bg: { r: number; g: number; b: number; luma: number }
): number {
  const rCeil = Math.ceil(radius);
  const r2 = radius * radius;
  const distThreshold = Math.max(55, bg.luma * 0.28);

  let ink = 0;
  let total = 0;

  for (let dy = -rCeil; dy <= rCeil; dy++) {
    for (let dx = -rCeil; dx <= rCeil; dx++) {
      if (dx * dx + dy * dy > r2) continue;
      const x = Math.round(px + dx);
      const y = Math.round(py + dy);
      if (x < 0 || x >= width || y < 0 || y >= height) continue;
      const i = (y * width + x) * 4;
      const dr = bg.r - data[i];
      const dg = bg.g - data[i + 1];
      const db = bg.b - data[i + 2];
      const colorDist = Math.sqrt(dr * dr + dg * dg + db * db);
      if (colorDist > distThreshold) {
        ink += 1;
      }
      total += 1;
    }
  }

  return total > 0 ? ink / total : 0;
}

interface ColumnConfig {
  uStart: number;
  vMid: number;
  stepU: number;
  stepV: number;
}

function scoreGridAlignment(
  data: Uint8ClampedArray,
  width: number,
  height: number,
  uvToPx: (u: number, v: number) => { x: number; y: number },
  qrW: number,
  bg: { r: number; g: number; b: number; luma: number },
  rowCount: number,
  cfg: ColumnConfig
): number {
  if (rowCount <= 0) return 0;
  const vStart = cfg.vMid - ((rowCount - 1) * cfg.stepV) / 2;
  const radius = 0.095 * qrW;
  let score = 0;

  for (let r = 0; r < rowCount; r++) {
    const v = vStart + r * cfg.stepV;
    let rowMax = 0;
    let rowSum = 0;
    for (let c = 0; c < 5; c++) {
      const p = uvToPx(cfg.uStart + c * cfg.stepU, v);
      const fill = measureCircleInk(data, width, height, p.x, p.y, radius, bg);
      rowSum += fill;
      if (fill > rowMax) rowMax = fill;
    }
    // Bubbles have printed borders/letters even when unmarked plus high max when marked
    score += rowMax * 1.5 + rowSum * 0.25;
  }

  return score;
}

function findBestColumnConfig(
  data: Uint8ClampedArray,
  width: number,
  height: number,
  uvToPx: (u: number, v: number) => { x: number; y: number },
  qrW: number,
  bg: { r: number; g: number; b: number; luma: number },
  rowCount: number,
  baseUStart: number
): ColumnConfig {
  let bestCfg: ColumnConfig = {
    uStart: baseUStart,
    vMid: 0.1,
    stepU: 0.275,
    stepV: 0.295,
  };
  let bestScore = -1;

  for (const uDelta of [-0.08, -0.04, 0, 0.04, 0.08]) {
    for (const vMid of [0.07, 0.1, 0.13]) {
      for (const stepV of [0.285, 0.295, 0.31]) {
        const candidate: ColumnConfig = {
          uStart: baseUStart + uDelta,
          vMid,
          stepU: 0.275,
          stepV,
        };
        const s = scoreGridAlignment(data, width, height, uvToPx, qrW, bg, rowCount, candidate);
        if (s > bestScore) {
          bestScore = s;
          bestCfg = candidate;
        }
      }
    }
  }

  return bestCfg;
}

function readColumnRows(
  data: Uint8ClampedArray,
  width: number,
  height: number,
  uvToPx: (u: number, v: number) => { x: number; y: number },
  qrW: number,
  bg: { r: number; g: number; b: number; luma: number },
  rowCount: number,
  cfg: ColumnConfig
): Array<{ selected: string; feedback: string }> {
  const results: Array<{ selected: string; feedback: string }> = [];
  if (rowCount <= 0) return results;

  const vStart = cfg.vMid - ((rowCount - 1) * cfg.stepV) / 2;
  const radius = 0.088 * qrW;

  for (let r = 0; r < rowCount; r++) {
    const v = vStart + r * cfg.stepV;
    const fills = OPTIONS.map((opt, c) => {
      const p = uvToPx(cfg.uStart + c * cfg.stepU, v);
      return {
        opt,
        fill: measureCircleInk(data, width, height, p.x, p.y, radius, bg),
      };
    });

    const sorted = [...fills].sort((a, b) => b.fill - a.fill);
    const best = sorted[0];
    const second = sorted[1];
    const median = sorted[2];

    if (best.fill >= 0.34 && best.fill - median.fill >= 0.14) {
      const suspiciousDouble = second.fill >= 0.48 && best.fill - second.fill < 0.12;
      results.push({
        selected: best.opt,
        feedback: suspiciousDouble ? 'Possível dupla marcação — confira' : '',
      });
    } else {
      results.push({
        selected: '',
        feedback: '',
      });
    }
  }

  return results;
}

export function readAnswerSheetOmrFromImageData(
  imageData: ImageData,
  targetExam: Exam
): OmrBubbleReadResult {
  const { data, width, height } = imageData;
  const qr = jsQR(data, width, height, { inversionAttempts: 'attemptBoth' });

  const openCount = targetExam.questions.filter((q) => q.type === 'open').length;
  if (!qr?.location) {
    return {
      detected: false,
      qrCode: null,
      answers: createBlankAnswers(targetExam),
      objectiveReadCount: 0,
      openCount,
    };
  }

  const qrCode = extractExamCodeFromQr(qr.data || '');
  const { topLeftCorner: tl, topRightCorner: tr, bottomLeftCorner: bl, bottomRightCorner: br } =
    qr.location;

  const cx = (tl.x + tr.x + bl.x + br.x) / 4;
  const cy = (tl.y + tr.y + bl.y + br.y) / 4;
  const uVec = {
    x: (tr.x - tl.x + (br.x - bl.x)) / 2,
    y: (tr.y - tl.y + (br.y - bl.y)) / 2,
  };
  const vVec = {
    x: (bl.x - tl.x + (br.x - tr.x)) / 2,
    y: (bl.y - tl.y + (br.y - tr.y)) / 2,
  };
  const qrW = Math.hypot(uVec.x, uVec.y);

  if (qrW < 20) {
    return {
      detected: false,
      qrCode,
      answers: createBlankAnswers(targetExam),
      objectiveReadCount: 0,
      openCount,
    };
  }

  const uvToPx = (u: number, v: number) => ({
    x: cx + u * uVec.x + v * vVec.x,
    y: cy + u * uVec.y + v * vVec.y,
  });

  const bg = estimatePaperBackground(data, width, height, uvToPx);
  const objQuestions = targetExam.questions.filter((q) => q.type !== 'open');
  const half = Math.ceil(objQuestions.length / 2);
  const leftCount = half;
  const rightCount = objQuestions.length - half;

  const leftCfg = findBestColumnConfig(data, width, height, uvToPx, qrW, bg, leftCount, -1.97);
  const rightCfg = findBestColumnConfig(data, width, height, uvToPx, qrW, bg, rightCount, 1.79);

  const leftReads = readColumnRows(data, width, height, uvToPx, qrW, bg, leftCount, leftCfg);
  const rightReads = readColumnRows(data, width, height, uvToPx, qrW, bg, rightCount, rightCfg);
  const combinedObjReads = [...leftReads, ...rightReads];

  let objIdx = 0;
  let objectiveReadCount = 0;
  const answers: ScannedAnswer[] = targetExam.questions.map((q) => {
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

    const read = combinedObjReads[objIdx] || { selected: '', feedback: '' };
    objIdx += 1;
    if (read.selected) objectiveReadCount += 1;

    return {
      num: q.num,
      type: 'objective',
      selected: read.selected,
      writtenText: '',
      openScore: 0,
      feedback: read.feedback,
      expectedAnswer: '',
    };
  });

  return {
    detected: true,
    qrCode,
    answers,
    objectiveReadCount,
    openCount,
  };
}

export async function readAnswerSheetOmrFromDataUrl(
  dataUrl: string,
  targetExam: Exam
): Promise<OmrBubbleReadResult> {
  const img = await loadImage(dataUrl);
  const canvas = document.createElement('canvas');
  const MAX_DIM = 1200;
  const scale = Math.min(1, MAX_DIM / Math.max(img.width, img.height));
  canvas.width = Math.max(1, Math.round(img.width * scale));
  canvas.height = Math.max(1, Math.round(img.height * scale));

  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) {
    throw new Error('Falha ao preparar leitura óptica no navegador.');
  }
  ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
  const imageData = ctx.getImageData(0, 0, canvas.width, canvas.height);
  return readAnswerSheetOmrFromImageData(imageData, targetExam);
}
