import jsQR from 'jsqr';
import { OPTIONS, type Exam, type ScannedAnswer } from '../types';

export interface OmrBubbleReadResult {
  detected: boolean;
  qrCode: string | null;
  answers: ScannedAnswer[];
  objectiveReadCount: number;
  openCount: number;
}

export interface CharacterBoxPatch {
  index: number;
  patch: Float32Array;
}

export interface SheetCharacterExtraction {
  detected: boolean;
  qrCode: string | null;
  nameBoxes: Array<CharacterBoxPatch | null>;
  openQuestionBoxes: Array<{
    questionNum: number;
    expectedAnswer: string;
    boxes: Array<CharacterBoxPatch | null>;
  }>;
}

interface QrTransform {
  cx: number;
  cy: number;
  uVec: { x: number; y: number };
  vVec: { x: number; y: number };
  qrW: number;
  uvToPx: (u: number, v: number) => { x: number; y: number };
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

function computeQrTransform(imageData: ImageData): { qrCode: string | null; transform: QrTransform | null } {
  const { data, width, height } = imageData;
  const qr = jsQR(data, width, height, { inversionAttempts: 'attemptBoth' });
  if (!qr?.location) {
    return { qrCode: null, transform: null };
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
    return { qrCode, transform: null };
  }

  return {
    qrCode,
    transform: {
      cx,
      cy,
      uVec,
      vVec,
      qrW,
      uvToPx: (u: number, v: number) => ({
        x: cx + u * uVec.x + v * vVec.x,
        y: cy + u * uVec.y + v * vVec.y,
      }),
    },
  };
}

function estimatePaperBackground(
  data: Uint8ClampedArray,
  width: number,
  height: number,
  uvToPx: (u: number, v: number) => { x: number; y: number }
): { r: number; g: number; b: number; luma: number; minC: number } {
  const samples: Array<{ r: number; g: number; b: number; luma: number; minC: number }> = [];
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
    samples.push({ r, g, b, luma, minC: Math.min(r, g, b) });
  }

