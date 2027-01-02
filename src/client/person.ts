/**
 * A note in this browser that someone is signed in, so pages kept for everyone can skip a
 * request that would only answer "nobody". It gives no access: the server always checks.
 */
const place = 'zuno.signedIn';

export function isSignedIn(): boolean {
  try {
    return localStorage.getItem(place) === '1';
  } catch {
    return false;
  }
}

export function setSignedIn(yes: boolean) {
  try {
    if (yes) localStorage.setItem(place, '1');
    else localStorage.removeItem(place);
  } catch {
    // The browser blocks storage. Saving still works after signing in on each visit.
  }
}

/** For staff whose sign-in is too old: back to this page afterwards. `isMoney` says why. */
export function signInAgain(isMoney = false) {
  const next = encodeURIComponent(location.pathname);
  location.assign(`/login?next=${next}${isMoney ? '&again=money' : ''}`);
}
