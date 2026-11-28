import type { BBox } from './combiner';

export interface DbNetOptions {
  thresh?: number;
  boxThresh?: number;
  unclipRatio?: number;
  minSide?: number;
  maxBoxes?: number;
}

export interface DetectedBox {
  bbox: BBox;
  score: number;
}

/**
 * Pure-TypeScript DBNet post-processor (zero OpenCV.js dependency).
 * Extracts expanded text bounding boxes from a [mapH, mapW] probability map
 * and rescales them back to [origWidth, origHeight].
 */
export function extractDbNetBoxes(
  probMap: Float32Array,
  mapWidth: number,
  mapHeight: number,
  origWidth: number,
  origHeight: number,
  options: DbNetOptions = {},
): DetectedBox[] {
  const thresh = options.thresh ?? 0.3;
  const boxThresh = options.boxThresh ?? 0.52;
  const unclipRatio = options.unclipRatio ?? 1.65;
  const minSide = options.minSide ?? 3;
  const maxBoxes = options.maxBoxes ?? 48;

  const total = mapWidth * mapHeight;
  if (total === 0 || probMap.length < total) return [];

  const visited = new Uint8Array(total);
  const queue = new Int32Array(total);
  const boxes: DetectedBox[] = [];

  const scaleX = origWidth / mapWidth;
  const scaleY = origHeight / mapHeight;

  for (let idx = 0; idx < total; idx++) {
    if (visited[idx] || probMap[idx] <= thresh) continue;

    let head = 0;
    let tail = 0;
    queue[tail++] = idx;
    visited[idx] = 1;

    let minX = idx % mapWidth;
    let maxX = minX;
    let minY = (idx - minX) / mapWidth;
    let maxY = minY;
    let count = 0;
    let probSum = 0;

    while (head < tail) {
      const cur = queue[head++];
      const x = cur % mapWidth;
      const y = (cur - x) / mapWidth;
      count++;
      probSum += probMap[cur];

      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;

      // 4-connected neighbors
      if (x > 0) {
        const left = cur - 1;
        if (!visited[left] && probMap[left] > thresh) {
          visited[left] = 1;
          queue[tail++] = left;
        }
      }
      if (x + 1 < mapWidth) {
        const right = cur + 1;
        if (!visited[right] && probMap[right] > thresh) {
          visited[right] = 1;
          queue[tail++] = right;
        }
      }
      if (y > 0) {
        const up = cur - mapWidth;
        if (!visited[up] && probMap[up] > thresh) {
          visited[up] = 1;
          queue[tail++] = up;
        }
      }
      if (y + 1 < mapHeight) {
        const down = cur + mapWidth;
        if (!visited[down] && probMap[down] > thresh) {
          visited[down] = 1;
          queue[tail++] = down;
        }
      }
    }

    const w = maxX - minX + 1;
    const h = maxY - minY + 1;
    if (Math.min(w, h) < minSide || count < 6) continue;

    // Mean probability inside component + bounding box density check
    const meanScore = probSum / count;
    if (meanScore < boxThresh) continue;

    // DBNet unclip expansion: distance = (area * unclipRatio) / perimeter
    const boxArea = w * h;
    const perimeter = 2 * (w + h);
    const expand = perimeter > 0 ? (boxArea * unclipRatio) / perimeter : 0;
    // Slightly favor horizontal padding for long tracking-number rows
    const expandX = expand * 1.15;
    const expandY = expand * 0.95;

    const x0 = Math.max(0, Math.floor((minX - expandX) * scaleX));
    const y0 = Math.max(0, Math.floor((minY - expandY) * scaleY));
    const x1 = Math.min(origWidth, Math.ceil((maxX + 1 + expandX) * scaleX));
    const y1 = Math.min(origHeight, Math.ceil((maxY + 1 + expandY) * scaleY));

    const outW = x1 - x0;
    const outH = y1 - y0;
    if (outW < 8 || outH < 8) continue;
    // Skip pathological boxes covering almost the entire image
    if (outW > origWidth * 0.96 && outH > origHeight * 0.8) continue;

    boxes.push({
      bbox: [x0, y0, x1, y1],
      score: meanScore,
    });
  }

  // Sort by reading order (top-to-bottom bands, then left-to-right)
  boxes.sort((a, b) => {
    const bandA = Math.floor(a.bbox[1] / 16);
    const bandB = Math.floor(b.bbox[1] / 16);
    if (bandA !== bandB) return bandA - bandB;
    return a.bbox[0] - b.bbox[0];
  });

  if (boxes.length > maxBoxes) {
    // Prioritize higher-confidence elongated boxes likely to hold tracking numbers
    return boxes
      .slice()
      .sort((a, b) => {
        const ratioA =
          Math.max(a.bbox[2] - a.bbox[0], a.bbox[3] - a.bbox[1]) /
          Math.max(1, Math.min(a.bbox[2] - a.bbox[0], a.bbox[3] - a.bbox[1]));
        const ratioB =
          Math.max(b.bbox[2] - b.bbox[0], b.bbox[3] - b.bbox[1]) /
          Math.max(1, Math.min(b.bbox[2] - b.bbox[0], b.bbox[3] - b.bbox[1]));
        const weightA = a.score + (ratioA >= 2.2 ? 0.35 : 0);
        const weightB = b.score + (ratioB >= 2.2 ? 0.35 : 0);
        return weightB - weightA;
      })
      .slice(0, maxBoxes);
  }

  return boxes;
}
