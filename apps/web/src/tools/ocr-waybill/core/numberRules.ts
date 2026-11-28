import type { RulePreset } from '../schema';

const STRICT_DIGITS_RE = /(?<![A-Z0-9])(?:\d[\s\-‐‑–—]?){11,13}\d(?![A-Z0-9])/g;

/**
 * Matches Chinese mainstream courier tracking numbers:
 * - 12–15 pure digits (ZTO 14, STO 15, Yunda 13-15, EMS/Post 13, Best/J&T numeric)
 * - Known alphanumeric prefixes: SF (SF Express), YT (YTO), JT (J&T), JD/JDV/JDVA (JD),
 *   DPK (Deppon), KY (KuaYue), TT (TTK), plus UPU S10 international EMS (e.g. EA123456789CN)
 * Strictly enforces alphanumeric word boundaries so 18-19 digit e-commerce order IDs are NOT sliced.
 */
const MAINSTREAM_PATTERNS: RegExp[] = [
  // Pure digits: 12 to 15 digits, allowing occasional space/hyphen print separators
  /(?<![A-Z0-9])(?:\d[\s\-‐‑–—]?){11,14}\d(?![A-Z0-9])/g,
  // SF / YT / JT / KY / TT + 11~15 digits
  /(?<![A-Z0-9])(?:SF|YT|JT|KY|TT)[\s\-‐‑–—]?(?:\d[\s\-‐‑–—]?){10,14}\d(?![A-Z0-9])/g,
  // JD / JDV / JDVA / JDB / JDC / JDE / JDF / JDG + 10~15 digits
  /(?<![A-Z0-9])JD(?:V[A-Z]?|[A-Z])?[\s\-‐‑–—]?(?:\d[\s\-‐‑–—]?){9,14}\d(?![A-Z0-9])/g,
  // Deppon DPK + 11~14 digits
  /(?<![A-Z0-9])DPK[\s\-‐‑–—]?(?:\d[\s\-‐‑–—]?){10,13}\d(?![A-Z0-9])/g,
  // International EMS / UPU S10: 2 letters + 9 digits + 2 letters (e.g. EA123456789CN)
  /(?<![A-Z0-9])[A-Z]{2}[\s\-‐‑–—]?(?:\d[\s\-‐‑–—]?){8}\d[\s\-‐‑–—]?[A-Z]{2}(?![A-Z0-9])/g,
];

/**
 * Normalize full-width characters, uppercase, and strip separators into pure alphanumeric string.
 */
export function normalizeTrackingText(value: string): string {
  const nfkc = value.normalize('NFKC').toUpperCase();
  let out = '';
  for (let i = 0; i < nfkc.length; i++) {
    const ch = nfkc[i];
    if ((ch >= '0' && ch <= '9') || (ch >= 'A' && ch <= 'Z')) {
      out += ch;
    }
  }
  return out;
}

/**
 * Reject 14-digit YYYYMMDDHHMMSS printing timestamps commonly printed on thermal waybills.
 */
export function looksLikeTimestamp(value: string): boolean {
  if (value.length !== 14) return false;
  if (!/^\d{14}$/.test(value)) return false;
  const year = Number(value.slice(0, 4));
  const month = Number(value.slice(4, 6));
  const day = Number(value.slice(6, 8));
  const hour = Number(value.slice(8, 10));
  const minute = Number(value.slice(10, 12));
  const second = Number(value.slice(12, 14));
  if (year < 1990 || year > 2099) return false;
  if (month < 1 || month > 12) return false;
  if (day < 1 || day > 31) return false;
  if (hour > 23 || minute > 59 || second > 59) return false;
  const dt = new Date(Date.UTC(year, month - 1, day, hour, minute, second));
  return (
    dt.getUTCFullYear() === year &&
    dt.getUTCMonth() === month - 1 &&
    dt.getUTCDate() === day
  );
}

/**
 * Reject 11-digit mainland China mobile phone numbers (or with 86 prefix).
 */
export function looksLikeMainlandMobile(value: string): boolean {
  if (/^1[3-9]\d{9}$/.test(value)) return true;
  if (/^861[3-9]\d{9}$/.test(value)) return true;
  return false;
}

