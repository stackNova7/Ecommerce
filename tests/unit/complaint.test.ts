import { describe, expect, it } from 'vitest';
import { acknowledgeBy, ComplaintInput, resolveAgainBy, resolveBy } from '../../src/domain/complaint.ts';

const india = (time: string) => new Date(`${time}+05:30`).getTime();
const lastMoment = (day: string) => india(`${day}T23:59:59.999`);

describe('the time the law gives', () => {
  it('is 48 hours for the first answer', () => {
    expect(acknowledgeBy(india('2027-01-02T16:15:00'))).toBe(india('2027-01-04T16:15:00'));
  });
  it('is one month to solve it, also when the next month is shorter', () => {
    expect(resolveBy(india('2027-01-02T16:15:00'))).toBe(lastMoment('2027-02-02'));
    expect(resolveBy(india('2027-01-31T10:00:00'))).toBe(lastMoment('2027-02-28'));
    expect(resolveBy(india('2028-01-31T10:00:00'))).toBe(lastMoment('2028-02-29'));
    expect(resolveBy(india('2027-12-15T10:00:00'))).toBe(lastMoment('2028-01-15'));
    // Just after midnight in India it is still the day before elsewhere.
    expect(resolveBy(india('2027-03-01T00:10:00'))).toBe(lastMoment('2027-04-01'));
  });
  it('is at least a week when someone writes again', () => {
    const before = lastMoment('2027-02-02');
    expect(resolveAgainBy(before, india('2027-01-10T10:00:00'))).toBe(before);
    expect(resolveAgainBy(before, india('2027-02-01T10:00:00'))).toBe(lastMoment('2027-02-08'));
  });
});

describe('a complaint', () => {
  const good = { topic: 'refund', order: 'ZN12345678', text: 'My refund is late.' };
  it('needs a topic and some words', () => {
    expect(ComplaintInput.safeParse(good).success).toBe(true);
    expect(ComplaintInput.parse({ ...good, order: '' }).order).toBeNull();
    for (const part of [{ topic: '' }, { text: '  ' }, { text: 'x'.repeat(2001) }, { order: 'ZN1' }]) {
      expect(ComplaintInput.safeParse({ ...good, ...part }).success).toBe(false);
    }
  });
});
