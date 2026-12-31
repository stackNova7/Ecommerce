/**
 * States and union territories, each with the beginnings of its pincodes. A longer beginning beats
 * a shorter one, and a beginning that two of them share is listed for both. It fills in an address
 * and keeps delivery inside the home state. The state written in the address decides about tax.
 */
const beginnings = {
  'Andaman and Nicobar Islands': ['744'],
  'Andhra Pradesh': ['507', '51', '52', '53', '533'],
  'Arunachal Pradesh': ['790', '791', '792'],
  Assam: ['78'],
  Bihar: ['80', '81', '82', '83', '84', '85'],
  Chandigarh: ['16'],
  Chhattisgarh: ['49'],
  'Dadra and Nagar Haveli and Daman and Diu': ['362', '396'],
  Delhi: ['11'],
  Goa: ['403'],
  Gujarat: ['36', '362', '37', '38', '39', '396'],
  Haryana: ['12', '13'],
  'Himachal Pradesh': ['17'],
  'Jammu and Kashmir': ['18', '19'],
  Jharkhand: ['81', '82', '83'],
  Karnataka: ['56', '57', '58', '59'],
  Kerala: ['67', '673', '68', '682', '69'],
  Ladakh: ['194'],
  Lakshadweep: ['682'],
  'Madhya Pradesh': ['45', '46', '47', '48'],
  Maharashtra: ['40', '41', '42', '43', '44'],
  Manipur: ['795'],
  Meghalaya: ['793', '794'],
  Mizoram: ['796'],
  Nagaland: ['797', '798'],
  Odisha: ['75', '76', '77'],
  Puducherry: ['533', '605', '607', '609', '673'],
  Punjab: ['14', '15', '16'],
  Rajasthan: ['30', '31', '32', '33', '34'],
  Sikkim: ['737'],
  'Tamil Nadu': ['60', '605', '607', '609', '61', '62', '63', '64', '65', '66'],
  Telangana: ['50', '507'],
  Tripura: ['799'],
  'Uttar Pradesh': ['20', '21', '22', '23', '24', '25', '26', '27', '28'],
  Uttarakhand: ['24', '26'],
  'West Bengal': ['70', '71', '72', '73', '74'],
} as const satisfies Record<string, readonly string[]>;

export type State = keyof typeof beginnings;
export const stateNames = Object.keys(beginnings) as [State, ...State[]];

/** The states a pincode can be in, from its first three digits. Usually one, sometimes two. */
export function statesOf(pincode: string): State[] {
  const block = pincode.slice(0, 3);
  for (const length of [3, 2]) {
    const found = stateNames.filter((state) =>
      (beginnings[state] as readonly string[]).includes(block.slice(0, length)),
    );
    if (found.length) return found;
  }
  return [];
}

/** Whether every pincode with this beginning can be in the state. "5" covers more than Karnataka. */
export function isInside(prefix: string, state: State): boolean {
  if (prefix.length >= 3) return statesOf(prefix).includes(state);
  const blocks = Array.from({ length: 10 ** (3 - prefix.length) }, (_, index) =>
    statesOf(prefix + String(index).padStart(3 - prefix.length, '0')),
  ).filter((found) => found.length > 0);
  return blocks.length > 0 && blocks.every((found) => found.includes(state));
}
