export type Zone = {
  prefixes: string[];
  chargePaise: number;
  daysMin: number;
  daysMax: number;
  cashAllowed: boolean;
  /** Off means that nothing is delivered there, whatever a wider area says. */
  isActive: boolean;
};

export type DeliveryAnswer =
  | { status: 'served'; pincode: string; zone: Zone }
  | { status: 'invalid' }
  | { status: 'not_served'; pincode: string };

/** Indian pincodes have 6 digits and never start with 0. Spaces are forgiven. */
export function cleanPincode(input: string): string | null {
  const digits = input.replace(/\s+/g, '');
  return /^[1-9]\d{5}$/.test(digits) ? digits : null;
}

/** The zone whose prefix matches the most digits wins, so one town can differ from its state. */
export function findDelivery(input: string, zones: Zone[]): DeliveryAnswer {
  const pincode = cleanPincode(input);
  if (!pincode) return { status: 'invalid' };
  let best: { zone: Zone; length: number } | null = null;
  for (const zone of zones) {
    for (const prefix of zone.prefixes) {
      if (pincode.startsWith(prefix) && prefix.length > (best?.length ?? 0)) {
        best = { zone, length: prefix.length };
      }
    }
  }
  return best?.zone.isActive
    ? { status: 'served', pincode, zone: best.zone }
    : { status: 'not_served', pincode };
}

export function lowestCharge(zones: Zone[]): number | null {
  const charges = zones.filter((zone) => zone.isActive).map((zone) => zone.chargePaise);
  return charges.length ? Math.min(...charges) : null;
}
