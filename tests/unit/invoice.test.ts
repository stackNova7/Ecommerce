import { describe, expect, it } from 'vitest';
import { fullDate } from '../../src/domain/dates.ts';
import { financialYear, invoiceNumber, SellerInput } from '../../src/domain/invoice.ts';

describe('invoice numbers', () => {
  it('start again on 1 April, by the clock in India', () => {
    expect(financialYear(Date.parse('2026-12-31T10:00:00Z'))).toBe('26-27');
    expect(financialYear(Date.parse('2027-03-31T18:29:59Z'))).toBe('26-27');
    expect(financialYear(Date.parse('2027-03-31T18:30:00Z'))).toBe('27-28');
    expect(financialYear(Date.parse('2099-06-01T00:00:00Z'))).toBe('99-00');
    expect(fullDate(Date.parse('2027-03-31T18:30:00Z'))).toBe('1 April 2027');
  });
  it('have at most 16 characters, and only those the tax rules allow', () => {
    expect(invoiceNumber('26-27', 7)).toBe('ZN/26-27/000007');
    for (const count of [1, 999_999, 9_999_999]) {
      expect(invoiceNumber('26-27', count)).toMatch(/^[A-Z0-9/-]{1,16}$/);
    }
  });
});

it('the business needs a name and an address', () => {
  expect(SellerInput.safeParse({ legalName: ' Asha Rao ', address: 'a\nb' }).data).toEqual({
    legalName: 'Asha Rao',
    address: 'a\nb',
  });
  for (const wrong of [{ legalName: ' ', address: 'a' }, { legalName: 'a' }, { legalName: 'a', address: '' }])
    expect(SellerInput.safeParse(wrong).success).toBe(false);
});
