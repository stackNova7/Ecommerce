import { cleanPincode, findDelivery, type DeliveryAnswer, type Zone } from '../domain/delivery.ts';

const place = 'zuno.pincode';
type Listener = (answer: DeliveryAnswer) => void;
const listeners = new Set<Listener>();
let latest: DeliveryAnswer | null = null;
let zones: Promise<Zone[]> | null = null;

async function loadZones(): Promise<Zone[]> {
  const response = await fetch('/api/delivery/zones');
  if (!response.ok) throw new Error(`Zones answered ${response.status}`);
  return ((await response.json()) as { zones: Zone[] }).zones;
}

export function savedPincode(): string | null {
  try {
    return cleanPincode(localStorage.getItem(place) ?? '');
  } catch {
    return null; // The browser blocks storage. Prices still work for this visit.
  }
}

export function rememberPincode(pincode: string) {
  try {
    localStorage.setItem(place, pincode);
  } catch {
    // Not remembered for next time.
  }
}

/** Checks a pincode, remembers it if we deliver there, and tells every price on the page. */
export async function chooseDelivery(input: string): Promise<DeliveryAnswer> {
  if (!cleanPincode(input)) return { status: 'invalid' };
  zones ??= loadZones();
  let answer: DeliveryAnswer;
  try {
    answer = findDelivery(input, await zones);
  } catch (error) {
    zones = null;
    throw error;
  }
  if (answer.status !== 'invalid') rememberPincode(answer.pincode);
  latest = answer;
  for (const listener of listeners) listener(answer);
  return answer;
}

/** Calls back now if a pincode is known, and again whenever it changes. */
export function onDelivery(listener: Listener) {
  listeners.add(listener);
  if (latest) listener(latest);
}
