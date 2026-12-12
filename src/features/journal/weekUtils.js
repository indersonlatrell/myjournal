export const pad = (n) => String(n).padStart(2, "0");
const iso = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
export function monday(date) {
  const d = new Date(date);
  d.setDate(d.getDate() - ((d.getDay() + 6) % 7));
  return iso(d);
}
export function shift(week, days) {
  const d = new Date(week + "T12:00:00");
  d.setDate(d.getDate() + days);
  return iso(d);
}
export function weekLabel(week) {
  const start = new Date(week + "T12:00:00");
  const end = new Date(shift(week, 4) + "T12:00:00");
  const fmt = (d, opts) => d.toLocaleDateString("nl-NL", opts);
  return `${fmt(start, { day: "numeric", month: "short" })} – ${fmt(end, { day: "numeric", month: "short", year: "numeric" })}`;
}
