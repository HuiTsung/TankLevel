import { FormEvent, useEffect, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  Check,
  CheckCircle2,
  Copy,
  FlaskConical,
  KeyRound,
  LogOut,
  RefreshCw,
  Save,
  Shield,
  ShieldCheck,
  Sliders,
  Trash2,
  Unlock,
  Wifi,
} from 'lucide-react';
import { api } from '../api';
import type {
  MockSlotMode,
  MockSlotState,
  SecurityStatusResponse,
  SensorConfig,
  SystemSettings,
  TestModbusResult,
  TotpSetupResponse,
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

const COMMON_WEAK_PASSWORDS = new Set([
  'admin123',
  'admin1234',
  'password',
  'password123',
  '12345678',
  '123456789',
  '1234567890',
  'qwerty123',
  '00000000',
  '11111111',
  'tanklevel',
  'tanklevel123',
]);

function evaluatePasswordStrength(pwd: string) {
  const lenOk = pwd.length >= 8;
  const cats = [
    /[a-z]/.test(pwd),
    /[A-Z]/.test(pwd),
    /\d/.test(pwd),
    /[^a-zA-Z0-9]/.test(pwd),
  ].filter(Boolean).length;
  const catOk = cats >= 2;
  const notWeak = pwd.length > 0 && !COMMON_WEAK_PASSWORDS.has(pwd.trim().toLowerCase());
  let score = 0;
  if (lenOk) score += 1;
  if (pwd.length >= 12) score += 1;
  if (cats >= 2) score += 1;
  if (cats >= 3) score += 1;
  if (!notWeak && pwd.length > 0) score = 0;
  const labels = ['弱', '偏弱', '中等', '強', '非常強'];
  const colors = [
    'bg-rose-500',
    'bg-amber-500',
    'bg-yellow-500',
    'bg-emerald-500',
    'bg-sky-500',
  ];
  return {
    lenOk,
    catOk,
    notWeak,
    valid: lenOk && catOk && notWeak,
    score,
    label: pwd ? labels[score] : '',
    barClass: pwd ? colors[score] : 'bg-slate-300 dark:bg-slate-700',
  };
}

function formatAuditEventLabel(eventType: string): { label: string; cls: string } {
  switch (eventType) {
    case 'login_success':
      return { label: '登入成功', cls: 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-300' };
    case 'login_failed':
      return { label: '登入失敗', cls: 'bg-amber-500/15 text-amber-700 dark:text-amber-300' };
    case 'login_locked':
      return { label: 'IP 鎖定', cls: 'bg-rose-500/15 text-rose-600 dark:text-rose-300' };
    case 'global_locked':
      return { label: '全域鎖定', cls: 'bg-rose-500/20 text-rose-700 dark:text-rose-300' };
    case 'pow_failed':
      return { label: 'PoW 失敗', cls: 'bg-orange-500/15 text-orange-600 dark:text-orange-300' };
    case 'totp_failed':
      return { label: '2FA 失敗', cls: 'bg-amber-500/15 text-amber-700 dark:text-amber-300' };
    case 'totp_enabled':
      return { label: '啟用 2FA', cls: 'bg-sky-500/15 text-sky-600 dark:text-sky-300' };
    case 'totp_disabled':
      return { label: '停用 2FA', cls: 'bg-slate-500/15 text-slate-600 dark:text-slate-300' };
    case 'password_changed':
      return { label: '變更密碼', cls: 'bg-sky-500/15 text-sky-600 dark:text-sky-300' };
    case 'password_change_failed':
      return { label: '改密失敗', cls: 'bg-amber-500/15 text-amber-700 dark:text-amber-300' };
    case 'sessions_revoked':
      return { label: '強制登出', cls: 'bg-indigo-500/15 text-indigo-600 dark:text-indigo-300' };
    case 'lockouts_cleared':
      return { label: '解除鎖定', cls: 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-300' };
    default:
      return { label: eventType, cls: 'bg-slate-500/15 text-slate-600 dark:text-slate-300' };
  }
}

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
  const [security, setSecurity] = useState<SecurityStatusResponse | null>(null);
  const [loadingSecurity, setLoadingSecurity] = useState(false);
  const [totpSetup, setTotpSetup] = useState<TotpSetupResponse | null>(null);
  const [totpPwd, setTotpPwd] = useState('');
  const [totpCode, setTotpCode] = useState('');
  const [busyTotp, setBusyTotp] = useState(false);
  const [copiedField, setCopiedField] = useState<'secret' | 'uri' | null>(null);

  const loadSecurity = async () => {
    setLoadingSecurity(true);
    try {
      const sec = await api.getSecurityStatus();
      setSecurity(sec);
    } catch {
      // ignore non-critical security refresh errors
    } finally {
      setLoadingSecurity(false);
    }
  };

  const loadSettings = async () => {
    setLoading(true);
    try {
      const [data, sec] = await Promise.all([
        api.getSettings(),
        api.getSecurityStatus().catch(() => null),
      ]);
      setSettings(data.settings);
      setSensors(data.sensors);
      setMockSlots(data.mock_slots);
      if (sec) setSecurity(sec);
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
    const strength = evaluatePasswordStrength(newPwd);
    if (!strength.valid) {
      onNotify('新密碼未達強度要求（至少 8 碼、含 2 種字元類型且不可為常見弱密碼）', 'error');
      return;
    }
    setChangingPwd(true);
    try {
      const res = await api.changePassword(currentPwd, newPwd);
      setCurrentPwd('');
      setNewPwd('');
      setConfirmPwd('');
      onNotify(res.message || '管理員密碼已更新', 'recovered');
      await loadSecurity();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : '密碼更新失敗', 'error');
    } finally {
      setChangingPwd(false);
    }
  };

  const handleSetupTotp = async () => {
    setBusyTotp(true);
    try {
      const data = await api.setupTotp();
      setTotpSetup(data);
      setTotpPwd('');
      setTotpCode('');
      onNotify('已產生雙重驗證金鑰，請加入驗證器 App 後確認啟用', 'info');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : '產生金鑰失敗', 'error');
    } finally {
      setBusyTotp(false);
    }
  };

  const handleEnableTotp = async (e: FormEvent) => {
    e.preventDefault();
    setBusyTotp(true);
    try {
      const res = await api.enableTotp(totpPwd, totpCode.trim());
      setTotpSetup(null);
      setTotpPwd('');
      setTotpCode('');
      onNotify(res.message, 'recovered');
      await loadSecurity();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : '啟用雙重驗證失敗', 'error');
    } finally {
      setBusyTotp(false);
    }
  };

  const handleDisableTotp = async (e: FormEvent) => {
    e.preventDefault();
    setBusyTotp(true);
    try {
      const res = await api.disableTotp(totpPwd, totpCode.trim());
      setTotpPwd('');
      setTotpCode('');
      onNotify(res.message, 'info');
      await loadSecurity();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : '停用雙重驗證失敗', 'error');
    } finally {
      setBusyTotp(false);
    }
  };

  const handleRevokeSessions = async () => {
    if (!window.confirm('確定要強制登出所有其他裝置嗎？目前這台裝置會維持登入。')) return;
    try {
      const res = await api.revokeSessions();
      onNotify(res.message, 'info');
      await loadSecurity();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : '操作失敗', 'error');
    }
  };

  const handleClearLockouts = async () => {
    try {
      const res = await api.clearLockouts();
      onNotify(`已解除 ${res.cleared} 筆鎖定狀態`, 'recovered');
      await loadSecurity();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : '解除鎖定失敗', 'error');
    }
  };

  const handleCopy = async (text: string, field: 'secret' | 'uri') => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedField(field);
      window.setTimeout(() => setCopiedField((prev) => (prev === field ? null : prev)), 2000);
    } catch {
      onNotify('瀏覽器不允許自動複製，請手動選取複製', 'error');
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

      {security?.is_default_password && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-amber-500/40 bg-amber-500/15 px-4 py-3 text-sm text-amber-800 dark:text-amber-200">
          <div className="flex items-center gap-2 font-medium">
            <AlertTriangle className="w-4 h-4 shrink-0" />
            <span>
              目前仍在使用預設密碼 <code className="font-mono font-bold">admin123</code>，對外網開放前請立即更換為高強度密碼！
            </span>
          </div>
          {tab !== 'security' && (
            <button
              type="button"
              onClick={() => setTab('security')}
              className="rounded-xl bg-amber-600 hover:bg-amber-500 px-3 py-1.5 text-xs font-semibold text-white cursor-pointer"
            >
              前往設定密碼
            </button>
          )}
        </div>
      )}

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
          {tab === 'security' && (() => {
            const strength = evaluatePasswordStrength(newPwd);
            const formattedSecret = totpSetup?.secret
              ? totpSetup.secret.replace(/(.{4})/g, '$1 ').trim()
              : '';
            return (
              <div className="space-y-5">
                {/* Security Overview */}
                <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/80 p-5 shadow-lg space-y-4">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div className="flex items-center gap-2">
                      <ShieldCheck className="w-5 h-5 text-emerald-500" />
                      <h3 className="text-base font-bold text-slate-900 dark:text-slate-100">
                        防算力破解保護狀態
                      </h3>
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        onClick={() => void loadSecurity()}
                        disabled={loadingSecurity}
                        className="inline-flex items-center gap-1.5 rounded-xl border border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 px-3 py-1.5 text-xs font-semibold text-slate-700 dark:text-slate-200 cursor-pointer disabled:opacity-50"
                      >
                        <RefreshCw className={`w-3.5 h-3.5 ${loadingSecurity ? 'animate-spin' : ''}`} />
                        重新整理
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleRevokeSessions()}
                        className="inline-flex items-center gap-1.5 rounded-xl border border-indigo-500/40 bg-indigo-500/10 hover:bg-indigo-500/20 px-3 py-1.5 text-xs font-semibold text-indigo-600 dark:text-indigo-300 cursor-pointer"
                      >
                        <LogOut className="w-3.5 h-3.5" />
                        登出所有其他裝置
                      </button>
                    </div>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 text-xs">
                    <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60 p-3">
                      <div className="text-slate-500 dark:text-slate-400 mb-1">密碼雜湊演算法</div>
                      <div className="font-semibold text-slate-900 dark:text-slate-100 break-all">
                        {security?.hash_scheme ?? '載入中...'}
                      </div>
                    </div>
                    <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60 p-3">
                      <div className="text-slate-500 dark:text-slate-400 mb-1">動態 PoW 運算挑戰</div>
                      <div className="font-semibold text-emerald-600 dark:text-emerald-400">
                        {security?.pow_enabled
                          ? `已啟用（基礎難度 ${security.pow_base_difficulty} bits）`
                          : '已停用'}
                      </div>
                    </div>
                    <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60 p-3">
                      <div className="text-slate-500 dark:text-slate-400 mb-1">持久化遞增鎖定</div>
                      <div className="font-semibold text-emerald-600 dark:text-emerald-400">
                        5分 → 15分 → 1小時 → 24小時
                      </div>
                    </div>
                    <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60 p-3">
                      <div className="text-slate-500 dark:text-slate-400 mb-1">雙重驗證 (TOTP 2FA)</div>
                      <div
                        className={`font-semibold ${
                          security?.totp_enabled
                            ? 'text-emerald-600 dark:text-emerald-400'
                            : 'text-amber-600 dark:text-amber-400'
                        }`}
                      >
                        {security?.totp_enabled ? '已啟用' : '尚未啟用（建議開啟）'}
                      </div>
                    </div>
                  </div>

                  {security && security.active_lockouts.length > 0 && (
                    <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 p-3.5 space-y-2">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="text-xs font-bold text-rose-700 dark:text-rose-300">
                          目前作用中的鎖定（{security.active_lockouts.length}）
                        </span>
                        <button
                          type="button"
                          onClick={() => void handleClearLockouts()}
                          className="inline-flex items-center gap-1 rounded-lg bg-rose-600 hover:bg-rose-500 px-2.5 py-1 text-xs font-semibold text-white cursor-pointer"
                        >
                          <Unlock className="w-3.5 h-3.5" />
                          全部解除鎖定
                        </button>
                      </div>
                      <div className="space-y-1">
                        {security.active_lockouts.map((lock, idx) => (
                          <div
                            key={`${lock.scope}-${lock.target}-${idx}`}
                            className="flex flex-wrap items-center justify-between gap-2 text-xs text-rose-700 dark:text-rose-200 tabular-nums"
                          >
                            <span className="font-mono">
                              {lock.scope === 'global' ? '[全域外網] ' : '[IP] '}
                              {lock.target}
                            </span>
                            <span>
                              第 {lock.strike_count} 次鎖定 · 剩餘 {lock.retry_after_sec} 秒
                            </span>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </div>

                <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
                  {/* Change Password */}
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
                        autoComplete="current-password"
                        value={currentPwd}
                        onChange={(e) => setCurrentPwd(e.target.value)}
                        className={inputCls}
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-semibold text-slate-600 dark:text-slate-400 mb-1">
                        新密碼（至少 8 碼且含至少 2 種字元類型）
                      </label>
                      <input
                        type="password"
                        required
                        minLength={8}
                        autoComplete="new-password"
                        value={newPwd}
                        onChange={(e) => setNewPwd(e.target.value)}
                        className={inputCls}
                      />
                      {newPwd && (
                        <div className="mt-2 space-y-1.5">
                          <div className="flex items-center gap-2">
                            <div className="h-1.5 flex-1 rounded-full bg-slate-200 dark:bg-slate-800 overflow-hidden">
                              <div
                                className={`h-full transition-all ${strength.barClass}`}
                                style={{ width: `${Math.min(100, (strength.score + 1) * 20)}%` }}
                              />
                            </div>
                            <span className="text-[11px] font-semibold text-slate-600 dark:text-slate-300">
                              {strength.label}
                            </span>
                          </div>
                          <div className="flex flex-wrap gap-x-3 gap-y-1 text-[11px]">
                            <span className={strength.lenOk ? 'text-emerald-600 dark:text-emerald-400' : 'text-slate-400'}>
                              {strength.lenOk ? '✓' : '○'} 至少 8 個字元
                            </span>
                            <span className={strength.catOk ? 'text-emerald-600 dark:text-emerald-400' : 'text-slate-400'}>
                              {strength.catOk ? '✓' : '○'} 至少 2 種字元類型
                            </span>
                            <span className={strength.notWeak ? 'text-emerald-600 dark:text-emerald-400' : 'text-rose-500'}>
                              {strength.notWeak ? '✓' : '✗'} 非高風險常見弱密碼
                            </span>
                          </div>
                        </div>
                      )}
                    </div>
                    <div>
                      <label className="block text-xs font-semibold text-slate-600 dark:text-slate-400 mb-1">
                        再次確認新密碼
                      </label>
                      <input
                        type="password"
                        required
                        minLength={8}
                        autoComplete="new-password"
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

                  {/* TOTP 2FA */}
                  <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/80 p-5 shadow-lg space-y-4">
                    <div className="flex items-center gap-2">
                      <Shield className="w-5 h-5 text-sky-500" />
                      <h3 className="text-base font-bold text-slate-900 dark:text-slate-100">
                        雙重驗證 (TOTP 2FA)
                      </h3>
                    </div>

                    {!security?.totp_enabled ? (
                      !totpSetup ? (
                        <div className="space-y-3">
                          <p className="text-sm text-slate-600 dark:text-slate-400">
                            啟用後，即使攻擊者取得管理員密碼或具備龐大離線算力，仍無法在缺少一次性驗證碼的情況下登入。相容 Apple 密碼、Google Authenticator、Bitwarden 等驗證器 App（金鑰僅於本機顯示，不會傳送至任何外部服務）。
                          </p>
                          <button
                            type="button"
                            disabled={busyTotp}
                            onClick={() => void handleSetupTotp()}
                            className="inline-flex items-center gap-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 px-4 py-2 text-sm font-semibold text-white cursor-pointer"
                          >
                            <ShieldCheck className="w-4 h-4" />
                            建立雙重驗證金鑰
                          </button>
                        </div>
                      ) : (
                        <form onSubmit={(e) => void handleEnableTotp(e)} className="space-y-3">
                          <div className="rounded-xl border border-sky-500/30 bg-sky-500/10 p-3 space-y-2">
                            <div className="text-xs font-semibold text-sky-700 dark:text-sky-300">
                              請在驗證器 App 手動新增金鑰（Type: Time-based / TOTP）：
                            </div>
                            <div className="flex items-center justify-between gap-2 rounded-lg bg-white/80 dark:bg-slate-950 px-3 py-2 font-mono text-sm font-bold tracking-wider text-slate-900 dark:text-slate-100 break-all">
                              <span>{formattedSecret}</span>
                              <button
                                type="button"
                                onClick={() => void handleCopy(totpSetup.secret, 'secret')}
                                className="shrink-0 p-1 rounded-md text-slate-500 hover:text-sky-600 cursor-pointer"
                                title="複製金鑰"
                              >
                                {copiedField === 'secret' ? (
                                  <Check className="w-4 h-4 text-emerald-500" />
                                ) : (
                                  <Copy className="w-4 h-4" />
                                )}
                              </button>
                            </div>
                            <button
                              type="button"
                              onClick={() => void handleCopy(totpSetup.otpauth_uri, 'uri')}
                              className="inline-flex items-center gap-1.5 text-xs font-medium text-sky-700 dark:text-sky-300 hover:underline cursor-pointer"
                            >
                              {copiedField === 'uri' ? (
                                <Check className="w-3.5 h-3.5 text-emerald-500" />
                              ) : (
                                <Copy className="w-3.5 h-3.5" />
                              )}
                              複製 otpauth:// 完整連結
                            </button>
                          </div>

                          <div>
                            <label className="block text-xs font-semibold text-slate-600 dark:text-slate-400 mb-1">
                              目前管理員密碼
                            </label>
                            <input
                              type="password"
                              required
                              value={totpPwd}
                              onChange={(e) => setTotpPwd(e.target.value)}
                              className={inputCls}
                            />
                          </div>
                          <div>
                            <label className="block text-xs font-semibold text-slate-600 dark:text-slate-400 mb-1">
                              驗證器顯示的 6 位數驗證碼
                            </label>
                            <input
                              type="text"
                              inputMode="numeric"
                              required
                              maxLength={8}
                              value={totpCode}
                              onChange={(e) => setTotpCode(e.target.value)}
                              placeholder="例如 123456"
                              className={`${inputCls} font-mono tracking-widest`}
                            />
                          </div>
                          <div className="flex flex-wrap gap-2">
                            <button
                              type="submit"
                              disabled={busyTotp}
                              className="rounded-xl bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 px-4 py-2 text-sm font-semibold text-white cursor-pointer"
                            >
                              {busyTotp ? '驗證中...' : '確認啟用 2FA'}
                            </button>
                            <button
                              type="button"
                              onClick={() => setTotpSetup(null)}
                              className="rounded-xl border border-slate-300 dark:border-slate-700 px-4 py-2 text-sm font-semibold text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                            >
                              取消
                            </button>
                          </div>
                        </form>
                      )
                    ) : (
                      <form onSubmit={(e) => void handleDisableTotp(e)} className="space-y-3">
                        <div className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-xs font-medium text-emerald-700 dark:text-emerald-300">
                          目前已啟用 TOTP 雙重驗證。如需停用，請輸入目前密碼與驗證器 6 位數驗證碼。
                        </div>
                        <div>
                          <label className="block text-xs font-semibold text-slate-600 dark:text-slate-400 mb-1">
                            目前管理員密碼
                          </label>
                          <input
                            type="password"
                            required
                            value={totpPwd}
                            onChange={(e) => setTotpPwd(e.target.value)}
                            className={inputCls}
                          />
                        </div>
                        <div>
                          <label className="block text-xs font-semibold text-slate-600 dark:text-slate-400 mb-1">
                            驗證器 6 位數驗證碼
                          </label>
                          <input
                            type="text"
                            inputMode="numeric"
                            required
                            maxLength={8}
                            value={totpCode}
                            onChange={(e) => setTotpCode(e.target.value)}
                            className={`${inputCls} font-mono tracking-widest`}
                          />
                        </div>
                        <button
                          type="submit"
                          disabled={busyTotp}
                          className="rounded-xl border border-rose-500/40 bg-rose-500/10 hover:bg-rose-500/20 disabled:opacity-50 px-4 py-2 text-sm font-semibold text-rose-600 dark:text-rose-300 cursor-pointer"
                        >
                          {busyTotp ? '處理中...' : '停用雙重驗證'}
                        </button>
                      </form>
                    )}
                  </div>
                </div>

                {/* Recent Auth Audit Logs */}
                <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/80 p-5 shadow-lg space-y-3">
                  <h3 className="text-base font-bold text-slate-900 dark:text-slate-100">
                    近期登入安全稽核紀錄
                  </h3>
                  {!security || security.recent_logs.length === 0 ? (
                    <div className="text-xs text-slate-500 dark:text-slate-400 py-4 text-center">
                      尚無安全稽核紀錄
                    </div>
                  ) : (
                    <div className="overflow-x-auto">
                      <table className="w-full text-left text-xs">
                        <thead className="border-b border-slate-200 dark:border-slate-800 text-slate-500 dark:text-slate-400">
                          <tr>
                            <th className="py-2 pr-3 font-semibold whitespace-nowrap">時間</th>
                            <th className="py-2 pr-3 font-semibold whitespace-nowrap">來源 IP</th>
                            <th className="py-2 pr-3 font-semibold whitespace-nowrap">事件</th>
                            <th className="py-2 font-semibold">說明</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100 dark:divide-slate-800/60">
                          {security.recent_logs.map((log) => {
                            const badge = formatAuditEventLabel(log.event_type);
                            const dt = new Date(log.created_at * 1000).toLocaleString('zh-TW', {
                              hour12: false,
                            });
                            return (
                              <tr key={log.id}>
                                <td className="py-2 pr-3 text-slate-500 dark:text-slate-400 whitespace-nowrap tabular-nums">
                                  {dt}
                                </td>
                                <td className="py-2 pr-3 font-mono text-slate-700 dark:text-slate-300 whitespace-nowrap">
                                  {log.client_ip}
                                </td>
                                <td className="py-2 pr-3 whitespace-nowrap">
                                  <span className={`inline-flex rounded-full px-2 py-0.5 text-[11px] font-semibold ${badge.cls}`}>
                                    {badge.label}
                                  </span>
                                </td>
                                <td className="py-2 text-slate-700 dark:text-slate-300">
                                  {log.detail}
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>

                {/* Maintenance Tools */}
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
            );
          })()}
        </>
      )}
    </div>
  );
}
