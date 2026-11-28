import { describe, expect, it } from 'vitest';
import { decodeCtcGreedy, parseOcrDictionary } from '../core/ctcDecode';
import { extractDbNetBoxes } from '../core/dbnetPostprocess';

describe('DBNet postprocess & CTC decoding', () => {
  it('extracts expanded bounding boxes from synthetic DBNet probability map', () => {
    const mapW = 64;
    const mapH = 32;
    const prob = new Float32Array(mapW * mapH);
    // Draw a high-confidence text band at x=[10..40], y=[12..17]
    for (let y = 12; y <= 17; y++) {
      for (let x = 10; x <= 40; x++) {
        prob[y * mapW + x] = 0.9;
      }
    }

    const boxes = extractDbNetBoxes(prob, mapW, mapH, 640, 320);
    expect(boxes.length).toBe(1);
    const [x0, y0, x1, y1] = boxes[0].bbox;
    expect(x0).toBeLessThan(100);
    expect(x1).toBeGreaterThan(400);
    expect(y0).toBeLessThan(120);
    expect(y1).toBeGreaterThan(180);
    expect(boxes[0].score).toBeGreaterThan(0.85);
  });

  it('decodes greedy CTC sequence skipping blanks and consecutive repeats', () => {
    const charset = parseOcrDictionary('0\n1\n2\n3\nS\nF\n');
    // charset: [0:'', 1:'0', 2:'1', 3:'2', 4:'3', 5:'S', 6:'F', 7:' ']
    const numClasses = charset.length;
    const seq = [5, 5, 0, 6, 2, 0, 2, 3, 4]; // -> "SF1123"
    const logits = new Float32Array(seq.length * numClasses).fill(0.01);
    seq.forEach((cls, t) => {
      logits[t * numClasses + cls] = 0.93;
    });

    const decoded = decodeCtcGreedy(logits, seq.length, numClasses, charset);
    expect(decoded.text).toBe('SF1123');
    expect(decoded.confidence).toBeGreaterThan(0.9);
  });
});
