export type BoundingBox = [number, number, number, number];

export interface TextItem {
  text: string;
  bbox: BoundingBox | null;
  pageNumber?: number;
}

export interface TextRecord {
  text: string;
  bbox: BoundingBox | null;
  index: number;
}

export interface FieldCandidate {
  field: string;
  value: string;
  source: string;
  score: number;
  recordIndex: number | null;
}

export class CandidateCollector {
  private readonly candidates = new Map<string, FieldCandidate[]>();

  add(
    field: string,
    value: string,
    source: string,
    score = 0,
    recordIndex: number | null = null,
  ): void {
    if (!field || !value) return;
    let list = this.candidates.get(field);
    if (!list) {
      list = [];
      this.candidates.set(field, list);
    }
    list.push({ field, value, source, score, recordIndex });
  }

  all(): FieldCandidate[] {
    const out: FieldCandidate[] = [];
    for (const list of this.candidates.values()) {
      out.push(...list);
    }
    return out;
  }
}

export const SOURCE_PRIORITY: Record<string, number> = {
  template_anchor: 5,
  same_line: 10,
  spatial: 20,
  split_line: 30,
  template_fallback: 40,
  heuristic: 50,
};

export function resolveCandidates(
  candidates: Iterable<FieldCandidate>,
  fieldOrder: string[],
): Record<string, string> {
  const grouped = new Map<string, FieldCandidate[]>();
  for (const c of candidates) {
    if (!c.value) continue;
    let list = grouped.get(c.field);
    if (!list) {
      list = [];
      grouped.set(c.field, list);
    }
    list.push(c);
  }

  const compare = (a: FieldCandidate, b: FieldCandidate): number => {
    const pa = SOURCE_PRIORITY[a.source] ?? 100;
    const pb = SOURCE_PRIORITY[b.source] ?? 100;
    if (pa !== pb) return pa - pb;
    if (a.score !== b.score) return a.score - b.score;
    return (a.recordIndex ?? 0) - (b.recordIndex ?? 0);
  };

  const pickBest = (list: FieldCandidate[]): string => {
    let best = list[0];
    for (let i = 1; i < list.length; i++) {
      if (compare(list[i], best) < 0) best = list[i];
    }
    return best.value;
  };

  const result: Record<string, string> = {};
  for (const field of fieldOrder) {
    const values = grouped.get(field);
    if (values && values.length > 0) {
      result[field] = pickBest(values);
    }
  }
  for (const [field, values] of grouped.entries()) {
    if (!(field in result) && values.length > 0) {
      result[field] = pickBest(values);
    }
  }
  return result;
}
