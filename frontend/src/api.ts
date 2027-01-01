import type {
  AlarmEvent,
  AuthChallengeResponse,
  HistoryRange,
  HistoryResponse,
  MockSlotState,
  SecurityStatusResponse,
  SensorConfig,
  SettingsResponse,
  StatusPayload,
  SystemSettings,
  TestModbusResult,
  TotpSetupResponse,
} from './types';

async function requestJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    credentials: 'include',
    headers: {
      'Content-Type': 'application/json',
      ...(init?.headers ?? {}),
    },
    ...init,
  });

  if (!res.ok) {
    let detail = `請求失敗 (${res.status})`;
    try {
      const data = await res.json();
      if (data && typeof data.detail === 'string') {
        detail = data.detail;
      } else if (Array.isArray(data?.detail) && data.detail[0]?.msg) {
        detail = String(data.detail[0].msg);
      }
    } catch {
      // ignore json parse failure
    }
    const err = new Error(detail) as Error & { status?: number; retryAfter?: number };
    err.status = res.status;
    const retryHeader = res.headers.get('Retry-After');
    if (retryHeader) {
      const parsed = Number.parseInt(retryHeader, 10);
      if (Number.isFinite(parsed) && parsed > 0) {
        err.retryAfter = parsed;
      }
    }
    throw err;
  }

  return (await res.json()) as T;
}

export const api = {
  getStatus: () => requestJson<StatusPayload>('/api/status'),
  triggerScan: () => requestJson<StatusPayload>('/api/scan', { method: 'POST' }),
  getHistory: (range: HistoryRange, slot: string) =>
    requestJson<HistoryResponse>(
      `/api/history?range=${encodeURIComponent(range)}&slot=${encodeURIComponent(slot)}`
    ),
  getAlarms: (limit = 50) =>
    requestJson<{ events: AlarmEvent[] }>(`/api/alarms?limit=${limit}`),

  authMe: () => requestJson<{ authenticated: boolean }>('/api/auth/me'),
  getAuthChallenge: () => requestJson<AuthChallengeResponse>('/api/auth/challenge'),
  login: (
    password: string,
    pow_challenge?: string | null,
    pow_nonce?: string | null,
    totp_code?: string | null
  ) =>
    requestJson<{ authenticated: boolean }>('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({
        password,
        ...(pow_challenge ? { pow_challenge } : {}),
        ...(pow_nonce ? { pow_nonce } : {}),
        ...(totp_code ? { totp_code } : {}),
      }),
    }),
  logout: () =>
    requestJson<{ authenticated: boolean }>('/api/auth/logout', {
      method: 'POST',
    }),
  changePassword: (current_password: string, new_password: string) =>
    requestJson<{ ok: boolean; message: string }>('/api/auth/password', {
      method: 'PUT',
      body: JSON.stringify({ current_password, new_password }),
    }),
  getSecurityStatus: () => requestJson<SecurityStatusResponse>('/api/auth/security'),
  setupTotp: () =>
    requestJson<TotpSetupResponse>('/api/auth/totp/setup', {
      method: 'POST',
    }),
  enableTotp: (current_password: string, code: string) =>
    requestJson<{ ok: boolean; message: string }>('/api/auth/totp/enable', {
      method: 'POST',
      body: JSON.stringify({ current_password, code }),
    }),
  disableTotp: (current_password: string, code: string) =>
    requestJson<{ ok: boolean; message: string }>('/api/auth/totp/disable', {
      method: 'POST',
      body: JSON.stringify({ current_password, code }),
    }),
  revokeSessions: () =>
    requestJson<{ ok: boolean; message: string }>('/api/auth/revoke-sessions', {
      method: 'POST',
    }),
  clearLockouts: () =>
    requestJson<{ ok: boolean; cleared: number }>('/api/auth/lockouts', {
      method: 'DELETE',
    }),

  getSettings: () => requestJson<SettingsResponse>('/api/settings'),
  updateSettings: (payload: Partial<SystemSettings>) =>
    requestJson<{ settings: SystemSettings; sensors: SensorConfig[] }>('/api/settings', {
      method: 'PUT',
      body: JSON.stringify(payload),
    }),
  updateSensor: (slot: number, payload: Omit<SensorConfig, 'slot' | 'latest'>) =>
    requestJson<{ sensor: SensorConfig; sensors: SensorConfig[] }>(
      `/api/sensors/${slot}`,
      {
        method: 'PUT',
        body: JSON.stringify(payload),
      }
    ),
  testModbus: (payload: {
    host?: string;
    port?: number;
    timeout_sec?: number;
    slave_id: number;
  }) =>
    requestJson<TestModbusResult>('/api/test-modbus', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  getMockState: () =>
    requestJson<{ driver_mode: string; slots: MockSlotState[] }>('/api/mock'),
  updateMockState: (slots: MockSlotState[]) =>
    requestJson<{ driver_mode: string; slots: MockSlotState[] }>('/api/mock', {
      method: 'PUT',
      body: JSON.stringify({ slots }),
    }),
  clearAlarms: () =>
    requestJson<{ ok: boolean; deleted: number }>('/api/alarms', {
      method: 'DELETE',
    }),
};
