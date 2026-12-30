import { AlertTriangle, CheckCircle2, Radio, Unplug, Waves } from 'lucide-react';
import type { TankReading } from '../types';
import { formatTime, isAlarmStatus, statusBadgeClass, statusLabel } from '../utils/format';

interface TankCardProps {
  tank: TankReading;
  featured?: boolean;
}

function TankGraphic({ tank, featured }: { tank: TankReading; featured?: boolean }) {
  const isFault = tank.status === 'sensor_fault' || tank.status === 'comm_error';
  const pct = !isFault && tank.percent !== null ? Math.max(0, Math.min(100, tank.percent)) : 0;

  // Inner liquid area coordinates inside SVG viewBox 0 0 140 190
  const tankX = 18;
  const tankY = 16;
  const tankW = 104;
  const tankH = 158;
  const liquidTop = tankY + tankH * (1 - pct / 100);
  const hiY = tankY + tankH * (1 - Math.max(0, Math.min(100, tank.high_alarm_pct)) / 100);
  const loY = tankY + tankH * (1 - Math.max(0, Math.min(100, tank.low_alarm_pct)) / 100);

  let fillTop = '#38bdf8';
  let fillBot = '#0284c7';
  if (tank.status === 'high_alarm') {
    fillTop = '#fb7185';
    fillBot = '#e11d48';
  } else if (tank.status === 'low_alarm') {
    fillTop = '#fbbf24';
    fillBot = '#d97706';
  }

  const clipId = `tank-clip-${tank.slot}`;
  const gradId = `tank-grad-${tank.slot}`;
  const hatchId = `tank-hatch-${tank.slot}`;

  return (
    <svg
      viewBox="0 0 140 190"
      className={featured ? 'w-40 h-52 sm:w-48 sm:h-60 shrink-0' : 'w-28 h-40 shrink-0'}
      aria-label={`${tank.name} 水位圖示`}
    >
      <defs>
        <clipPath id={clipId}>
          <rect x={tankX + 2} y={tankY + 2} width={tankW - 4} height={tankH - 4} rx="12" />
        </clipPath>
        <linearGradient id={gradId} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor={fillTop} stopOpacity="0.95" />
          <stop offset="100%" stopColor={fillBot} stopOpacity="0.98" />
        </linearGradient>
        <pattern
          id={hatchId}
          width="10"
          height="10"
          patternTransform="rotate(45 0 0)"
          patternUnits="userSpaceOnUse"
        >
          <line x1="0" y1="0" x2="0" y2="10" stroke="#ef4444" strokeWidth="3" strokeOpacity="0.32" />
        </pattern>
      </defs>

      {/* Subtle tank top & bottom caps */}
      <rect
        x={tankX + 32}
        y="6"
        width="40"
        height="10"
        rx="4"
        className="fill-slate-300 dark:fill-slate-700"
      />
      <rect
        x={tankX}
        y={tankY}
        width={tankW}
        height={tankH}
        rx="14"
        className="fill-slate-100/90 dark:fill-slate-900/90 stroke-slate-300 dark:stroke-slate-600"
        strokeWidth="3"
      />

      {/* Clipped liquid or fault hatch */}
      <g clipPath={`url(#${clipId})`}>
        {isFault ? (
          <rect
            x={tankX}
            y={tankY}
            width={tankW}
            height={tankH}
            fill={`url(#${hatchId})`}
          />
        ) : (
          <g
            style={{
              transform: `translateY(${liquidTop}px)`,
              transition: 'transform 700ms cubic-bezier(0.22, 1, 0.36, 1)',
            }}
          >
            {/* Back subtle wave */}
            <path
              className={pct > 0 ? 'animate-wave-fast' : ''}
              d="M0 0 Q 26 -7, 52 0 T 104 0 T 156 0 T 208 0 V 200 H 0 Z"
              fill={fillTop}
              fillOpacity="0.35"
              transform="translate(0, -3)"
            />
            {/* Main liquid wave */}
            <path
              className={pct > 0 ? 'animate-wave-slow' : ''}
              d="M0 0 Q 26 6, 52 0 T 104 0 T 156 0 T 208 0 V 200 H 0 Z"
              fill={`url(#${gradId})`}
            />
          </g>
        )}

        {/* Scale grid ticks */}
        {[25, 50, 75].map((mark) => {
          const y = tankY + tankH * (1 - mark / 100);
          return (
            <line
              key={mark}
              x1={tankX + 6}
              x2={tankX + 18}
              y1={y}
              y2={y}
              stroke="currentColor"
              className="text-slate-400/50 dark:text-slate-400/30"
              strokeWidth="1.5"
            />
          );
        })}

        {/* High / Low alarm threshold lines */}
        {tank.alarms_enabled && (
          <>
            <line
              x1={tankX + 2}
              x2={tankX + tankW - 2}
              y1={hiY}
              y2={hiY}
              stroke="#f43f5e"
              strokeWidth="1.8"
              strokeDasharray="4 3"
              strokeOpacity="0.9"
            />
            <line
              x1={tankX + 2}
              x2={tankX + tankW - 2}
              y1={loY}
              y2={loY}
              stroke="#f59e0b"
              strokeWidth="1.8"
              strokeDasharray="4 3"
              strokeOpacity="0.9"
            />
          </>
        )}
      </g>

      {/* Glass reflection */}
      <rect
        x={tankX + 10}
        y={tankY + 14}
        width="8"
        height={tankH - 28}
        rx="4"
        fill="#ffffff"
        fillOpacity="0.14"
      />

      {/* Right side HI/LO labels */}
      {tank.alarms_enabled && (
        <>
          <text
            x={tankX + tankW + 4}
            y={hiY + 3}
            className="fill-rose-500 text-[9px] font-semibold"
          >
            H
          </text>
          <text
            x={tankX + tankW + 4}
            y={loY + 3}
            className="fill-amber-500 text-[9px] font-semibold"
          >
            L
          </text>
        </>
      )}
    </svg>
  );
}

