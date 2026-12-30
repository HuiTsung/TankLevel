import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Bell,
  BellOff,
  Droplets,
  FlaskConical,
  Lock,
  Moon,
  Settings,
  Sun,
  Volume2,
  VolumeX,
  Wifi,
  WifiOff,
} from 'lucide-react';
import { api } from './api';
import { AlarmBanner, ToastStack, type ToastItem } from './components/AlarmBanner';
import { AlarmHistory } from './components/AlarmHistory';
import { PasswordModal } from './components/PasswordModal';
import { ScanControls } from './components/ScanControls';
import { SettingsView } from './components/SettingsView';
import { TankCard } from './components/TankCard';
import { TrendChart } from './components/TrendChart';
import type { AlarmEvent, HistoryRange, HistoryResponse, StatusPayload } from './types';
import { playAlarmBeep } from './utils/audio';

export default function App() {
  const [isDark, setIsDark] = useState<boolean>(() => {
    const saved = localStorage.getItem('tanklevel_theme');
    return saved ? saved === 'dark' : true;
  });
  const [soundEnabled, setSoundEnabled] = useState<boolean>(() => {
    const saved = localStorage.getItem('tanklevel_sound');
    return saved ? saved === 'true' : true;
  });
  const [notifSupported, setNotifSupported] = useState(false);
  const [notifPermission, setNotifPermission] = useState<NotificationPermission>('default');

  const [view, setView] = useState<'dashboard' | 'settings'>('dashboard');
  const [authenticated, setAuthenticated] = useState(false);
  const [passwordModalOpen, setPasswordModalOpen] = useState(false);

  const [wsConnected, setWsConnected] = useState(false);
  const [status, setStatus] = useState<StatusPayload | null>(null);
  const [history, setHistory] = useState<HistoryResponse | null>(null);
  const [historyRange, setHistoryRange] = useState<HistoryRange>('1h');
  const [historyUnit, setHistoryUnit] = useState<'percent' | 'meter'>('percent');
  const [historySlot, setHistorySlot] = useState<string>('all');
  const [historyLoading, setHistoryLoading] = useState(false);
  const [alarms, setAlarms] = useState<AlarmEvent[]>([]);

  const [scanning, setScanning] = useState(false);
  const [cooldownSec, setCooldownSec] = useState(0);
  const [toasts, setToasts] = useState<ToastItem[]>([]);

  const soundEnabledRef = useRef(soundEnabled);
  soundEnabledRef.current = soundEnabled;
  const notifRef = useRef({ supported: notifSupported, permission: notifPermission });
  notifRef.current = { supported: notifSupported, permission: notifPermission };
  const rangeRef = useRef(historyRange);
  rangeRef.current = historyRange;
  const slotRef = useRef(historySlot);
  slotRef.current = historySlot;

  const pushToast = useCallback(
    (message: string, kind: ToastItem['kind'] = 'info') => {
      const id = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
      setToasts((prev) => [...prev.slice(-4), { id, message, kind }]);
      window.setTimeout(() => {
        setToasts((prev) => prev.filter((t) => t.id !== id));
      }, 6000);
    },
    []
  );

  // Sync theme to document root
  useEffect(() => {
    const root = document.documentElement;
    if (isDark) {
      root.classList.add('dark');
      localStorage.setItem('tanklevel_theme', 'dark');
    } else {
      root.classList.remove('dark');
      localStorage.setItem('tanklevel_theme', 'light');
    }
  }, [isDark]);

  useEffect(() => {
    localStorage.setItem('tanklevel_sound', String(soundEnabled));
  }, [soundEnabled]);

  useEffect(() => {
    const canNotify =
      typeof window !== 'undefined' &&
      'Notification' in window &&
      window.isSecureContext;
    setNotifSupported(canNotify);
    if (canNotify) {
      setNotifPermission(Notification.permission);
    }
  }, []);

  const fetchHistory = useCallback(async (r: HistoryRange, s: string) => {
    setHistoryLoading(true);
    try {
      const data = await api.getHistory(r, s);
      setHistory(data);
    } catch {
      // ignore transient errors
    } finally {
      setHistoryLoading(false);
    }
  }, []);

  const fetchAlarms = useCallback(async () => {
    try {
      const data = await api.getAlarms(50);
      setAlarms(data.events);
    } catch {
      // ignore transient errors
    }
  }, []);

  // Initial load
  useEffect(() => {
    void api.getStatus().then(setStatus).catch(() => {});
    void api.authMe().then((r) => setAuthenticated(r.authenticated)).catch(() => {});
    void fetchAlarms();
  }, [fetchAlarms]);

  useEffect(() => {
    void fetchHistory(historyRange, historySlot);
  }, [historyRange, historySlot, fetchHistory]);

  // Keep slot filter valid when enabled tanks change
  useEffect(() => {
    if (!status) return;
    if (historySlot !== 'all') {
      const exists = status.tanks.some((t) => String(t.slot) === historySlot);
      if (!exists) setHistorySlot('all');
    }
  }, [status?.tanks, historySlot]);

  // Cooldown countdown
  useEffect(() => {
    if (cooldownSec <= 0) return;
    const t = window.setTimeout(() => {
      setCooldownSec((c) => Math.max(0, Number((c - 0.5).toFixed(1))));
    }, 500);
    return () => window.clearTimeout(t);
  }, [cooldownSec]);

  // WebSocket live connection with automatic reconnect
  useEffect(() => {
    let ws: WebSocket | null = null;
    let reconnectTimer: number | null = null;
    let disposed = false;

    const connect = () => {
      if (disposed) return;
      const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const url = `${proto}//${window.location.host}/ws`;
      ws = new WebSocket(url);

      ws.onopen = () => {
        if (!disposed) setWsConnected(true);
      };

      ws.onmessage = (evt) => {
        try {
          const msg = JSON.parse(evt.data) as { type: string; data: unknown };
          if (msg.type === 'reading_update' || msg.type === 'settings_updated') {
            setStatus(msg.data as StatusPayload);
            if (msg.type === 'reading_update') {
              void fetchHistory(rangeRef.current, slotRef.current);
            }
          } else if (msg.type === 'alarm_event') {
            const ev = msg.data as AlarmEvent;
            setAlarms((prev) => [ev, ...prev.filter((item) => item.id !== ev.id)].slice(0, 50));
            const isRecovered = ev.alarm_type === 'recovered';
            pushToast(ev.message, isRecovered ? 'recovered' : 'alarm');

            if (soundEnabledRef.current) {
              if (isRecovered) {
                playAlarmBeep('recovered');
              } else if (ev.alarm_type === 'sensor_fault' || ev.alarm_type === 'comm_error') {
                playAlarmBeep('fault');
              } else {
                playAlarmBeep('alarm');
              }
            }

            if (notifRef.current.supported && notifRef.current.permission === 'granted') {
              try {
                new Notification(isRecovered ? '水塔水位已恢復正常' : '水塔水位警報', {
                  body: ev.message,
                });
              } catch {
                // ignore notification errors on restricted mobile browsers
              }
            }
          }
        } catch {
          // ignore malformed messages
        }
      };

      ws.onclose = () => {
        if (disposed) return;
        setWsConnected(false);
        reconnectTimer = window.setTimeout(connect, 3000);
      };

      ws.onerror = () => {
        ws?.close();
      };
    };

    connect();
    return () => {
      disposed = true;
      if (reconnectTimer !== null) window.clearTimeout(reconnectTimer);
      ws?.close();
    };
  }, [fetchHistory, pushToast]);

  const handleManualScan = async () => {
    setScanning(true);
    try {
      const res = await api.triggerScan();
      setStatus(res);
      if (res.throttled) {
        const wait = res.retry_after_sec ?? 2;
        setCooldownSec(wait);
        pushToast(`掃描過於頻繁，請於 ${wait} 秒後再試`, 'info');
      } else {
        setCooldownSec(2);
        void fetchHistory(historyRange, historySlot);
      }
    } catch (err) {
      pushToast(err instanceof Error ? err.message : '掃描失敗', 'error');
    } finally {
      setScanning(false);
    }
  };

  const handleRequestNotification = async () => {
    if (!notifSupported) {
      pushToast(
        '目前為區網 HTTP 連線，瀏覽器限制系統通知；頁內警報橫幅與提示音仍可正常運作。',
        'info'
      );
      return;
    }
    try {
      const perm = await Notification.requestPermission();
      setNotifPermission(perm);
      if (perm === 'granted') {
        pushToast('已啟用瀏覽器系統通知', 'recovered');
      } else {
        pushToast('瀏覽器通知權限未開啟', 'info');
      }
    } catch {
      pushToast('無法請求通知權限', 'error');
    }
  };

  const handleOpenSettings = () => {
    if (authenticated) {
      setView('settings');
    } else {
      setPasswordModalOpen(true);
    }
  };

  const handleLogout = async () => {
    try {
      await api.logout();
    } catch {
      // ignore
    }
    setAuthenticated(false);
    setView('dashboard');
    pushToast('已鎖定並登出設定頁', 'info');
  };

  const tanks = status?.tanks ?? [];
  const tankGridClass =
    tanks.length <= 1
      ? 'grid-cols-1 max-w-2xl mx-auto'
      : tanks.length === 2
        ? 'grid-cols-1 lg:grid-cols-2'
        : 'grid-cols-1 md:grid-cols-2';

  return (
    <div className="min-h-screen bg-slate-100 dark:bg-slate-950 text-slate-900 dark:text-slate-100 transition-colors">
      {/* Sticky Header */}
      <header className="sticky top-0 z-30 border-b border-slate-200/80 dark:border-slate-800/80 bg-white/85 dark:bg-slate-950/85 backdrop-blur">
        <div className="max-w-6xl mx-auto px-4 h-16 flex items-center justify-between gap-2">
          <div
            onClick={() => setView('dashboard')}
            className="flex items-center gap-2.5 cursor-pointer min-w-0"
          >
            <div className="w-9 h-9 rounded-xl bg-sky-500/15 text-sky-500 flex items-center justify-center shrink-0">
              <Droplets className="w-5 h-5" />
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <h1 className="font-bold text-base sm:text-lg truncate">
                  水塔水位監測系統
                </h1>
                {status?.driver_mode === 'mock' && (
                  <span className="hidden sm:inline-flex items-center gap-1 rounded-full bg-amber-500/15 border border-amber-500/40 px-2 py-0.5 text-[11px] font-bold text-amber-600 dark:text-amber-300 whitespace-nowrap">
                    <FlaskConical className="w-3 h-3" />
                    模擬模式
                  </span>
                )}
              </div>
              <div className="flex items-center gap-1.5 text-[11px] text-slate-500 dark:text-slate-400">
                {wsConnected ? (
                  <>
                    <Wifi className="w-3 h-3 text-emerald-500" />
                    <span>即時連線正常</span>
                  </>
                ) : (
                  <>
                    <WifiOff className="w-3 h-3 text-rose-500" />
                    <span>重新連線中...</span>
                  </>
                )}
                {status?.driver_mode === 'mock' && (
                  <span className="sm:hidden text-amber-600 dark:text-amber-400 font-semibold">
                    · 模擬模式
                  </span>
                )}
              </div>
            </div>
          </div>

          <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
            <button
              type="button"
              onClick={() => void handleRequestNotification()}
              title={
                !notifSupported
                  ? '目前為 HTTP 連線，僅使用頁內橫幅與提示音通知'
                  : notifPermission === 'granted'
                    ? '瀏覽器系統通知已啟用'
                    : '點擊啟用瀏覽器系統通知'
              }
              className={`p-2 rounded-xl border transition cursor-pointer ${
                notifSupported && notifPermission === 'granted'
                  ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-600 dark:text-emerald-400'
                  : 'border-slate-200 dark:border-slate-800 text-slate-500 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800'
              }`}
              aria-label="通知權限"
            >
              {notifSupported && notifPermission === 'granted' ? (
                <Bell className="w-4 h-4" />
              ) : (
                <BellOff className="w-4 h-4" />
              )}
            </button>

            <button
              type="button"
              onClick={() => setSoundEnabled((v) => !v)}
              title={soundEnabled ? '警報音效：開啟' : '警報音效：靜音'}
              className={`p-2 rounded-xl border transition cursor-pointer ${
                soundEnabled
                  ? 'border-sky-500/40 bg-sky-500/10 text-sky-600 dark:text-sky-400'
                  : 'border-slate-200 dark:border-slate-800 text-slate-500 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800'
              }`}
              aria-label="切換警報音效"
            >
              {soundEnabled ? <Volume2 className="w-4 h-4" /> : <VolumeX className="w-4 h-4" />}
            </button>

            <button
              type="button"
              onClick={() => setIsDark((v) => !v)}
              title={isDark ? '切換為淺色模式' : '切換為深色模式'}
              className="p-2 rounded-xl border border-slate-200 dark:border-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 transition cursor-pointer"
              aria-label="切換深淺色主題"
            >
              {isDark ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
            </button>

            <button
              type="button"
              onClick={handleOpenSettings}
              className={`inline-flex items-center gap-1.5 rounded-xl px-3 py-2 text-sm font-semibold transition cursor-pointer ${
                view === 'settings'
                  ? 'bg-sky-600 text-white'
                  : 'border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800'
              }`}
            >
              {authenticated ? <Settings className="w-4 h-4" /> : <Lock className="w-4 h-4" />}
              <span className="hidden sm:inline">設定</span>
            </button>
          </div>
        </div>
      </header>

      {/* Main Content */}
      <main className="max-w-6xl mx-auto px-4 py-5 sm:py-6 space-y-5">
        {view === 'settings' ? (
          <SettingsView
            onBack={() => setView('dashboard')}
            onLogout={() => void handleLogout()}
            onNotify={pushToast}
            onAlarmsCleared={() => setAlarms([])}
          />
        ) : (
          <>
            <AlarmBanner alarms={status?.active_alarms ?? []} />

            <ScanControls
              status={status}
              onScan={handleManualScan}
              scanning={scanning}
              cooldownSec={cooldownSec}
            />

            {tanks.length === 0 ? (
              <div className="rounded-2xl border border-dashed border-slate-300 dark:border-slate-700 p-10 text-center text-sm text-slate-500">
                {status ? '尚未啟用任何水位感測器，請進入設定頁啟用。' : '載入水位資料中...'}
              </div>
            ) : (
              <div className={`grid gap-4 sm:gap-5 ${tankGridClass}`}>
                {tanks.map((tank) => (
                  <TankCard key={tank.slot} tank={tank} featured={tanks.length === 1} />
                ))}
              </div>
            )}

            <TrendChart
              history={history}
              range={historyRange}
              onRangeChange={setHistoryRange}
              unit={historyUnit}
              onUnitChange={setHistoryUnit}
              selectedSlot={historySlot}
              onSlotChange={setHistorySlot}
              availableSlots={tanks.map((t) => ({
                slot: t.slot,
                name: t.name,
                short_label: t.short_label,
              }))}
              loading={historyLoading}
              isDark={isDark}
            />

            <AlarmHistory events={alarms} />
          </>
        )}
      </main>

      <PasswordModal
        open={passwordModalOpen}
        onClose={() => setPasswordModalOpen(false)}
        onSuccess={() => {
          setAuthenticated(true);
          setPasswordModalOpen(false);
          setView('settings');
          pushToast('已解鎖系統設定', 'recovered');
        }}
      />

      <ToastStack
        toasts={toasts}
        onDismiss={(id) => setToasts((prev) => prev.filter((t) => t.id !== id))}
      />
    </div>
  );
}