  if (samples.length === 0) {
    return { r: 255, g: 255, b: 255, luma: 255, minC: 255 };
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
  const { qrCode, transform } = computeQrTransform(imageData);

  const openCount = targetExam.questions.filter((q) => q.type === 'open').length;
  if (!transform) {
    return {
      detected: false,
      qrCode,
      answers: createBlankAnswers(targetExam),
      objectiveReadCount: 0,
      openCount,
    };
  }

  const { uvToPx, qrW } = transform;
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

function detectHorizontalGridLines(
  data: Uint8ClampedArray,
  width: number,
  height: number,
  uvToPx: (u: number, v: number) => { x: number; y: number },
  darkLumaThreshold: number,
  vMin: number,
  vMax: number
): number[] {
  const hits: number[] = [];
  const samples = 56;
  const step = 0.006;

  for (let v = vMin; v <= vMax; v += step) {
    let dark = 0;
    for (let s = 0; s < samples; s++) {
      const u = -2.8 + (s / (samples - 1)) * 5.6;
      const p = uvToPx(u, v);
      const x = Math.round(p.x);
      const y = Math.round(p.y);
      if (x < 0 || x >= width || y < 0 || y >= height) continue;
      const i = (y * width + x) * 4;
      const luma = 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
      if (luma < darkLumaThreshold) dark++;
    }
    if (dark / samples > 0.68) {
      hits.push(v);
    }
  }

  const clusters: number[] = [];
  let sum = 0;
  let cnt = 0;
  let prev = -999;
  for (const v of hits) {
    if (v - prev > 0.035) {
      if (cnt > 0) clusters.push(sum / cnt);
      sum = v;
      cnt = 1;
    } else {
      sum += v;
      cnt++;
    }
    prev = v;
  }
  if (cnt > 0) clusters.push(sum / cnt);
  return clusters;
}

function detectVerticalGridLines(
  data: Uint8ClampedArray,
  width: number,
  height: number,
  uvToPx: (u: number, v: number) => { x: number; y: number },
  darkLumaThreshold: number,
  v0: number,
  v1: number
): number[] {
  const hits: number[] = [];
  const samples = 14;
  const step = 0.006;

  for (let u = -3.35; u <= 3.35; u += step) {
    let dark = 0;
    for (let s = 0; s < samples; s++) {
      const v = v0 + (s / (samples - 1)) * (v1 - v0);
      const p = uvToPx(u, v);
      const x = Math.round(p.x);
      const y = Math.round(p.y);
      if (x < 0 || x >= width || y < 0 || y >= height) continue;
      const i = (y * width + x) * 4;
      const r = data[i];
      const g = data[i + 1];
      const b = data[i + 2];
      const luma = 0.299 * r + 0.587 * g + 0.114 * b;
      const chroma = Math.max(r, g, b) - Math.min(r, g, b);
      // Printed grid dividers are dark and neutral (not colored pen strokes)
      if (luma < darkLumaThreshold && chroma < 45) dark++;
    }
    if (dark / samples > 0.72) {
      hits.push(u);
    }
  }

  const clusters: number[] = [];
  let sum = 0;
  let cnt = 0;
  let prev = -999;
  for (const u of hits) {
    if (u - prev > 0.045) {
      if (cnt > 0) clusters.push(sum / cnt);
      sum = u;
      cnt = 1;
    } else {
      sum += u;
      cnt++;
    }
    prev = u;
  }
  if (cnt > 0) clusters.push(sum / cnt);
  return clusters;
}

function buildStandard16Cols(uStart: number, uEnd: number): number[] {
  const cols: number[] = [];
  const step = (uEnd - uStart) / 16;
  for (let i = 0; i <= 16; i++) {
    cols.push(uStart + i * step);
  }
  return cols;
}

function resolve16ColEdges(detected: number[], fallbackStart: number, fallbackEnd: number): number[] {
  if (detected.length >= 2) {
    const first = detected[0];
    const last = detected[detected.length - 1];
    const span = last - first;
    if (span >= 5.4 && span <= 6.6 && first <= -2.5 && last >= 2.5) {
      const cols: number[] = [];
      const step = span / 16;
      for (let i = 0; i <= 16; i++) {
        const expected = first + i * step;
        // Snap to an exact detected border if one lies within ±0.025
        let snapped = expected;
        let bestDist = 0.025;
        for (const d of detected) {
          const dist = Math.abs(d - expected);
          if (dist < bestDist) {
            bestDist = dist;
            snapped = d;
          }
        }
        cols.push(snapped);
      }
      return cols;
    }
  }
  return buildStandard16Cols(fallbackStart, fallbackEnd);
}

function extractNormalized28x28Box(
  data: Uint8ClampedArray,
  width: number,
  height: number,
  uvToPx: (u: number, v: number) => { x: number; y: number },
  bgMinC: number,
  u0: number,
  u1: number,
  v0: number,
  v1: number
): Float32Array | null {
  const S = 36;
  const pU = (u1 - u0) * 0.095;
  const pV = (v1 - v0) * 0.085;
  const raw = new Float32Array(S * S);
  const bgCutoff = Math.max(80, bgMinC - 12);

  let coreMass = 0;
  let maxInk = 0;

  for (let y = 0; y < S; y++) {
    for (let x = 0; x < S; x++) {
      const u = u0 + pU + (x / (S - 1)) * (u1 - pU - (u0 + pU));
      const v = v0 + pV + (y / (S - 1)) * (v1 - pV - (v0 + pV));
      const p = uvToPx(u, v);
      const px = Math.max(0, Math.min(width - 1.001, p.x));
      const py = Math.max(0, Math.min(height - 1.001, p.y));
      const x0 = Math.floor(px);
      const y0 = Math.floor(py);
      const fx = px - x0;
      const fy = py - y0;

      const sample = (xx: number, yy: number) => {
        const i = (yy * width + xx) * 4;
        const minC = Math.min(data[i], data[i + 1], data[i + 2]);
        return Math.max(0, (bgCutoff - minC) / bgCutoff);
      };

      const ink =
        (1 - fx) * (1 - fy) * sample(x0, y0) +
        fx * (1 - fy) * sample(x0 + 1, y0) +
        (1 - fx) * fy * sample(x0, y0 + 1) +
        fx * fy * sample(x0 + 1, y0 + 1);

      const vNorm = ink > 0.14 ? Math.min(1, ink * 1.45) : 0;
      raw[y * S + x] = vNorm;

      // Measure ink only inside the inner core so border smudges never create phantom letters
      if (x >= 4 && x <= S - 5 && y >= 4 && y <= S - 5 && vNorm > 0.22) {
        coreMass += vNorm;
        if (vNorm > maxInk) maxInk = vNorm;
      }
    }
  }

  if (coreMass < 14 || maxInk < 0.28) {
    return null;
  }

  let minX = S;
  let maxX = -1;
  let minY = S;
  let maxY = -1;
  for (let y = 0; y < S; y++) {
    for (let x = 0; x < S; x++) {
      if (raw[y * S + x] > 0.16) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }

  if (maxX < minX || maxY < minY) return null;
  const bw = maxX - minX + 1;
  const bh = maxY - minY + 1;
  if (bw < 3 && bh < 3) return null;

  const scaleX = 22 / Math.max(bw, bh);
  let scaleY = scaleX;
  if (bw > bh * 1.4) {
    scaleY = Math.min(22 / bh, scaleX * 1.15);
  }
  const offX = (28 - bw * scaleX) / 2;
  const offY = (28 - bh * scaleY) / 2;

  const out = new Float32Array(28 * 28);
  for (let y = 0; y < 28; y++) {
    for (let x = 0; x < 28; x++) {
      const sx = (x - offX) / scaleX + minX;
      const sy = (y - offY) / scaleY + minY;
      if (sx >= 0 && sx <= S - 1 && sy >= 0 && sy <= S - 1) {
        const x0 = Math.floor(sx);
        const y0 = Math.floor(sy);
        const x1 = Math.min(S - 1, x0 + 1);
        const y1 = Math.min(S - 1, y0 + 1);
        const fx = sx - x0;
        const fy = sy - y0;
        out[y * 28 + x] =
          (1 - fx) * (1 - fy) * raw[y0 * S + x0] +
          fx * (1 - fy) * raw[y0 * S + x1] +
          (1 - fx) * fy * raw[y1 * S + x0] +
          fx * fy * raw[y1 * S + x1];
      }
    }
  }

  // Light smoothing matching handwritten 28x28 CNN training stroke profile
  const blurred = new Float32Array(28 * 28);
  for (let y = 1; y < 27; y++) {
    for (let x = 1; x < 27; x++) {
      const val =
        out[y * 28 + x] * 0.52 +
        (out[(y - 1) * 28 + x] +
          out[(y + 1) * 28 + x] +
          out[y * 28 + (x - 1)] +
          out[y * 28 + (x + 1)]) *
          0.12;
      blurred[y * 28 + x] = Math.min(1, val * 1.2);
    }
  }

  return blurred;
}

export function extractSheetCharacterBoxesFromImageData(
  imageData: ImageData,
  targetExam: Exam
): SheetCharacterExtraction {
  const { data, width, height } = imageData;
  const { qrCode, transform } = computeQrTransform(imageData);
  const openQuestions = targetExam.questions.filter((q) => q.type === 'open');

  if (!transform) {
    return {
      detected: false,
      qrCode,
      nameBoxes: [],
      openQuestionBoxes: openQuestions.map((q) => ({
        questionNum: q.num,
        expectedAnswer: q.expectedAnswer || '',
        boxes: [],
      })),
    };
  }

  const { uvToPx } = transform;
  const bg = estimatePaperBackground(data, width, height, uvToPx);
  const darkLumaThreshold = Math.min(165, bg.luma * 0.62);

  // 1. Locate Name horizontal borders (v in [-2.05, -1.50])
  const nameHLines = detectHorizontalGridLines(data, width, height, uvToPx, darkLumaThreshold, -2.05, -1.50);
  let nameV0 = -1.873;
  let nameV1 = -1.663;
  for (let i = 0; i < nameHLines.length - 1; i++) {
    const d = nameHLines[i + 1] - nameHLines[i];
    if (d >= 0.15 && d <= 0.30) {
      nameV0 = nameHLines[i];
      nameV1 = nameHLines[i + 1];
    }
  }

  const detectedNameVCols = detectVerticalGridLines(
    data,
    width,
    height,
    uvToPx,
    darkLumaThreshold,
    nameV0 + 0.03,
    nameV1 - 0.03
  );
  const nameCols = resolve16ColEdges(detectedNameVCols, -3.027, 3.0);

  const nameBoxes: Array<CharacterBoxPatch | null> = [];
  for (let c = 0; c < 16; c++) {
    const patch = extractNormalized28x28Box(
      data,
      width,
      height,
      uvToPx,
      bg.minC,
      nameCols[c],
      nameCols[c + 1],
      nameV0,
      nameV1
    );
    nameBoxes.push(patch ? { index: c, patch } : null);
  }

  // 2. Locate Open Question 2-row x 16-col grids below QR/objective block
  const openQuestionBoxes: SheetCharacterExtraction['openQuestionBoxes'] = [];
  if (openQuestions.length > 0) {
    const openHLines = detectHorizontalGridLines(data, width, height, uvToPx, darkLumaThreshold, 1.2, 6.8);
    const triplets: Array<[number, number, number]> = [];
    for (let i = 0; i <= openHLines.length - 3; i++) {
      const d1 = openHLines[i + 1] - openHLines[i];
      const d2 = openHLines[i + 2] - openHLines[i + 1];
      if (d1 >= 0.14 && d1 <= 0.30 && d2 >= 0.14 && d2 <= 0.30) {
        triplets.push([openHLines[i], openHLines[i + 1], openHLines[i + 2]]);
        i += 2;
      }
    }

    const detectedOpenVCols =
      triplets.length > 0
        ? detectVerticalGridLines(
            data,
            width,
            height,
            uvToPx,
            darkLumaThreshold,
            triplets[0][0] + 0.04,
            triplets[0][2] - 0.04
          )
        : [];
    const openCols = resolve16ColEdges(detectedOpenVCols, -3.042, 2.985);

    const rowHeight = triplets[0] ? triplets[0][1] - triplets[0][0] : 0.21;
    const rowStride =
      triplets.length >= 2
        ? triplets[1][0] - triplets[0][0]
        : 0.76;

    for (let qIdx = 0; qIdx < openQuestions.length; qIdx++) {
      const q = openQuestions[qIdx];
      let vTop: number;
      let vMid: number;
      let vBot: number;

      if (triplets[qIdx]) {
        [vTop, vMid, vBot] = triplets[qIdx];
      } else {
        const baseTop = triplets[0] ? triplets[0][0] : 2.13;
        vTop = baseTop + qIdx * rowStride;
        vMid = vTop + rowHeight;
        vBot = vMid + rowHeight;
      }

      const boxes: Array<CharacterBoxPatch | null> = [];
      let boxIndex = 0;
      for (const [r0, r1] of [
        [vTop, vMid],
        [vMid, vBot],
      ]) {
        for (let c = 0; c < 16; c++) {
          const patch = extractNormalized28x28Box(
            data,
            width,
            height,
            uvToPx,
            bg.minC,
            openCols[c],
            openCols[c + 1],
            r0,
            r1
          );
          boxes.push(patch ? { index: boxIndex, patch } : null);
          boxIndex += 1;
        }
      }

      openQuestionBoxes.push({
        questionNum: q.num,
        expectedAnswer: q.expectedAnswer || '',
        boxes,
      });
    }
  }

  return {
    detected: true,
    qrCode,
    nameBoxes,
    openQuestionBoxes,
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

export async function extractSheetCharacterBoxesFromDataUrl(
  dataUrl: string,
  targetExam: Exam
): Promise<SheetCharacterExtraction> {
  const img = await loadImage(dataUrl);
  const canvas = document.createElement('canvas');
  const MAX_DIM = 1200;
  const scale = Math.min(1, MAX_DIM / Math.max(img.width, img.height));
  canvas.width = Math.max(1, Math.round(img.width * scale));
  canvas.height = Math.max(1, Math.round(img.height * scale));

  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) {
    throw new Error('Falha ao extrair caixas de texto no navegador.');
  }
  ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
  const imageData = ctx.getImageData(0, 0, canvas.width, canvas.height);
  return extractSheetCharacterBoxesFromImageData(imageData, targetExam);
}