export function TankCard({ tank, featured = false }: TankCardProps) {
  const alarming = isAlarmStatus(tank.status);
  const isFault = tank.status === 'sensor_fault' || tank.status === 'comm_error';
  const pctText =
    !isFault && tank.percent !== null ? `${tank.percent.toFixed(1)}%` : '--.-%';
  const meterText =
    !isFault && tank.level_m !== null ? `${tank.level_m.toFixed(2)} M` : '-- M';

  const cardBorder = alarming
    ? tank.status === 'low_alarm'
      ? 'border-amber-500/70 ring-1 ring-amber-500/30 shadow-amber-500/10'
      : 'border-rose-500/70 ring-1 ring-rose-500/30 shadow-rose-500/10'
    : 'border-slate-200 dark:border-slate-800';

  const StatusIcon =
    tank.status === 'normal'
      ? CheckCircle2
      : tank.status === 'sensor_fault'
        ? Unplug
        : tank.status === 'comm_error'
          ? Radio
          : AlertTriangle;

  return (
    <div
      className={`rounded-2xl border bg-white dark:bg-slate-900/80 shadow-lg backdrop-blur transition-colors ${cardBorder} ${
        featured ? 'p-5 sm:p-8' : 'p-4 sm:p-5'
      }`}
    >
      {/* Header */}
      <div className="flex items-start justify-between gap-3 mb-4">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <span className="inline-flex items-center justify-center rounded-md bg-sky-500/15 px-2 py-0.5 text-xs font-semibold text-sky-600 dark:text-sky-400">
              {tank.short_label}
            </span>
            <h2
              className={`font-bold truncate text-slate-900 dark:text-slate-100 ${
                featured ? 'text-xl sm:text-2xl' : 'text-lg'
              }`}
            >
              {tank.name}
            </h2>
          </div>
          <p className="mt-1 text-xs text-slate-500 dark:text-slate-400 tabular-nums">
            站號 {tank.slave_id} · AI{tank.channel} · 滿水 {tank.full_level_m.toFixed(2)} M
          </p>
        </div>

        <span
          className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-semibold whitespace-nowrap ${statusBadgeClass(
            tank.status
          )}`}
        >
          <StatusIcon className="w-3.5 h-3.5" />
          {statusLabel(tank.status)}
        </span>
      </div>

      {/* Main content */}
      <div
        className={`flex items-center ${
          featured ? 'flex-col sm:flex-row gap-6 sm:gap-10 justify-center sm:justify-start' : 'gap-4'
        }`}
      >
        <TankGraphic tank={tank} featured={featured} />

        <div className="flex-1 min-w-0 w-full">
          <div
            className={`font-extrabold tracking-tight tabular-nums leading-none ${
              featured ? 'text-5xl sm:text-7xl' : 'text-4xl'
            } ${
              isFault
                ? 'text-rose-500'
                : tank.status === 'high_alarm'
                  ? 'text-rose-500'
                  : tank.status === 'low_alarm'
                    ? 'text-amber-500'
                    : 'text-sky-600 dark:text-sky-400'
            }`}
          >
            {pctText}
          </div>

          <div
            className={`mt-2 flex items-baseline gap-2 tabular-nums ${
              featured ? 'text-xl sm:text-2xl' : 'text-lg'
            }`}
          >
            <Waves className="w-4 h-4 text-sky-500 shrink-0 self-center" />
            <span className="font-semibold text-slate-800 dark:text-slate-200">{meterText}</span>
            <span className="text-sm text-slate-500 dark:text-slate-400">
              / {tank.full_level_m.toFixed(2)} M
            </span>
          </div>

          {/* Threshold bar summary */}
          <div className="mt-4 grid grid-cols-2 gap-2 text-xs">
            <div className="rounded-lg bg-slate-100 dark:bg-slate-800/80 px-3 py-2">
              <div className="text-slate-500 dark:text-slate-400">警報門檻</div>
              <div className="mt-0.5 font-semibold text-slate-800 dark:text-slate-200 tabular-nums">
                {tank.alarms_enabled
                  ? `低 ${tank.low_alarm_pct}% / 高 ${tank.high_alarm_pct}%`
                  : '已停用'}
              </div>
            </div>
            <div className="rounded-lg bg-slate-100 dark:bg-slate-800/80 px-3 py-2">
              <div className="text-slate-500 dark:text-slate-400">更新時間</div>
              <div className="mt-0.5 font-semibold text-slate-800 dark:text-slate-200 tabular-nums">
                {formatTime(tank.recorded_at)}
              </div>
            </div>
          </div>

          {/* Raw signal diagnostics */}
          <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-slate-500 dark:text-slate-400 tabular-nums">
            <span>
              電流：{tank.current_ma !== null ? `${tank.current_ma.toFixed(2)} mA` : '--'}
            </span>
            <span>ADC：{tank.raw_adc !== null ? tank.raw_adc : '--'}</span>
            <span>量程：0–{tank.sensor_range_m.toFixed(1)} M</span>
          </div>
        </div>
      </div>
    </div>
  );
}
