import { useEffect, useRef } from 'react';

type Turnstile = {
  render: (
    place: HTMLElement,
    options: {
      sitekey: string;
      theme: 'dark';
      callback: (proof: string) => void;
      'expired-callback': () => void;
    },
  ) => string;
  reset: (id: string) => void;
  remove: (id: string) => void;
};
const turnstile = () => (window as unknown as { turnstile?: Turnstile }).turnstile;

/** Cloudflare's "are you a person" check. `round` goes up after each try, because a proof works once. */
export function PersonCheck({
  siteKey,
  round,
  prove,
}: {
  siteKey: string;
  round: number;
  prove: (proof: string) => void;
}) {
  const place = useRef<HTMLDivElement>(null);
  const shown = useRef<string | null>(null);

  useEffect(() => {
    const show = () => {
      shown.current ??= turnstile()!.render(place.current!, {
        sitekey: siteKey,
        theme: 'dark',
        callback: prove,
        'expired-callback': () => prove(''),
      });
    };
    if (turnstile()) show();
    else {
      const script = document.createElement('script');
      script.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
      script.onload = show;
      document.head.appendChild(script);
    }
    return () => {
      if (shown.current) turnstile()?.remove(shown.current);
      shown.current = null;
    };
  }, []);

  useEffect(() => {
    if (round && shown.current) turnstile()?.reset(shown.current);
  }, [round]);

  return <div ref={place} />;
}
