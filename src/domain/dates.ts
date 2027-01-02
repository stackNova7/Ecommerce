const inIndia = { timeZone: 'Asia/Kolkata' } as const;

const clock = new Intl.DateTimeFormat('en-IN', { ...inIndia, hour: 'numeric', minute: '2-digit' });
/** "4:15 pm" */
export const clockTime = (time: number) => clock.format(time);

const exact = new Intl.DateTimeFormat('en-IN', {
  ...inIndia,
  weekday: 'long',
  day: 'numeric',
  month: 'long',
  hour: 'numeric',
  minute: '2-digit',
});
/** "Saturday, 2 January at 4:15 pm" */
export const exactTime = (time: number) => exact.format(time);

const full = new Intl.DateTimeFormat('en-IN', { ...inIndia, day: 'numeric', month: 'long', year: 'numeric' });
/** "2 January 2027" */
export const fullDate = (time: number) => full.format(time);
