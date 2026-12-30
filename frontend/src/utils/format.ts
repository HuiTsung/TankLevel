import type { TankStatus } from '../types';

export function formatTime(ts: number | null | undefined): string {
  if (!ts) return '--:--:--';
  const d = new Date(ts * 1000);
  return d.toLocaleTimeString('zh-TW', {
    hour12: false,
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

export function formatDateTime(ts: number | null | undefined): string {
  if (!ts) return '--';
  const d = new Date(ts * 1000);
  return d.toLocaleString('zh-TW', {
    hour12: false,
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

export function statusLabel(status: TankStatus | string): string {
  switch (status) {
    case 'normal':
      return '正常';
    case 'high_alarm':
      return '高水位警報';
    case 'low_alarm':
      return '低水位警報';
    case 'sensor_fault':
      return '感測器斷線';
    case 'comm_error':
      return '通訊異常';
    case 'recovered':
      return '恢復正常';
    default:
      return '等待資料';
  }
}

export function statusBadgeClass(status: TankStatus | string): string {
  switch (status) {
    case 'normal':
      return 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 border-emerald-500/30';
    case 'high_alarm':
      return 'bg-rose-500/15 text-rose-600 dark:text-rose-400 border-rose-500/40';
    case 'low_alarm':
      return 'bg-amber-500/15 text-amber-700 dark:text-amber-300 border-amber-500/40';
    case 'sensor_fault':
      return 'bg-orange-500/15 text-orange-700 dark:text-orange-400 border-orange-500/40';
    case 'comm_error':
      return 'bg-red-500/20 text-red-700 dark:text-red-300 border-red-500/40';
    case 'recovered':
      return 'bg-sky-500/15 text-sky-700 dark:text-sky-300 border-sky-500/30';
    default:
      return 'bg-slate-500/15 text-slate-600 dark:text-slate-400 border-slate-500/30';
  }
}

export function isAlarmStatus(status: TankStatus | string): boolean {
  return (
    status === 'high_alarm' ||
    status === 'low_alarm' ||
    status === 'sensor_fault' ||
    status === 'comm_error'
  );
}
