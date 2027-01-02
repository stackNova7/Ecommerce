import { describe, expect, it } from 'vitest';
import { changesBetween, factText, fieldText } from '../../src/domain/log.ts';
import { periodOf, roundTop } from '../../src/domain/report.ts';
import { StaffInput } from '../../src/domain/staff.ts';

const india = (time: string) => new Date(`${time}+05:30`).getTime();

describe('the period of a report', () => {
  it('has as many days as it says, ending today in India', () => {
    const week = periodOf('7', india('2027-01-04T00:10:00'));
    expect(week.columns).toEqual([
      '2026-12-29',
      '2026-12-30',
      '2026-12-31',
      '2027-01-01',
      '2027-01-02',
      '2027-01-03',
      '2027-01-04',
    ]);
    expect(week.from.getTime()).toBe(india('2026-12-29T00:00:00'));
    expect(periodOf('90', india('2027-01-04T23:50:00')).columns).toHaveLength(90);
  });
  it('can be the financial year, month by month from April', () => {
    const year = periodOf('year', india('2027-02-10T12:00:00'));
    expect([year.columns[0], year.columns.at(-1), year.columns.length]).toEqual(['2026-04', '2027-02', 11]);
    expect(year.from.getTime()).toBe(india('2026-04-01T00:00:00'));
    expect(periodOf('year', india('2027-03-31T23:59:00')).columns).toHaveLength(12);
    expect(periodOf('year', india('2027-04-01T00:01:00')).columns).toEqual(['2027-04']);
  });
  it('is drawn up to the next round amount', () => {
    expect([0, 99, 100, 159_900, 200_000, 500_001].map(roundTop)).toEqual([
      0, 100, 100, 200_000, 200_000, 1_000_000,
    ]);
  });
});

describe('the change log', () => {
  it('keeps only what is different, and knows which version it was', () => {
    const before = { name: 'Lamp', description: 'Warm light', 'pricePaise|LMP-1': 159_900, details: '' };
    const after = { name: 'Lamp', description: 'Warm light', 'pricePaise|LMP-1': 149_900, details: null };
    const changes = changesBetween(before, after);
    expect(changes).toEqual([{ field: 'pricePaise', of: 'LMP-1', was: 159_900, now: 149_900 }]);
    expect(fieldText(changes[0]!)).toBe('Price of LMP-1');
    expect(changesBetween({}, { role: 'packer', note: '' })).toEqual([
      { field: 'role', of: null, was: null, now: 'packer' },
    ]);
  });
  it('writes values the way people do', () => {
    expect(factText('pricePaise', 149_900)).toBe('₹1,499');
    expect(factText('onHand', 12)).toBe('12');
    expect(factText('isActive', false)).toBe('no');
    expect(factText('lastDay', '2027-01-31')).toBe('31 January 2027');
    expect(factText('role', 'packer')).toBe('Packer');
    expect(factText('status', 'live')).toBe('On sale');
    expect(factText('hidden', 'advert')).toBe('It advertises something else');
    expect(factText('capPaise', null)).toBe('nothing');
  });
});

describe('a member of staff', () => {
  it('has an email and one of three roles', () => {
    expect(StaffInput.parse({ email: ' Ravi@Example.com ', role: 'packer' })).toEqual({
      email: 'ravi@example.com',
      role: 'packer',
    });
    for (const part of [{ email: 'ravi' }, { role: '' }, { role: 'admin' }])
      expect(
        StaffInput.safeParse({ email: 'ravi@example.com', role: 'owner', ...part }).success,
        JSON.stringify(part),
      ).toBe(false);
  });
});
