import { describe, expect, it } from 'vitest';
import {
  firstName,
  ratingOf,
  returnFactsText,
  ReviewInput,
  type ReturnFacts,
} from '../../src/domain/review.ts';

describe('a review', () => {
  const review = { rating: 4, text: ' Good cup. ', name: 'Asha' };
  it('needs stars and a name, but no words', () => {
    expect(ReviewInput.parse(review)).toEqual({ rating: 4, text: 'Good cup.', name: 'Asha' });
    expect(ReviewInput.parse({ ...review, text: '  ' }).text).toBeNull();
    for (const part of [{ rating: 0 }, { rating: 6 }, { rating: 4.5 }, { rating: '5' }, { name: ' ' }])
      expect(ReviewInput.safeParse({ ...review, ...part }).success, JSON.stringify(part)).toBe(false);
  });
  it('starts with the first name only', () => {
    expect(firstName('  Asha Rao ')).toBe('Asha');
    expect(firstName('Asha')).toBe('Asha');
  });
});

describe('the rating of a product', () => {
  it('is the average with one decimal, and nothing without reviews', () => {
    expect(ratingOf([0, 0, 0, 0, 0])).toBeNull();
    expect(ratingOf([1, 0, 0, 0, 2])).toEqual({ count: 3, average: 3.7 });
    expect(ratingOf([0, 0, 0, 0, 4])).toEqual({ count: 4, average: 5 });
  });
});

describe('how often a product comes back', () => {
  const says = (sold: number, reasons: ReturnFacts['reasons'] = {}) => returnFactsText({ sold, reasons });
  it('is not said before enough of them were sold', () => {
    expect(says(29, { damaged: 20 })).toBeNull();
    expect(says(0)).toBeNull();
  });
  it('is said as it is, good or bad', () => {
    expect(says(30)).toBe('None of the 30 sold came back.');
    expect(says(100, { too_small: 3, damaged: 1 })).toBe(
      '4 in 100 came back, mostly because it was smaller than expected.',
    );
    expect(says(1000, { damaged: 2 })).toBe('Fewer than 1 in 100 came back.');
  });
  it('names a reason only when it is behind more than half of at least three', () => {
    expect(says(50, { damaged: 2 })).toBe('4 in 100 came back.');
    expect(says(50, { damaged: 2, too_big: 2 })).toBe('8 in 100 came back.');
    expect(says(50, { damaged: 1, too_big: 3 })).toContain('bigger than expected');
  });
});
