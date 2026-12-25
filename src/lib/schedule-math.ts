/**
 * Timezone-safe, DST-safe calendar date arithmetic for PillLoop schedules & refill alerts.
 * All calendar dates are represented as ISO 'YYYY-MM-DD' strings in the tenant's timezone.
 */

export function addCalendarDays(isoDate: string, deltaDays: number): string {
  const [y, m, d] = isoDate.split("-").map(Number);
  // Use UTC noon to guarantee immunity to DST transitions
  const dt = new Date(Date.UTC(y, m - 1, d, 12, 0, 0));
  dt.setUTCDate(dt.getUTCDate() + deltaDays);
  return dt.toISOString().slice(0, 10);
}

export function getTodayInTimezone(timezone: string, now: Date = new Date()): string {
  const formatter = new Intl.DateTimeFormat("en-CA", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  });
  return formatter.format(now); // YYYY-MM-DD
}

export function getCurrentHHMMInTimezone(timezone: string, now: Date = new Date()): string {
  const formatter = new Intl.DateTimeFormat("en-GB", {
    timeZone: timezone,
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
  return formatter.format(now); // HH:MM
}

export function isWithinQuietHours(
  currentHHMM: string,
  quietStart: string,
  quietEnd: string
): boolean {
  if (quietStart === quietEnd) return false;
  if (quietStart < quietEnd) {
    // Same-day window (e.g. 13:00 to 15:00)
    return currentHHMM >= quietStart && currentHHMM < quietEnd;
  }
  // Overnight window (e.g. 21:30 to 07:30)
  return currentHHMM >= quietStart || currentHHMM < quietEnd;
}

export interface RunOutCalculation {
  startDate: string;
  durationDays: number;
  runOutDate: string;
  refillD3Date: string;
  refillD1Date: string;
  refillOverdue2Date: string;
}

/**
 * Calculates run-out date and refill alert dates (-3, -1, +2 days).
 * Example: 30 tablets, 2/day -> 15 days -> runOutDate = startDate + 15.
 */
export function calculateRunOut(
  startDateIso: string,
  quantity: number,
  timesPerDay: number
): RunOutCalculation {
  if (quantity <= 0 || timesPerDay <= 0) {
    throw new Error("Quantity and timesPerDay must be positive numbers");
  }
  const durationDays = Math.max(1, Math.floor(quantity / timesPerDay));
  const runOutDate = addCalendarDays(startDateIso, durationDays);
  return {
    startDate: startDateIso,
    durationDays,
    runOutDate,
    refillD3Date: addCalendarDays(runOutDate, -3),
    refillD1Date: addCalendarDays(runOutDate, -1),
    refillOverdue2Date: addCalendarDays(runOutDate, 2),
  };
}

export function formatCurrencyMinor(minor: number, currency: string): string {
  const major = (minor / 100).toLocaleString("en-IN", {
    minimumFractionDigits: 0,
    maximumFractionDigits: 2,
  });
  if (currency === "INR") return `₹${major}`;
  if (currency === "AED") return `AED ${major}`;
  return `${currency} ${major}`;
}