/**
 * Reject obvious non-waybill QR/barcode payloads (URLs, JSON, routing codes, Chinese text).
 */
export function isNonWaybillPayload(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed) return true;
  if (/^https?:\/\//i.test(trimmed) || trimmed.includes('://')) return true;
  if (trimmed.startsWith('{') && trimmed.endsWith('}')) return true;
  if (/[\u4e00-\u9fff]/.test(trimmed)) return true;
  return false;
}

export function isValidTrackingNumber(value: string, preset: RulePreset): boolean {
  const norm = normalizeTrackingText(value);
  if (norm.length < 12 || norm.length > 18) return false;
  if (looksLikeTimestamp(norm) || looksLikeMainlandMobile(norm)) return false;
  // Reject repeated single digit like 0000000000000
  if (/^(\d)\1+$/.test(norm)) return false;

  if (preset === 'strict_digits_12_14') {
    return /^\d{12,14}$/.test(norm);
  }

  // mainstream_cn
  if (/^\d{12,15}$/.test(norm)) return true;
  if (/^(?:SF|YT|JT|KY|TT)\d{11,15}$/.test(norm)) return true;
  if (/^JD(?:V[A-Z]?|[A-Z])?\d{10,15}$/.test(norm)) return true;
  if (/^DPK\d{11,14}$/.test(norm)) return true;
  if (/^[A-Z]{2}\d{9}[A-Z]{2}$/.test(norm)) return true;
  return false;
}

/**
 * Extract all valid tracking numbers from raw barcode or OCR text.
 * Rejects URL/JSON/Chinese payloads when source is a barcode.
 */
export function extractTrackingMatches(
  text: string,
  preset: RulePreset,
  options: { isBarcodePayload?: boolean } = {},
): string[] {
  if (!text) return [];
  if (options.isBarcodePayload && isNonWaybillPayload(text)) {
    return [];
  }

  const normalized = text.normalize('NFKC').toUpperCase();
  // For barcode payloads that are a single contiguous alphanumeric string (e.g. 19-digit order ID),
  // check the entire normalized token directly to avoid partial matches.
  if (options.isBarcodePayload) {
    const compact = normalized.replace(/[\s\-‐‑–—]+/g, '');
    if (/^[A-Z0-9]+$/.test(compact)) {
      return isValidTrackingNumber(compact, preset) ? [compact] : [];
    }
  }

  const patterns = preset === 'strict_digits_12_14' ? [STRICT_DIGITS_RE] : MAINSTREAM_PATTERNS;
  const seen = new Set<string>();
  const matches: string[] = [];

  for (const baseRe of patterns) {
    const re = new RegExp(baseRe.source, baseRe.flags);
    let m: RegExpExecArray | null;
    while ((m = re.exec(normalized)) !== null) {
      const value = normalizeTrackingText(m[0]);
      if (isValidTrackingNumber(value, preset) && !seen.has(value)) {
        seen.add(value);
        matches.push(value);
      }
    }
  }
  return matches;
}

/**
 * Plain-Chinese courier hint badge (purely informational; never rejects a number).
 */
export function identifyCourierHint(trackingNumber: string): string {
  const norm = normalizeTrackingText(trackingNumber);
  if (!norm) return '';
  if (norm.startsWith('SF')) return '顺丰';
  if (norm.startsWith('YT')) return '圆通';
  if (norm.startsWith('JT')) return '极兔';
  if (norm.startsWith('JD')) return '京东';
  if (norm.startsWith('DPK')) return '德邦';
  if (norm.startsWith('KY')) return '跨越';
  if (/^[A-Z]{2}\d{9}[A-Z]{2}$/.test(norm)) return '国际/挂号';
  if (/^\d{14}$/.test(norm) && /^(73|75|77|78)/.test(norm)) return '中通/纯数字';
  if (/^\d{15}$/.test(norm) && /^77/.test(norm)) return '申通/纯数字';
  if (/^\d{13,15}$/.test(norm) && /^(43|46|31)/.test(norm)) return '韵达/纯数字';
  if (/^\d{13}$/.test(norm) && /^(10|11|12|97|98|99)/.test(norm)) return '邮政/EMS';
  return '快递单号';
}
