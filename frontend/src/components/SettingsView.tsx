import { FormEvent, useEffect, useState } from 'react';
import {
  ArrowLeft,
  CheckCircle2,
  FlaskConical,
  KeyRound,
  LogOut,
  Save,
  Sliders,
  Trash2,
  Wifi,
} from 'lucide-react';
import { api } from '../api';
import type {
  MockSlotMode,
  MockSlotState,
  SensorConfig,
  SystemSettings,
  TestModbusResult,
} from '../types';
import { statusBadgeClass, statusLabel } from '../utils/format';

type TabKey = 'general' | 'sensors' | 'mock' | 'security';

interface SettingsViewProps {
  onBack: () => void;
  onLogout: () => void;
  onNotify: (msg: string, kind?: 'info' | 'recovered' | 'error') => void;
  onAlarmsCleared: () => void;
}

const inputCls =
  'w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2 text-sm text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-sky-500 tabular-nums';

export function SettingsView({
  onBack,
  onLogout,
  onNotify,
  onAlarmsCleared,
}: SettingsViewProps) {
  const [tab, setTab] = useState<TabKey>('general');
  const [loading, setLoading] = useState(true);
  const [settings, setSettings] = useState<SystemSettings | null>(null);
  const [sensors, setSensors] = useState<SensorConfig[]>([]);
  const [mockSlots, setMockSlots] = useState<MockSlotState[]>([]);
  const [savingGeneral, setSavingGeneral] = useState(false);
  const [savingSlot, setSavingSlot] = useState<number | null>(null);
  const [testSlaveId, setTestSlaveId] = useState(1);
  const [testingModbus, setTestingModbus] = useState(false);
  const [testResult, setTestResult] = useState<TestModbusResult | null>(null);
  const [currentPwd, setCurrentPwd] = useState('');
  const [newPwd, setNewPwd] = useState('');
  const [confirmPwd, setConfirmPwd] = useState('');
  const [changingPwd, setChangingPwd] = useState(false);

  const loadSettings = async () => {
    setLoading(true);
    try {
      const data = await api.getSettings();
      setSettings(data.settings);
      setSensors(data.sensors);
      setMockSlots(data.mock_slots);
    } catch (err) {
      const status = (err as { status?: number }).status;
      if (status === 401) {
        onNotify('設定工作階段已逾時，請重新輸入密碼', 'error');
        onLogout();
        return;
      }
      onNotify(err instanceof Error ? err.message : '載入設定失敗', 'error');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadSettings();
  }, []);

  const handleSaveGeneral = async (e: FormEvent) => {
    e.preventDefault();
    if (!settings) return;
    setSavingGeneral(true);
    try {
      const res = await api.updateSettings(settings);
      setSettings(res.settings);
      setSensors(res.sensors);
      onNotify('系統設定已儲存並套用', 'recovered');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : '儲存失敗', 'error');
    } finally {
      setSavingGeneral(false);
    }
  };

  const handleTestModbus = async () => {
    if (!settings) return;
    setTestingModbus(true);
    setTestResult(null);
    try {
      const res = await api.testModbus({
        host: settings.modbus_host,
        port: settings.modbus_port,
        timeout_sec: settings.modbus_timeout_sec,
        slave_id: testSlaveId,
      });
      setTestResult(res);
      onNotify(res.ok ? 'Modbus 連線測試成功' : `測試失敗：${res.error}`, res.ok ? 'recovered' : 'error');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : '測試請求失敗', 'error');
    } finally {
      setTestingModbus(false);
    }
  };

  const updateLocalSensor = <K extends keyof SensorConfig>(
    slot: number,
    key: K,
    value: SensorConfig[K]
  ) => {
    setSensors((prev) =>
      prev.map((s) => (s.slot === slot ? { ...s, [key]: value } : s))
    );
  };

  const handleSaveSensor = async (sensor: SensorConfig) => {
    setSavingSlot(sensor.slot);
    try {
      const res = await api.updateSensor(sensor.slot, {
        enabled: sensor.enabled,
        name: sensor.name,
        short_label: sensor.short_label,
        slave_id: sensor.slave_id,
        channel: sensor.channel,
        sensor_range_m: sensor.sensor_range_m,
        empty_level_m: sensor.empty_level_m,
        full_level_m: sensor.full_level_m,
        offset_m: sensor.offset_m,
        high_alarm_pct: sensor.high_alarm_pct,
        low_alarm_pct: sensor.low_alarm_pct,
        alarms_enabled: sensor.alarms_enabled,
      });
      setSensors(res.sensors);
      onNotify(`槽位 ${sensor.slot}（${sensor.name}）已儲存`, 'recovered');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : '儲存感測器設定失敗', 'error');
    } finally {
      setSavingSlot(null);
    }
  };

  const handleToggleDriverMode = async (mode: 'mock' | 'modbus') => {
    if (!settings) return;
    try {
      const res = await api.updateSettings({ driver_mode: mode });
      setSettings(res.settings);
      setSensors(res.sensors);
      onNotify(
        mode === 'mock' ? '已切換為模擬測試模式' : '已切換為真實 Modbus TCP 模式',
        'info'
      );
    } catch (err) {
      onNotify(err instanceof Error ? err.message : '切換模式失敗', 'error');
    }
  };

  const pushMockSlots = async (nextSlots: MockSlotState[]) => {
    setMockSlots(nextSlots);
    try {
      await api.updateMockState(nextSlots);
      const refreshed = await api.getSettings();
      setSensors(refreshed.sensors);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : '更新模擬器失敗', 'error');
    }
  };

  const handleMockModeChange = (slot: number, mode: MockSlotMode) => {
    const next = mockSlots.map((m) =>
      m.slot === slot ? { ...m, mode, manual_ma: null } : m
    );
    void pushMockSlots(next);
  };

  const handleMockPctChange = (slot: number, pct: number) => {
    setMockSlots((prev) =>
      prev.map((m) =>
        m.slot === slot ? { ...m, mode: 'manual', manual_pct: pct, manual_ma: null } : m
      )
    );
  };

  const handleMockPctCommit = (slot: number, pct: number) => {
    const next = mockSlots.map((m) =>
      m.slot === slot ? { ...m, mode: 'manual' as MockSlotMode, manual_pct: pct, manual_ma: null } : m
    );
    void pushMockSlots(next);
  };

  const handleChangePassword = async (e: FormEvent) => {
    e.preventDefault();
    if (newPwd !== confirmPwd) {
      onNotify('兩次輸入的新密碼不一致', 'error');
      return;
    }
    setChangingPwd(true);
    try {
      await api.changePassword(currentPwd, newPwd);
      setCurrentPwd('');
      setNewPwd('');
      setConfirmPwd('');
      onNotify('管理員密碼已更新', 'recovered');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : '密碼更新失敗', 'error');
    } finally {
      setChangingPwd(false);
    }
  };

  const handleClearAlarms = async () => {
    if (!window.confirm('確定要清除所有歷史警報紀錄嗎？此動作無法復原。')) return;
    try {
      const res = await api.clearAlarms();
      onAlarmsCleared();
      onNotify(`已清除 ${res.deleted} 筆警報紀錄`, 'info');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : '清除失敗', 'error');
    }
  };

  const tabs: Array<{ key: TabKey; label: string; icon: typeof Sliders }> = [
    { key: 'general', label: '掃描與連線', icon: Wifi },
    { key: 'sensors', label: '感測器管理 (1–4)', icon: Sliders },
    { key: 'mock', label: '模擬測試控制台', icon: FlaskConical },
    { key: 'security', label: '安全與密碼', icon: KeyRound },
  ];

  return (
    <div className="space-y-5">
      {/* Top bar */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <button
          type="button"
          onClick={onBack}
          className="inline-flex items-center gap-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3.5 py-2 text-sm font-semibold text-slate-800 dark:text-slate-100 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
        >
          <ArrowLeft className="w-4 h-4" />
          返回監測畫面
        </button>

        <button
          type="button"
          onClick={onLogout}
          className="inline-flex items-center gap-2 rounded-xl border border-rose-500/40 bg-rose-500/10 px-3.5 py-2 text-sm font-semibold text-rose-600 dark:text-rose-300 hover:bg-rose-500/20 cursor-pointer"
        >
          <LogOut className="w-4 h-4" />
          鎖定並登出
        </button>
      </div>

      {/* Tab strip */}
      <div className="flex overflow-x-auto gap-2 pb-1">
        {tabs.map((t) => {
          const Icon = t.icon;
          const active = tab === t.key;
          return (
            <button
              key={t.key}
              type="button"
              onClick={() => setTab(t.key)}
              className={`inline-flex items-center gap-2 whitespace-nowrap rounded-xl px-4 py-2.5 text-sm font-semibold transition cursor-pointer ${
                active
                  ? 'bg-sky-600 text-white shadow-sm shadow-sky-600/30'
                  : 'bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800'
              }`}
            >
              <Icon className="w-4 h-4" />
              {t.label}
            </button>
          );
        })}
      </div>

      {loading || !settings ? (
        <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-10 text-center text-sm text-slate-500">
          載入設定中...
        </div>
      ) : (
        <>
          {/* Tab 1: General & Modbus */}
          {tab === 'general' && (
            <form onSubmit={(e) => void handleSaveGeneral(e)} className="space-y-5">
              <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/80 p-5 shadow-lg space-y-5">
                <h3 className="text-base font-bold text-slate-900 dark:text-slate-100">
                  掃描排程與警報參數
                </h3>
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
                  <div>
                    <label className="block text-xs font-semibold text-slate-600 dark:text-slate-400 mb-1.5">
                      掃描模式
                    </label>
                    <select
                      value={settings.scan_mode}
                      onChange={(e) =>
                        setSettings({
                          ...settings,
                          scan_mode: e.target.value as 'auto' | 'manual',
                        })
                      }
                      className={inputCls}
                    >
                      <option value="auto">自動模式（依間隔週期掃描）</option>
                      <option value="manual">手動模式（由主畫面按鈕掃描）</option>
                    </select>
                  </div>

                  <div>
                    <label className="block text-xs font-semibold text-slate-600 dark:text-slate-400 mb-1.5">
                      自動掃描間隔（秒，5–3600）
                    </label>
                    <input
                      type="number"
                      min={5}
                      max={3600}
                      value={settings.scan_interval_sec}
                      onChange={(e) =>
                        setSettings({
                          ...settings,
                          scan_interval_sec: Number(e.target.value),
                        })
                      }
                      className={inputCls}
                    />
                  </div>

                  <div>
                    <label className="block text-xs font-semibold text-slate-600 dark:text-slate-400 mb-1.5">
                      歷史資料保留天數（預設 90）
                    </label>
                    <input
                      type="number"
                      min={1}
                      max={3650}
                      value={settings.retention_days}
                      onChange={(e) =>
                        setSettings({
                          ...settings,
                          retention_days: Number(e.target.value),
                        })
                      }
                      className={inputCls}
                    />
                  </div>

                  <div>
                    <label className="block text-xs font-semibold text-slate-600 dark:text-slate-400 mb-1.5">
                      警報遲滯防抖區間（%）
                    </label>
                    <input
                      type="number"
                      step="0.5"
                      min={0}
                      max={30}
                      value={settings.hysteresis_pct}
                      onChange={(e) =>
                        setSettings({
                          ...settings,
                          hysteresis_pct: Number(e.target.value),
                        })
                      }
                      className={inputCls}
                    />
                  </div>

                  <div>
                    <label className="block text-xs font-semibold text-slate-600 dark:text-slate-400 mb-1.5">
                      斷線判定電流門檻（mA，預設 3.5）
                    </label>
                    <input
                      type="number"
                      step="0.1"
                      min={0.5}
                      max={4.5}
                      value={settings.fault_ma_threshold}
                      onChange={(e) =>
                        setSettings({
                          ...settings,
                          fault_ma_threshold: Number(e.target.value),
                        })
                      }
                      className={inputCls}
                    />
                  </div>
                </div>
              </div>

              <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/80 p-5 shadow-lg space-y-5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h3 className="text-base font-bold text-slate-900 dark:text-slate-100">
                      LORA-ETH Gateway Modbus TCP 連線
                    </h3>
                    <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                      Gateway 同時僅支援 1 路 Modbus TCP Client，統一由後端單一連線輪詢。
                    </p>
                  </div>
                  <span
                    className={`rounded-full px-3 py-1 text-xs font-semibold ${
                      settings.driver_mode === 'mock'
                        ? 'bg-amber-500/15 text-amber-600 dark:text-amber-300'
                        : 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-300'
                    }`}
                  >
                    目前來源：{settings.driver_mode === 'mock' ? '模擬測試模式' : '真實 Modbus TCP'}
                  </span>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                  <div>
                    <label className="block text-xs font-semibold text-slate-600 dark:text-slate-400 mb-1.5">
                      Gateway IP / 主機位址
                    </label>
                    <input
                      type="text"
                      value={settings.modbus_host}
                      onChange={(e) =>
                        setSettings({ ...settings, modbus_host: e.target.value })
                      }
                      className={inputCls}
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-slate-600 dark:text-slate-400 mb-1.5">
                      Modbus TCP Port（預設 506）
                    </label>
                    <input
                      type="number"
                      min={1}
                      max={65535}
                      value={settings.modbus_port}
                      onChange={(e) =>
                        setSettings({
                          ...settings,
                          modbus_port: Number(e.target.value),
                        })
                      }
                      className={inputCls}
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-slate-600 dark:text-slate-400 mb-1.5">
                      連線逾時（秒）
                    </label>
                    <input
                      type="number"
                      step="0.5"
                      min={0.5}
                      max={30}
                      value={settings.modbus_timeout_sec}
                      onChange={(e) =>
                        setSettings({
                          ...settings,
                          modbus_timeout_sec: Number(e.target.value),
                        })
                      }
                      className={inputCls}
                    />
                  </div>
                </div>

                {/* Test connection box */}
                <div className="rounded-xl bg-slate-100 dark:bg-slate-800/70 p-4 space-y-3">
                  <div className="flex flex-wrap items-end gap-3">
                    <div className="w-32">
                      <label className="block text-xs font-semibold text-slate-600 dark:text-slate-400 mb-1">
                        測試站號 (ID)
                      </label>
                      <input
                        type="number"
                        min={1}
                        max={255}
                        value={testSlaveId}
                        onChange={(e) => setTestSlaveId(Number(e.target.value))}
                        className={inputCls}
                      />
                    </div>
                    <button
                      type="button"
                      onClick={() => void handleTestModbus()}
                      disabled={testingModbus}
                      className="rounded-xl border border-sky-500/40 bg-sky-500/15 hover:bg-sky-500/25 px-4 py-2 text-sm font-semibold text-sky-700 dark:text-sky-300 cursor-pointer disabled:opacity-50"
                    >
                      {testingModbus ? '測試連線中...' : '測試讀取 FC04 (AI0–AI3)'}
                    </button>
                  </div>

                  {testResult && (
                    <div
                      className={`rounded-xl border p-3 text-xs ${
                        testResult.ok
                          ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                          : 'border-rose-500/40 bg-rose-500/10 text-rose-700 dark:text-rose-300'
                      }`}
                    >
                      {testResult.ok && testResult.channels ? (
                        <div className="space-y-1.5">
                          <div className="font-semibold flex items-center gap-1.5">
                            <CheckCircle2 className="w-4 h-4" />
                            成功讀取 {testResult.host}:{testResult.port}（站號 {testResult.slave_id}）
                          </div>
                          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 tabular-nums">
                            {testResult.channels.map((ch) => (
                              <div
                                key={ch.channel}
                                className="rounded-lg bg-white/60 dark:bg-slate-900/60 px-2.5 py-1.5"
                              >
                                <div className="font-semibold">AI{ch.channel}</div>
                                <div>ADC: {ch.raw_adc}</div>
                                <div>{ch.current_ma.toFixed(2)} mA</div>
                              </div>
                            ))}
                          </div>
                        </div>
                      ) : (
                        <div>失敗：{testResult.error}</div>
                      )}
                    </div>
                  )}
                </div>

                <div className="flex justify-end">
                  <button
                    type="submit"
                    disabled={savingGeneral}
                    className="inline-flex items-center gap-2 rounded-xl bg-sky-600 hover:bg-sky-500 disabled:opacity-50 px-5 py-2.5 text-sm font-semibold text-white cursor-pointer"
                  >
                    <Save className="w-4 h-4" />
                    {savingGeneral ? '儲存中...' : '儲存系統設定'}
                  </button>
                </div>
              </div>
            </form>
          )}

          {/* Tab 2: Sensors 1-4 */}
          {tab === 'sensors' && (
            <div className="space-y-4">
              {sensors.map((sensor) => (
                <div
                  key={sensor.slot}
                  className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/80 p-5 shadow-lg space-y-4"
                >
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div className="flex items-center gap-3">
                      <label className="inline-flex items-center gap-2 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={sensor.enabled}
                          onChange={(e) =>
                            updateLocalSensor(sensor.slot, 'enabled', e.target.checked)
                          }
                          className="w-4 h-4 accent-sky-600 rounded"
                        />
                        <span className="font-bold text-slate-900 dark:text-slate-100">
                          槽位 {sensor.slot}
                        </span>
                      </label>
                      {sensor.latest && (
                        <span
                          className={`rounded-full border px-2.5 py-0.5 text-xs font-semibold ${statusBadgeClass(
                            sensor.latest.status
                          )}`}
                        >
                          {statusLabel(sensor.latest.status)}
                        </span>
                      )}
                    </div>

                    {sensor.latest && (
                      <div className="text-xs text-slate-500 dark:text-slate-400 tabular-nums">
                        即時訊號：ADC {sensor.latest.raw_adc ?? '--'} ·{' '}
                        {sensor.latest.current_ma !== null
                          ? `${sensor.latest.current_ma.toFixed(2)} mA`
                          : '--'}{' '}
                        ·{' '}
                        {sensor.latest.level_m !== null
                          ? `${sensor.latest.level_m.toFixed(2)} M`
                          : '--'}{' '}
                        (
                        {sensor.latest.percent !== null
                          ? `${sensor.latest.percent.toFixed(1)}%`
                          : '--'}
                        )
                      </div>
                    )}
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
                    <div>
                      <label className="block text-xs font-semibold text-slate-600 dark:text-slate-400 mb-1">
                        Web 顯示名稱
                      </label>
                      <input
                        type="text"
                        value={sensor.name}
                        onChange={(e) =>
                          updateLocalSensor(sensor.slot, 'name', e.target.value)
                        }
                        className={inputCls}
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-semibold text-slate-600 dark:text-slate-400 mb-1">
                        T-Display 短標籤（ASCII）
                      </label>
                      <input
                        type="text"
                        maxLength={10}
                        value={sensor.short_label}
                        onChange={(e) =>
                          updateLocalSensor(sensor.slot, 'short_label', e.target.value)
                        }
                        className={inputCls}
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-semibold text-slate-600 dark:text-slate-400 mb-1">
                        Modbus 站號 (Slave ID)
                      </label>
                      <input
                        type="number"
                        min={1}
                        max={255}
                        value={sensor.slave_id}
                        onChange={(e) =>
                          updateLocalSensor(sensor.slot, 'slave_id', Number(e.target.value))
                        }
                        className={inputCls}
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-semibold text-slate-600 dark:text-slate-400 mb-1">
                        類比通道 (AI0–AI3)
                      </label>
                      <select
                        value={sensor.channel}
                        onChange={(e) =>
                          updateLocalSensor(sensor.slot, 'channel', Number(e.target.value))
                        }
                        className={inputCls}
                      >
                        <option value={0}>AI0 (30001 / 0x00)</option>
                        <option value={1}>AI1 (30002 / 0x01)</option>
                        <option value={2}>AI2 (30003 / 0x02)</option>
                        <option value={3}>AI3 (30004 / 0x03)</option>
                      </select>
                    </div>

                    <div>
                      <label className="block text-xs font-semibold text-slate-600 dark:text-slate-400 mb-1">
                        感測器量程 (M，預設 3.0)
                      </label>
                      <input
                        type="number"
                        step="0.1"
                        min="0.2"
                        max="50"
                        value={sensor.sensor_range_m}
                        onChange={(e) =>
                          updateLocalSensor(
                            sensor.slot,
                            'sensor_range_m',
                            Number(e.target.value)
                          )
                        }
                        className={inputCls}
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-semibold text-slate-600 dark:text-slate-400 mb-1">
                        空水高度 0% (M)
                      </label>
                      <input
                        type="number"
                        step="0.05"
                        min="0"
                        max="50"
                        value={sensor.empty_level_m}
                        onChange={(e) =>
                          updateLocalSensor(
                            sensor.slot,
                            'empty_level_m',
                            Number(e.target.value)
                          )
                        }
                        className={inputCls}
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-semibold text-slate-600 dark:text-slate-400 mb-1">
                        滿水高度 100% (M)
                      </label>
                      <input
                        type="number"
                        step="0.05"
                        min="0.1"
                        max="50"
                        value={sensor.full_level_m}
                        onChange={(e) =>
                          updateLocalSensor(
                            sensor.slot,
                            'full_level_m',
                            Number(e.target.value)
                          )
                        }
                        className={inputCls}
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-semibold text-slate-600 dark:text-slate-400 mb-1">
                        微調偏移量 Offset (M)
                      </label>
                      <input
                        type="number"
                        step="0.01"
                        min="-10"
                        max="10"
                        value={sensor.offset_m}
                        onChange={(e) =>
                          updateLocalSensor(sensor.slot, 'offset_m', Number(e.target.value))
                        }
                        className={inputCls}
                      />
                    </div>

                    <div>
                      <label className="block text-xs font-semibold text-slate-600 dark:text-slate-400 mb-1">
                        高水位警報 (%)
                      </label>
                      <input
                        type="number"
                        step="1"
                        min="1"
                        max="100"
                        value={sensor.high_alarm_pct}
                        onChange={(e) =>
                          updateLocalSensor(
                            sensor.slot,
                            'high_alarm_pct',
                            Number(e.target.value)
                          )
                        }
                        className={inputCls}
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-semibold text-slate-600 dark:text-slate-400 mb-1">
                        低水位警報 (%)
                      </label>
                      <input
                        type="number"
                        step="1"
                        min="0"
                        max="99"
                        value={sensor.low_alarm_pct}
                        onChange={(e) =>
                          updateLocalSensor(
                            sensor.slot,
                            'low_alarm_pct',
                            Number(e.target.value)
                          )
                        }
                        className={inputCls}
                      />
                    </div>
                    <div className="flex items-end pb-2">
                      <label className="inline-flex items-center gap-2 cursor-pointer text-sm text-slate-700 dark:text-slate-300">
                        <input
                          type="checkbox"
                          checked={sensor.alarms_enabled}
                          onChange={(e) =>
                            updateLocalSensor(
                              sensor.slot,
                              'alarms_enabled',
                              e.target.checked
                            )
                          }
                          className="w-4 h-4 accent-sky-600 rounded"
                        />
                        啟用高低水位警報
                      </label>
                    </div>
                    <div className="flex items-end justify-end">
                      <button
                        type="button"
                        onClick={() => void handleSaveSensor(sensor)}
                        disabled={savingSlot === sensor.slot}
                        className="inline-flex items-center gap-2 rounded-xl bg-sky-600 hover:bg-sky-500 disabled:opacity-50 px-4 py-2 text-sm font-semibold text-white cursor-pointer"
                      >
                        <Save className="w-4 h-4" />
                        {savingSlot === sensor.slot ? '儲存中...' : '儲存此槽'}
                      </button>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}

          {/* Tab 3: Simulator Console */}
          {tab === 'mock' && (
            <div className="space-y-4">
              <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/80 p-5 shadow-lg">
                <div className="flex flex-wrap items-center justify-between gap-4">
                  <div>
                    <h3 className="text-base font-bold text-slate-900 dark:text-slate-100">
                      資料來源切換（模擬 / 真實硬體）
                    </h3>
                    <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                      硬體採購期間請保持「模擬模式」；設備安裝完成並於「掃描與連線」測試成功後，再一鍵切換至真實 Modbus TCP。
                    </p>
                  </div>

                  <div className="inline-flex rounded-xl bg-slate-100 dark:bg-slate-800 p-1">
                    <button
                      type="button"
                      onClick={() => void handleToggleDriverMode('mock')}
                      className={`px-4 py-2 rounded-lg text-sm font-semibold transition cursor-pointer ${
                        settings.driver_mode === 'mock'
                          ? 'bg-amber-500 text-slate-950 shadow-sm'
                          : 'text-slate-600 dark:text-slate-300'
                      }`}
                    >
                      模擬模式
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleToggleDriverMode('modbus')}
                      className={`px-4 py-2 rounded-lg text-sm font-semibold transition cursor-pointer ${
                        settings.driver_mode === 'modbus'
                          ? 'bg-emerald-600 text-white shadow-sm'
                          : 'text-slate-600 dark:text-slate-300'
                      }`}
                    >
                      真實 Modbus TCP
                    </button>
                  </div>
                </div>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                {sensors.map((sensor) => {
                  const mock = mockSlots.find((m) => m.slot === sensor.slot);
                  if (!mock) return null;
                  return (
                    <div
                      key={sensor.slot}
                      className={`rounded-2xl border p-4 space-y-3 ${
                        sensor.enabled
                          ? 'border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/80 shadow-md'
                          : 'border-dashed border-slate-300 dark:border-slate-800 bg-slate-50/50 dark:bg-slate-900/30 opacity-65'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="font-bold text-slate-900 dark:text-slate-100">
                          {sensor.short_label} · {sensor.name}
                          {!sensor.enabled && (
                            <span className="ml-2 text-xs font-normal text-slate-500">
                              （未啟用）
                            </span>
                          )}
                        </div>
                        {sensor.latest && (
                          <span className="text-xs font-semibold tabular-nums text-sky-600 dark:text-sky-400">
                            {sensor.latest.percent !== null
                              ? `${sensor.latest.percent.toFixed(1)}%`
                              : statusLabel(sensor.latest.status)}
                          </span>
                        )}
                      </div>

                      <div className="grid grid-cols-2 sm:grid-cols-4 gap-1.5">
                        {(
                          [
                            ['wave', '自動波動'],
                            ['manual', '手動拉桿'],
                            ['wire_break', '模擬斷線'],
                            ['comm_timeout', '模擬逾時'],
                          ] as Array<[MockSlotMode, string]>
                        ).map(([modeKey, label]) => (
                          <button
                            key={modeKey}
                            type="button"
                            onClick={() => handleMockModeChange(sensor.slot, modeKey)}
                            className={`rounded-lg px-2 py-1.5 text-xs font-semibold border transition cursor-pointer ${
                              mock.mode === modeKey
                                ? modeKey === 'wire_break' || modeKey === 'comm_timeout'
                                  ? 'bg-rose-600 border-rose-500 text-white'
                                  : 'bg-sky-600 border-sky-500 text-white'
                                : 'border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
                            }`}
                          >
                            {label}
                          </button>
                        ))}
                      </div>

                      <div className="space-y-1.5">
                        <div className="flex justify-between text-xs text-slate-600 dark:text-slate-400 tabular-nums">
                          <span>目標模擬水位</span>
                          <span className="font-semibold text-slate-900 dark:text-slate-100">
                            {mock.manual_pct.toFixed(0)}%
                          </span>
                        </div>
                        <input
                          type="range"
                          min={0}
                          max={100}
                          step={1}
                          value={mock.manual_pct}
                          onChange={(e) =>
                            handleMockPctChange(sensor.slot, Number(e.target.value))
                          }
                          onMouseUp={(e) =>
                            handleMockPctCommit(
                              sensor.slot,
                              Number((e.target as HTMLInputElement).value)
                            )
                          }
                          onTouchEnd={(e) =>
                            handleMockPctCommit(
                              sensor.slot,
                              Number((e.target as HTMLInputElement).value)
                            )
                          }
                          className="tank-slider w-full bg-slate-200 dark:bg-slate-700"
                        />
                        <div className="flex justify-between text-[11px] text-slate-400 tabular-nums">
                          <button
                            type="button"
                            onClick={() => handleMockPctCommit(sensor.slot, 10)}
                            className="hover:text-amber-500 cursor-pointer"
                          >
                            10% (低警報)
                          </button>
                          <button
                            type="button"
                            onClick={() => handleMockPctCommit(sensor.slot, 55)}
                            className="hover:text-sky-500 cursor-pointer"
                          >
                            55% (正常)
                          </button>
                          <button
                            type="button"
                            onClick={() => handleMockPctCommit(sensor.slot, 95)}
                            className="hover:text-rose-500 cursor-pointer"
                          >
                            95% (高警報)
                          </button>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* Tab 4: Security */}
          {tab === 'security' && (
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
              <form
                onSubmit={(e) => void handleChangePassword(e)}
                className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/80 p-5 shadow-lg space-y-4"
              >
                <h3 className="text-base font-bold text-slate-900 dark:text-slate-100">
                  變更管理員密碼
                </h3>
                <div>
                  <label className="block text-xs font-semibold text-slate-600 dark:text-slate-400 mb-1">
                    目前密碼
                  </label>
                  <input
                    type="password"
                    required
                    value={currentPwd}
                    onChange={(e) => setCurrentPwd(e.target.value)}
                    className={inputCls}
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-600 dark:text-slate-400 mb-1">
                    新密碼（至少 4 碼）
                  </label>
                  <input
                    type="password"
                    required
                    minLength={4}
                    value={newPwd}
                    onChange={(e) => setNewPwd(e.target.value)}
                    className={inputCls}
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-600 dark:text-slate-400 mb-1">
                    再次確認新密碼
                  </label>
                  <input
                    type="password"
                    required
                    minLength={4}
                    value={confirmPwd}
                    onChange={(e) => setConfirmPwd(e.target.value)}
                    className={inputCls}
                  />
                </div>
                <button
                  type="submit"
                  disabled={changingPwd}
                  className="inline-flex items-center gap-2 rounded-xl bg-sky-600 hover:bg-sky-500 disabled:opacity-50 px-5 py-2.5 text-sm font-semibold text-white cursor-pointer"
                >
                  <KeyRound className="w-4 h-4" />
                  {changingPwd ? '更新中...' : '更新密碼'}
                </button>
              </form>

              <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/80 p-5 shadow-lg space-y-4">
                <h3 className="text-base font-bold text-slate-900 dark:text-slate-100">
                  維護工具
                </h3>
                <p className="text-sm text-slate-600 dark:text-slate-400">
                  您可以手動清除警報歷史紀錄，或鎖定設定頁返回唯讀監測模式。水位歷史數據會依照設定的保留天數（目前 {settings.retention_days} 天）自動清理。
                </p>
                <div className="flex flex-wrap gap-3 pt-2">
                  <button
                    type="button"
                    onClick={() => void handleClearAlarms()}
                    className="inline-flex items-center gap-2 rounded-xl border border-rose-500/40 bg-rose-500/10 hover:bg-rose-500/20 px-4 py-2 text-sm font-semibold text-rose-600 dark:text-rose-300 cursor-pointer"
                  >
                    <Trash2 className="w-4 h-4" />
                    清除警報歷史紀錄
                  </button>
                  <button
                    type="button"
                    onClick={onLogout}
                    className="inline-flex items-center gap-2 rounded-xl border border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 px-4 py-2 text-sm font-semibold text-slate-700 dark:text-slate-200 cursor-pointer"
                  >
                    <LogOut className="w-4 h-4" />
                    登出設定頁
                  </button>
                </div>
              </div>
            </div>
          )}
        </>
      )}
    </div>
  );
}
