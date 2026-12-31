import { describe, expect, it } from 'vitest';
import { cleanPhone } from '../../src/domain/address.ts';

describe('mobile numbers', () => {
  it.each([
    ['9876543210', '9876543210'],
    ['+91 98765-43210', '9876543210'],
    ['098765 43210', '9876543210'],
    ['0091 9876543210', '9876543210'],
    // Starts with 91 but is already a whole number.
    ['9123456789', '9123456789'],
    ['5876543210', null],
    ['98765', null],
    ['98765432101', null],
    ['98765abcde', null],
    ['', null],
  ])('reads "%s" as %s', (typed, phone) => expect(cleanPhone(typed)).toBe(phone));
});
