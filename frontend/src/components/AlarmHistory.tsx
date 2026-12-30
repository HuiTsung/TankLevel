import { useState } from 'react';
import { Bell, ChevronDown, ChevronUp } from 'lucide-react';
import type { AlarmEvent } from '../types';
import { formatDateTime, statusBadgeClass, statusLabel } from '../utils/format';

interface AlarmHistoryProps {
  events: AlarmEvent[];
}

export function AlarmHistory({ events }: AlarmHistoryProps) {
  const [open, setOpen] = useState(false);

  return (
    <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/80 shadow-lg overflow-hidden">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="w-full px-4 py-3.5 sm:px-5 flex items-center justify-between gap-3 hover:bg-slate-50 dark:hover:bg-slate-800/50 transition cursor-pointer"
      >
        <div className="flex items-center gap-2">
          <Bell className="w-4 h-4 text-sky-500" />
          <h2 className="text-base font-bold text-slate-900 dark:text-slate-100">
            警報歷史紀錄
          </h2>
          <span className="text-xs rounded-full bg-slate-100 dark:bg-slate-800 px-2 py-0.5 text-slate-600 dark:text-slate-400 tabular-nums">
            {events.length} 筆
          </span>
        </div>
        {open ? (
          <ChevronUp className="w-4 h-4 text-slate-500" />
        ) : (
          <ChevronDown className="w-4 h-4 text-slate-500" />
        )}
      </button>

      {open && (
        <div className="border-t border-slate-200 dark:border-slate-800">
          {events.length === 0 ? (
            <div className="p-6 text-center text-sm text-slate-500">
              目前尚無任何警報紀錄
            </div>
          ) : (
            <div className="overflow-x-auto max-h-80 overflow-y-auto">
              <table className="w-full text-sm text-left">
                <thead className="bg-slate-50 dark:bg-slate-800/60 text-xs text-slate-500 dark:text-slate-400 sticky top-0">
                  <tr>
                    <th className="px-4 py-2.5 font-semibold whitespace-nowrap">時間</th>
                    <th className="px-4 py-2.5 font-semibold whitespace-nowrap">水塔</th>
                    <th className="px-4 py-2.5 font-semibold whitespace-nowrap">類型</th>
                    <th className="px-4 py-2.5 font-semibold">內容</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200/70 dark:divide-slate-800">
                  {events.map((ev) => (
                    <tr key={ev.id} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/30">
                      <td className="px-4 py-2.5 text-xs text-slate-500 dark:text-slate-400 whitespace-nowrap tabular-nums">
                        {formatDateTime(ev.created_at)}
                      </td>
                      <td className="px-4 py-2.5 font-medium text-slate-800 dark:text-slate-200 whitespace-nowrap">
                        {ev.sensor_name}
                      </td>
                      <td className="px-4 py-2.5 whitespace-nowrap">
                        <span
                          className={`inline-flex rounded-full border px-2 py-0.5 text-xs font-semibold ${statusBadgeClass(
                            ev.alarm_type
                          )}`}
                        >
                          {statusLabel(ev.alarm_type)}
                        </span>
                      </td>
                      <td className="px-4 py-2.5 text-slate-700 dark:text-slate-300">
                        {ev.message}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
