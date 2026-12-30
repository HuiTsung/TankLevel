import { AlertTriangle, X } from 'lucide-react';
import type { ActiveAlarm } from '../types';
import { statusLabel } from '../utils/format';

interface AlarmBannerProps {
  alarms: ActiveAlarm[];
}

export function AlarmBanner({ alarms }: AlarmBannerProps) {
  if (alarms.length === 0) return null;

  const hasCritical = alarms.some(
    (a) =>
      a.alarm_type === 'comm_error' ||
      a.alarm_type === 'sensor_fault' ||
      a.alarm_type === 'high_alarm'
  );

  return (
    <div
      className={`rounded-2xl border px-4 py-3 flex items-start gap-3 ${
        hasCritical
          ? 'border-rose-500/50 bg-rose-500/10 text-rose-700 dark:text-rose-200'
          : 'border-amber-500/50 bg-amber-500/10 text-amber-800 dark:text-amber-200'
      }`}
    >
      <AlertTriangle className="w-5 h-5 shrink-0 mt-0.5 animate-pulse" />
      <div className="flex-1 min-w-0">
        <div className="font-bold text-sm">
          目前有 {alarms.length} 項進行中警報
        </div>
        <ul className="mt-1 space-y-0.5 text-sm">
          {alarms.map((alarm) => (
            <li key={`${alarm.sensor_slot}-${alarm.alarm_type}`} className="truncate">
              <span className="font-semibold">[{statusLabel(alarm.alarm_type)}]</span>{' '}
              {alarm.message}
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}

export interface ToastItem {
  id: string;
  message: string;
  kind: 'alarm' | 'recovered' | 'info' | 'error';
}

export function ToastStack({
  toasts,
  onDismiss,
}: {
  toasts: ToastItem[];
  onDismiss: (id: string) => void;
}) {
  if (toasts.length === 0) return null;
  return (
    <div className="fixed bottom-4 right-4 z-50 flex flex-col gap-2 w-[calc(100vw-2rem)] max-w-sm">
      {toasts.map((t) => {
        const cls =
          t.kind === 'alarm'
            ? 'bg-rose-600 text-white border-rose-400/50'
            : t.kind === 'recovered'
              ? 'bg-emerald-600 text-white border-emerald-400/50'
              : t.kind === 'error'
                ? 'bg-red-700 text-white border-red-400/50'
                : 'bg-slate-800 text-slate-100 border-slate-600';
        return (
          <div
            key={t.id}
            className={`flex items-start gap-2.5 rounded-xl border px-4 py-3 shadow-xl text-sm ${cls}`}
          >
            <div className="flex-1 leading-snug">{t.message}</div>
            <button
              type="button"
              onClick={() => onDismiss(t.id)}
              className="opacity-80 hover:opacity-100 cursor-pointer"
              aria-label="關閉通知"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        );
      })}
    </div>
  );
}
