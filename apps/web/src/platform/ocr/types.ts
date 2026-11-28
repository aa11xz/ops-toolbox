export type OcrBBox = [number, number, number, number]; // [x0, y0, x1, y1]

export interface OcrTextRow {
  text: string;
  bbox: OcrBBox;
  confidence: number | null;
}

export interface RgbaImage {
  data: Uint8ClampedArray;
  width: number;
  height: number;
}

export interface ModelLoadProgress {
  status: 'downloading' | 'ready' | 'error';
  percent: number;
  message: string;
}

export type OcrRecProfile = 'en_waybill' | 'ch_general';
