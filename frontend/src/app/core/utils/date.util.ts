export function getInitialPayrollPeriodCode(): string {
  const ym = getLocalTodayDateStr().slice(0, 7);
  const day = Number(getLocalTodayDateStr().slice(8, 10)) || 1;
  return day <= 15 ? `${ym}-Q1` : `${ym}-Q2`;
}

export function getLocalTodayDateStr(): string {
  try {
    return new Date().toLocaleDateString('en-CA', { timeZone: 'America/Lima' });
  } catch {
    const d = new Date();
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
  }
}

export function getLocalFirstDayOfMonthStr(): string {
  return `${getLocalTodayDateStr().slice(0, 7)}-01`;
}

export function getMonthFullDays(year?: number, monthIndex?: number): { days: number[]; dayNames: string[] } {
  const now = new Date();
  const y = year ?? now.getFullYear();
  const m = monthIndex ?? now.getMonth();
  const totalDays = new Date(y, m + 1, 0).getDate();
  const names = ['DOM', 'LUN', 'MAR', 'MIE', 'JUE', 'VIE', 'SAB'];
  const days: number[] = [];
  const dayNames: string[] = [];
  for (let d = 1; d <= totalDays; d++) {
    days.push(d);
    const dayOfWeek = new Date(y, m, d).getDay();
    dayNames.push(names[dayOfWeek]);
  }
  return { days, dayNames };
}
