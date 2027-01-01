import { FormEvent, useCallback, useEffect, useState } from 'react';
import { Lock, ShieldCheck, X } from 'lucide-react';
import { api } from '../api';
import type { AuthChallengeResponse } from '../types';
import { solvePowChallenge } from '../utils/pow';

interface PasswordModalProps {
  open: boolean;
  onClose: () => void;
  onSuccess: () => void;
}

export function PasswordModal({ open, onClose, onSuccess }: PasswordModalProps) {
  const [password, setPassword] = useState('');
  const [totpCode, setTotpCode] = useState('');
  const [challenge, setChallenge] = useState<AuthChallengeResponse | null>(null);
  const [lockCountdown, setLockCountdown] = useState(0);
  const [lockScope, setLockScope] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [statusText, setStatusText] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const loadChallenge = useCallback(async () => {
    try {
      const data = await api.getAuthChallenge();
      setChallenge(data);
      if (data.locked && data.retry_after_sec > 0) {
        setLockCountdown(data.retry_after_sec);
        setLockScope(data.lock_scope);
      } else {
        setLockCountdown(0);
        setLockScope('');
      }
      return data;
    } catch {
      return null;
    }
  }, []);

  useEffect(() => {
    if (!open) {
      setError(null);
      setStatusText(null);
      setTotpCode('');
      return;
    }
    void loadChallenge();
  }, [open, loadChallenge]);

  useEffect(() => {
    if (!open || lockCountdown <= 0) return;
    const timer = window.setTimeout(() => {
      const next = Math.max(0, lockCountdown - 1);
      setLockCountdown(next);
      if (next === 0) {
        void loadChallenge();
      }
    }, 1000);
    return () => window.clearTimeout(timer);
  }, [open, lockCountdown, loadChallenge]);

  if (!open) return null;

  const isLocked = lockCountdown > 0;
  const requiresTotp = Boolean(challenge?.totp_required);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!password || isLocked) return;
    setSubmitting(true);
    setError(null);
    try {
      let current = challenge;
      const nowSec = Math.floor(Date.now() / 1000);
      if (!current || (current.pow_enabled && (!current.challenge || (current.expires_at ?? 0) <= nowSec + 5))) {
        current = await loadChallenge();
      }
      if (current?.locked && current.retry_after_sec > 0) {
        setLockCountdown(current.retry_after_sec);
        setLockScope(current.lock_scope);
        return;
      }

      let powChallenge: string | null = null;
      let powNonce: string | null = null;
      if (current?.pow_enabled && current.challenge) {
        setStatusText(`安全運算驗證中（難度 ${current.difficulty}）...`);
        powChallenge = current.challenge;
        powNonce = await solvePowChallenge(current.challenge, current.difficulty);
      }

      setStatusText('驗證身分中...');
      await api.login(
        password,
        powChallenge,
        powNonce,
        requiresTotp ? totpCode.trim() : null
      );
      setPassword('');
      setTotpCode('');
      onSuccess();
    } catch (err) {
      const apiErr = err as Error & { status?: number; retryAfter?: number };
      if (apiErr.status === 429 && apiErr.retryAfter) {
        setLockCountdown(apiErr.retryAfter);
      }
      setError(apiErr instanceof Error ? apiErr.message : '驗證失敗');
      // Always request a fresh single-use PoW challenge after a failed attempt
      await loadChallenge();
    } finally {
      setStatusText(null);
      setSubmitting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm p-4">
      <div className="w-full max-w-sm rounded-2xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 shadow-2xl p-6">
        <div className="flex items-center justify-between mb-4">
          <div className="flex items-center gap-2">
            <div className="p-2 rounded-xl bg-sky-500/15 text-sky-500">
              <Lock className="w-5 h-5" />
            </div>
            <h2 className="text-lg font-bold text-slate-900 dark:text-slate-100">
              解鎖系統設定
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1 rounded-lg text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
            aria-label="關閉"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <p className="text-sm text-slate-600 dark:text-slate-400 mb-4">
          請輸入管理員密碼以進入設定頁（掃描模式、警報門檻、感測器校正與模擬測試）。
        </p>

        <form onSubmit={(e) => void handleSubmit(e)} className="space-y-4">
          <div>
            <label className="block text-xs font-semibold text-slate-600 dark:text-slate-300 mb-1.5">
              管理員密碼
            </label>
            <input
              type="password"
              autoFocus
              disabled={isLocked || submitting}
              autoComplete="current-password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="請輸入密碼"
              className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3.5 py-2.5 text-sm text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-sky-500 disabled:opacity-50"
            />
          </div>

          {requiresTotp && (
            <div>
              <label className="block text-xs font-semibold text-slate-600 dark:text-slate-300 mb-1.5">
                雙重驗證碼 (6 位數)
              </label>
              <input
                type="text"
                inputMode="numeric"
                autoComplete="one-time-code"
                maxLength={8}
                disabled={isLocked || submitting}
                value={totpCode}
                onChange={(e) => setTotpCode(e.target.value)}
                placeholder="例如 123456"
                className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3.5 py-2.5 text-sm tracking-widest font-mono text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-sky-500 disabled:opacity-50"
              />
            </div>
          )}

          {challenge?.pow_enabled && !isLocked && (
            <div className="flex items-center gap-1.5 text-[11px] text-slate-500 dark:text-slate-400">
              <ShieldCheck className="w-3.5 h-3.5 text-emerald-500 shrink-0" />
              <span>已啟用防算力破解保護（scrypt + 動態 PoW 難度 {challenge.difficulty}）</span>
            </div>
          )}

          {isLocked && (
            <div className="rounded-xl bg-amber-500/15 border border-amber-500/30 px-3 py-2 text-xs font-medium text-amber-700 dark:text-amber-300 tabular-nums">
              {lockScope === 'global'
                ? `系統偵測到大量異常登入嘗試，外網登入暫停，請於 ${lockCountdown} 秒後再試。`
                : `登入失敗次數過多，此來源已暫時鎖定，請於 ${lockCountdown} 秒後再試。`}
            </div>
          )}

          {error && !isLocked && (
            <div className="rounded-xl bg-rose-500/15 border border-rose-500/30 px-3 py-2 text-xs font-medium text-rose-600 dark:text-rose-300">
              {error}
            </div>
          )}

          <div className="flex justify-end gap-2 pt-1">
            <button
              type="button"
              onClick={onClose}
              className="rounded-xl px-4 py-2 text-sm font-semibold text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
            >
              取消
            </button>
            <button
              type="submit"
              disabled={submitting || !password || isLocked || (requiresTotp && totpCode.trim().length < 6)}
              className="rounded-xl bg-sky-600 hover:bg-sky-500 disabled:opacity-50 px-5 py-2 text-sm font-semibold text-white cursor-pointer"
            >
              {submitting ? (statusText ?? '驗證中...') : isLocked ? `鎖定中 (${lockCountdown}s)` : '確認進入'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
