import { useMemo } from 'react';
import {
  CartesianGrid,
  Legend,
  Line,
  LineChart,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { Activity } from 'lucide-react';
import type { HistoryRange, HistoryResponse } from '../types';

interface TrendChartProps {
  history: HistoryResponse | null;
  range: HistoryRange;
  onRangeChange: (r: HistoryRange) => void;
  unit: 'percent' | 'meter';
  onUnitChange: (u: 'percent' | 'meter') => void;
  selectedSlot: string;
  onSlotChange: (slot: string) => void;
  availableSlots: Array<{ slot: number; name: string; short_label: string }>;
  loading: boolean;
  isDark: boolean;
}

const RANGE_OPTIONS: Array<{ key: HistoryRange; label: string }> = [
  { key: '1h', label: '1小時' },
  { key: '6h', label: '6小時' },
  { key: '24h', label: '24小時' },
  { key: '7d', label: '7天' },
  { key: '30d', label: '30天' },
];

const SERIES_COLORS = ['#0ea5e9', '#10b981', '#a855f7', '#f59e0b'];

function formatAxisTick(ts: number, range: HistoryRange): string {
  const d = new Date(ts * 1000);
  if (range === '1h' || range === '6h') {
    return d.toLocaleTimeString('zh-TW', {
      hour12: false,
      hour: '2-digit',
      minute: '2-digit',
    });
  }
  if (range === '24h') {
    return d.toLocaleTimeString('zh-TW', {
      hour12: false,
      hour: '2-digit',
      minute: '2-digit',
    });
  }
  return d.toLocaleDateString('zh-TW', {
    month: 'numeric',
    day: 'numeric',
  });
}

function formatTooltipTime(ts: number): string {
  return new Date(ts * 1000).toLocaleString('zh-TW', {
    hour12: false,
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

export function TrendChart({
  history,
  range,
  onRangeChange,
  unit,
  onUnitChange,
  selectedSlot,
  onSlotChange,
  availableSlots,
  loading,
  isDark,
}: TrendChartProps) {
  const sensors = history?.sensors ?? [];
  const singleSensor = sensors.length === 1 ? sensors[0] : null;

  const chartData = useMemo(() => {
    const byTs = new Map<number, Record<string, number | null>>();
    for (const s of sensors) {
      const key = `s${s.slot}`;
      for (const p of s.points) {
        let row = byTs.get(p.ts);
        if (!row) {
          row = { ts: p.ts };
          byTs.set(p.ts, row);
        }
        row[key] = unit === 'percent' ? p.percent : p.level_m;
      }
    }
    return Array.from(byTs.values()).sort((a, b) => (a.ts ?? 0) - (b.ts ?? 0));
  }, [sensors, unit]);

  const refHigh = useMemo(() => {
    if (!singleSensor || !singleSensor.alarms_enabled) return null;
    if (unit === 'percent') return singleSensor.high_alarm_pct;
    return (
      singleSensor.empty_level_m +
      (singleSensor.high_alarm_pct / 100) *
        (singleSensor.full_level_m - singleSensor.empty_level_m)
    );
  }, [singleSensor, unit]);

  const refLow = useMemo(() => {
    if (!singleSensor || !singleSensor.alarms_enabled) return null;
    if (unit === 'percent') return singleSensor.low_alarm_pct;
    return (
      singleSensor.empty_level_m +
      (singleSensor.low_alarm_pct / 100) *
        (singleSensor.full_level_m - singleSensor.empty_level_m)
    );
  }, [singleSensor, unit]);

  const gridStroke = isDark ? '#1e293b' : '#e2e8f0';
  const tickColor = isDark ? '#94a3b8' : '#64748b';
  const tooltipBg = isDark ? '#0f172a' : '#ffffff';
  const tooltipBorder = isDark ? '#334155' : '#cbd5e1';

  const yDomain: [number, number | 'auto'] =
    unit === 'percent'
      ? [0, 100]
      : singleSensor
        ? [0, Math.max(singleSensor.full_level_m * 1.15, 0.5)]
        : [0, 'auto'];

  return (
    <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/80 p-4 sm:p-5 shadow-lg">
      {/* Header controls */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3 mb-4">
        <div className="flex items-center gap-2">
          <Activity className="w-5 h-5 text-sky-500" />
          <h2 className="text-lg font-bold text-slate-900 dark:text-slate-100">水位歷史趨勢圖</h2>
          {history && history.bucket_sec > 0 && (
            <span className="text-xs text-slate-500 dark:text-slate-400">
              （{history.bucket_sec >= 3600 ? `${history.bucket_sec / 3600}小時` : `${history.bucket_sec / 60}分鐘`}平均）
            </span>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {/* Range buttons */}
          <div className="inline-flex rounded-xl bg-slate-100 dark:bg-slate-800 p-1">
            {RANGE_OPTIONS.map((opt) => (
              <button
                key={opt.key}
                type="button"
                onClick={() => onRangeChange(opt.key)}
                className={`px-2.5 py-1 rounded-lg text-xs font-semibold transition cursor-pointer ${
                  range === opt.key
                    ? 'bg-white dark:bg-slate-950 text-sky-600 dark:text-sky-400 shadow-sm'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>

          {/* Unit switch */}
          <div className="inline-flex rounded-xl bg-slate-100 dark:bg-slate-800 p-1">
            <button
              type="button"
              onClick={() => onUnitChange('percent')}
              className={`px-2.5 py-1 rounded-lg text-xs font-semibold transition cursor-pointer ${
                unit === 'percent'
                  ? 'bg-white dark:bg-slate-950 text-sky-600 dark:text-sky-400 shadow-sm'
                  : 'text-slate-600 dark:text-slate-400'
              }`}
            >
              百分比 (%)
            </button>
            <button
              type="button"
              onClick={() => onUnitChange('meter')}
              className={`px-2.5 py-1 rounded-lg text-xs font-semibold transition cursor-pointer ${
                unit === 'meter'
                  ? 'bg-white dark:bg-slate-950 text-sky-600 dark:text-sky-400 shadow-sm'
                  : 'text-slate-600 dark:text-slate-400'
              }`}
            >
              高度 (M)
            </button>
          </div>

          {/* Slot selector when multiple tanks enabled */}
          {availableSlots.length > 1 && (
            <select
              value={selectedSlot}
              onChange={(e) => onSlotChange(e.target.value)}
              className="rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 py-1.5 text-xs font-semibold text-slate-800 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-sky-500"
            >
              <option value="all">全部水塔疊加</option>
              {availableSlots.map((s) => (
                <option key={s.slot} value={String(s.slot)}>
                  {s.short_label} · {s.name}
                </option>
              ))}
            </select>
          )}
        </div>
      </div>

      {/* Chart area */}
      <div className="h-64 sm:h-80 w-full">
        {loading && chartData.length === 0 ? (
          <div className="h-full flex items-center justify-center text-sm text-slate-500">
            載入歷史資料中...
          </div>
        ) : chartData.length === 0 ? (
          <div className="h-full flex items-center justify-center text-sm text-slate-500">
            目前時間區間尚無歷史資料，請稍候或按下「立即掃描」
          </div>
        ) : (
          <ResponsiveContainer width="100%" height="100%">
            <LineChart data={chartData} margin={{ top: 10, right: 16, left: -8, bottom: 0 }}>
              <CartesianGrid strokeDasharray="3 3" stroke={gridStroke} />
              <XAxis
                dataKey="ts"
                type="number"
                domain={['dataMin', 'dataMax']}
                tickFormatter={(v) => formatAxisTick(Number(v), range)}
                stroke={tickColor}
                tick={{ fontSize: 11, fill: tickColor }}
                minTickGap={32}
              />
              <YAxis
                domain={yDomain}
                stroke={tickColor}
                tick={{ fontSize: 11, fill: tickColor }}
                tickFormatter={(v) => (unit === 'percent' ? `${v}%` : `${Number(v).toFixed(1)}M`)}
              />
              <Tooltip
                contentStyle={{
                  backgroundColor: tooltipBg,
                  borderColor: tooltipBorder,
                  borderRadius: '12px',
                  fontSize: '12px',
                }}
                labelFormatter={(label) => formatTooltipTime(Number(label))}
                formatter={(value: unknown, name: string) => {
                  if (value === null || value === undefined) return ['--', name];
                  const num = Number(value);
                  return [unit === 'percent' ? `${num.toFixed(1)}%` : `${num.toFixed(2)} M`, name];
                }}
              />
              {sensors.length > 1 && <Legend wrapperStyle={{ fontSize: '12px' }} />}

              {refHigh !== null && (
                <ReferenceLine
                  y={refHigh}
                  stroke="#f43f5e"
                  strokeDasharray="6 4"
                  label={{
                    value: unit === 'percent' ? `高 ${refHigh}%` : `高 ${refHigh.toFixed(2)}M`,
                    position: 'insideTopRight',
                    fill: '#f43f5e',
                    fontSize: 11,
                  }}
                />
              )}
              {refLow !== null && (
                <ReferenceLine
                  y={refLow}
                  stroke="#f59e0b"
                  strokeDasharray="6 4"
                  label={{
                    value: unit === 'percent' ? `低 ${refLow}%` : `低 ${refLow.toFixed(2)}M`,
                    position: 'insideBottomRight',
                    fill: '#f59e0b',
                    fontSize: 11,
                  }}
                />
              )}

              {sensors.map((s, idx) => (
                <Line
                  key={s.slot}
                  type="monotone"
                  dataKey={`s${s.slot}`}
                  name={`${s.short_label} ${s.name}`}
                  stroke={SERIES_COLORS[idx % SERIES_COLORS.length]}
                  strokeWidth={2.5}
                  dot={chartData.length <= 40 ? { r: 2.5 } : false}
                  activeDot={{ r: 5 }}
                  connectNulls={false}
                  isAnimationActive={false}
                />
              ))}
            </LineChart>
          </ResponsiveContainer>
        )}
      </div>
    </div>
  );
}
