export function normalizeInboundCommand(body: string) {
  const command = body.trim().toLocaleUpperCase('en');
  if (/^(STOP|UNSUBSCRIBE|CANCEL|END|QUIT|OPT OUT)$/.test(command)) return 'opt_out';
  if (/^(START|UNSTOP|SUBSCRIBE|YES)$/.test(command)) return 'opt_in';
  return null;
}

export function matchesAutomationKeyword(
  body: string,
  keyword: string,
  mode: string
) {
  const normalizedBody = body.trim().toLocaleLowerCase('en');
  const normalizedKeyword = keyword.trim().toLocaleLowerCase('en');
  if (!normalizedBody || !normalizedKeyword) return false;
  if (mode === 'exact') return normalizedBody === normalizedKeyword;
  if (mode === 'starts_with') return normalizedBody.startsWith(normalizedKeyword);
  return normalizedBody.includes(normalizedKeyword);
}

export function isOutsideBusinessHours(
  now: Date,
  settings: {
    timezone: string;
    start_time: string;
    end_time: string;
    active_days: number[];
  }
) {
  try {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone: settings.timezone,
      weekday: 'short',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23'
    }).formatToParts(now);
    const values = Object.fromEntries(parts.map((part) => [part.type, part.value]));
    const day = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(values.weekday || '');
    const currentMinutes = Number(values.hour) * 60 + Number(values.minute);
    const [startHour, startMinute] = settings.start_time.split(':').map(Number);
    const [endHour, endMinute] = settings.end_time.split(':').map(Number);
    if (
      !Number.isInteger(startHour) ||
      !Number.isInteger(startMinute) ||
      !Number.isInteger(endHour) ||
      !Number.isInteger(endMinute) ||
      startHour < 0 ||
      startHour > 23 ||
      endHour < 0 ||
      endHour > 23 ||
      startMinute < 0 ||
      startMinute > 59 ||
      endMinute < 0 ||
      endMinute > 59
    ) return false;
    const start = startHour * 60 + startMinute;
    const end = endHour * 60 + endMinute;
    if (day < 0 || !Number.isFinite(currentMinutes) || !Number.isFinite(start) || !Number.isFinite(end)) {
      return false;
    }
    if (!settings.active_days.includes(day)) return true;
    return start <= end
      ? currentMinutes < start || currentMinutes >= end
      : currentMinutes < start && currentMinutes >= end;
  } catch {
    return false;
  }
}

export function getRetryDelayMs(attempt: number) {
  const safeAttempt = Math.max(1, Math.min(6, Math.floor(attempt)));
  return Math.min(5 * 60_000, 10_000 * 2 ** (safeAttempt - 1));
}
