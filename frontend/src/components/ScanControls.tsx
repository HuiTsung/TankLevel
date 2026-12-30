import { useEffect, useState } from 'react';
import { Clock, Hand, RefreshCw, Timer } from 'lucide-react';
import type { StatusPayload } from '../types';
import { formatTime } from '../utils/format';

interface ScanControlsProps {
  status: StatusPayload | null;
  onScan: () => Promise<void>;
  scanning: boolean;
  cooldownSec: number;
}

export function ScanControls({ status, onScan, scanning, cooldownSec }: ScanControlsProps) {
  const [countdown, setCountdown] = useState<number | null>(null);

  useEffect(() => {
    const compute = () => {
      if (!status || status.scan_mode !== 'auto' || !status.next_scan_at) {
        setCountdown(null);
        return;
      }
      const remain = Math.max(0, Math.ceil(status.next_scan_at - Date.now() / 1000));
      setCountdown(remain);
    };
    compute();
    const timer = window.setInterval(compute, 1000);
    return () => window.clearInterval(timer);
  }, [status?.scan_mode, status?.next_scan_at]);

  const isManual = status?.scan_mode === 'manual';
  const busy = scanning || Boolean(status?.is_scanning);
  const disabled = busy || cooldownSec > 0;

  return (
    <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/70 px-4 py-3 sm:px-5 sm:py-3.5 shadow-sm flex flex-wrap items-center justify-between gap-3">
      <div className="flex flex-wrap items-center gap-x-5 gap-y-2 text-sm">
        <div className="flex items-center gap-2">
          {isManual ? (
            <Hand className="w-4 h-4 text-amber-500" />
          ) : (
            <Timer className="w-4 h-4 text-sky-500" />
          )}
          <span className="font-semibold text-slate-800 dark:text-slate-100">
            {isManual ? '手動掃描模式' : `自動掃描（每 ${status?.scan_interval_sec ?? '--'} 秒）`}
          </span>
        </div>

        <div className="flex items-center gap-1.5 text-slate-600 dark:text-slate-400 tabular-nums">
          <Clock className="w-3.5 h-3.5" />
          <span>最後掃描：{formatTime(status?.last_scan_at)}</span>
        </div>

        {!isManual && countdown !== null && (
          <div className="text-xs rounded-full bg-sky-500/10 text-sky-600 dark:text-sky-400 px-2.5 py-1 font-medium tabular-nums">
            下次掃描：{countdown} 秒後
          </div>
        )}
      </div>

      <button
        type="button"
        onClick={() => void onScan()}
        disabled={disabled}
        className={`inline-flex items-center gap-2 rounded-xl px-4 py-2 text-sm font-semibold transition cursor-pointer ${
          disabled
            ? 'bg-slate-200 dark:bg-slate-800 text-slate-500 dark:text-slate-400 cursor-not-allowed'
            : 'bg-sky-600 hover:bg-sky-500 active:scale-[0.98] text-white shadow-sm shadow-sky-600/30'
        }`}
      >
        <RefreshCw className={`w-4 h-4 ${busy ? 'animate-spin' : ''}`} />
        {busy
          ? '掃描中...'
          : cooldownSec > 0
            ? `請稍候 (${cooldownSec.toFixed(0)}s)`
            : '立即掃描'}
      </button>
    </div>
  );
}
