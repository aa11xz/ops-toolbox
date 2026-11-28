import { describe, expect, it } from 'vitest';
import {
  extractTrackingMatches,
  identifyCourierHint,
  isValidTrackingNumber,
  looksLikeMainlandMobile,
  looksLikeTimestamp,
  normalizeTrackingText,
} from '../core/numberRules';

describe('waybill number rules', () => {
  it('recognizes Chinese mainstream pure-digit and alphanumeric tracking numbers', () => {
    // 14-digit ZTO, 13-digit EMS, 15-digit STO, SF, YT, JT, JD, Deppon, international UPU S10
    expect(isValidTrackingNumber('75800000123456', 'mainstream_cn')).toBe(true);
    expect(isValidTrackingNumber('1190000012345', 'mainstream_cn')).toBe(true);
    expect(isValidTrackingNumber('773000001234567', 'mainstream_cn')).toBe(true);
    expect(isValidTrackingNumber('SF1000000012345', 'mainstream_cn')).toBe(true);
    expect(isValidTrackingNumber('YT8000000012345', 'mainstream_cn')).toBe(true);
    expect(isValidTrackingNumber('JT5000000012345', 'mainstream_cn')).toBe(true);
    expect(isValidTrackingNumber('JDVA00001234567', 'mainstream_cn')).toBe(true);
    expect(isValidTrackingNumber('DPK200000012345', 'mainstream_cn')).toBe(true);
    expect(isValidTrackingNumber('EA123456789CN', 'mainstream_cn')).toBe(true);
  });

  it('rejects 11-digit mobile numbers, 14-digit timestamps, and 18-19 digit e-commerce order IDs', () => {
    expect(looksLikeMainlandMobile('13800001234')).toBe(true);
    expect(isValidTrackingNumber('13800001234', 'mainstream_cn')).toBe(false);
    expect(looksLikeTimestamp('20261128143025')).toBe(true);
    expect(isValidTrackingNumber('20261128143025', 'mainstream_cn')).toBe(false);
    // 19-digit platform order ID must NOT be accepted or partially sliced
    expect(
      extractTrackingMatches('订单号: 6930000000001234567', 'mainstream_cn'),
    ).toEqual([]);
    expect(
      extractTrackingMatches('6930000000001234567', 'mainstream_cn', {
        isBarcodePayload: true,
      }),
    ).toEqual([]);
  });

  it('rejects QR URLs, JSON payloads, Chinese text, and repeated zeros', () => {
    expect(
      extractTrackingMatches('https://example.com/track/75800000123456', 'mainstream_cn', {
        isBarcodePayload: true,
      }),
    ).toEqual([]);
    expect(
      extractTrackingMatches('{"waybill":"75800000123456"}', 'mainstream_cn', {
        isBarcodePayload: true,
      }),
    ).toEqual([]);
    expect(isValidTrackingNumber('00000000000000', 'mainstream_cn')).toBe(false);
  });

  it('enforces strict 12-14 digits when strict_digits_12_14 preset is selected', () => {
    expect(isValidTrackingNumber('75800000123456', 'strict_digits_12_14')).toBe(true);
    expect(isValidTrackingNumber('1190000012345', 'strict_digits_12_14')).toBe(true);
    expect(isValidTrackingNumber('SF1000000012345', 'strict_digits_12_14')).toBe(false);
    expect(isValidTrackingNumber('773000001234567', 'strict_digits_12_14')).toBe(false);
  });

  it('normalizes full-width digits and hyphen/space separators cleanly', () => {
    expect(normalizeTrackingText('ＳＦ 1000-0000-12345')).toBe('SF1000000012345');
    expect(
      extractTrackingMatches('运单号：7580 0000 1234 56', 'mainstream_cn'),
    ).toEqual(['75800000123456']);
    expect(identifyCourierHint('SF1000000012345')).toBe('顺丰');
    expect(identifyCourierHint('YT8000000012345')).toBe('圆通');
  });
});
