// Estimates are optional and kept in whole minutes.

export const estimateChoices = [5, 10, 15, 30, 45, 60, 90, 120, 180, 240];
const longestEstimate = 12 * 60;

/** 45 -> "45m", 60 -> "1h", 90 -> "1h 30m". */
export function formatMinutes(minutes: number): string {
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  if (!hours) return `${rest}m`;
  return rest ? `${hours}h ${rest}m` : `${hours}h`;
}

/**
 * Takes an estimate from the end of a title: "Report 30m", "Report 1h 30m", "Report 1.5h", "Отчёт 30 мин".
 * Only small letters count, so "Budget 10M" stays as it is. "м" and "ч" are left alone too:
 * they usually mean metres and the time of day.
 */
export function splitEstimate(text: string): { title: string; estimateMinutes: number | null } {
  const title = text.trim();
  const none = { title, estimateMinutes: null };
  const match = /^(.*?\S)\s+(?:(\d+(?:[.,]\d+)?)h(?:\s?(\d+)m)?|(\d+)(?:m|\s?min|\s?мин))$/s.exec(title);
  if (!match) return none;
  const [, rest, hours, extra, minutes] = match;
  const total = minutes ? Number(minutes) : Math.round(Number(hours.replace(",", ".")) * 60) + Number(extra ?? 0);
  if (total < 1 || total > longestEstimate) return none;
  return { title: rest, estimateMinutes: total };
}
