export interface CtcDecodeResult {
  text: string;
  confidence: number;
}

/**
 * Parse a PaddleOCR character dictionary (one character per line).
 * Index 0 is reserved for CTC blank token; 1..N map to dictionary lines.
 */
export function parseOcrDictionary(dictText: string): string[] {
  const lines = dictText.replace(/\r\n/g, '\n').split('\n');
  // Preserve meaningful spaces if any line is literally a single space, only trim trailing empty line
  while (lines.length > 0 && lines[lines.length - 1] === '') {
    lines.pop();
  }
  return ['', ...lines, ' '];
}

/**
 * Greedy CTC decoder for PaddleOCR recognition output [1, seqLen, numClasses].
 * Works whether the ONNX model already applies Softmax or outputs raw logits.
 */
export function decodeCtcGreedy(
  data: Float32Array,
  seqLen: number,
  numClasses: number,
  charset: string[],
): CtcDecodeResult {
  let text = '';
  let prevIdx = 0;
  let scoreSum = 0;
  let scoreCount = 0;

  for (let t = 0; t < seqLen; t++) {
    const offset = t * numClasses;
    let bestIdx = 0;
    let bestVal = -Infinity;
    let sumVal = 0;
    let minVal = Infinity;

    for (let c = 0; c < numClasses; c++) {
      const v = data[offset + c];
      if (v > bestVal) {
        bestVal = v;
        bestIdx = c;
      }
      if (v < minVal) minVal = v;
      sumVal += v;
    }

    if (bestIdx !== 0 && bestIdx !== prevIdx) {
      const ch = bestIdx < charset.length ? charset[bestIdx] : '';
      if (ch) {
        text += ch;
        // Detect if output is already softmaxed (non-negative and sums to ~1)
        let prob = bestVal;
        if (minVal < -1e-3 || sumVal < 0.9 || sumVal > 1.1) {
          let expSum = 0;
          for (let c = 0; c < numClasses; c++) {
            expSum += Math.exp(data[offset + c] - bestVal);
          }
          prob = 1 / expSum;
        }
        scoreSum += prob;
        scoreCount++;
      }
    }
    prevIdx = bestIdx;
  }

  return {
    text: text.trim(),
    confidence: scoreCount > 0 ? scoreSum / scoreCount : 0,
  };
}
