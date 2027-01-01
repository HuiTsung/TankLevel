export type TankStatus =
  | 'normal'
  | 'high_alarm'
  | 'low_alarm'
  | 'sensor_fault'
  | 'comm_error'
  | 'unknown';

export type ScanMode = 'auto' | 'manual';
export type DriverMode = 'mock' | 'modbus';
export type HistoryRange = '1h' | '6h' | '24h' | '7d' | '30d';
export type MockSlotMode = 'wave' | 'manual' | 'wire_break' | 'comm_timeout';

export interface TankReading {
  slot: number;
  name: string;
  short_label: string;
  slave_id: number;
  channel: number;
  sensor_range_m: number;
  empty_level_m: number;
  full_level_m: number;
  offset_m: number;
  high_alarm_pct: number;
  low_alarm_pct: number;
  alarms_enabled: boolean;
  raw_adc: number | null;
  current_ma: number | null;
  level_m: number | null;
  percent: number | null;
  status: TankStatus;
  recorded_at: number | null;
}

export interface ActiveAlarm {
  sensor_slot: number;
  sensor_name: string;
  alarm_type: TankStatus;
  level_m: number | null;
  percent: number | null;
  message: string;
}

export interface StatusPayload {
  server_time: number;
  scan_mode: ScanMode;
  scan_interval_sec: number;
  driver_mode: DriverMode;
  last_scan_at: number | null;
  next_scan_at: number | null;
  is_scanning: boolean;
  hysteresis_pct: number;
  fault_ma_threshold: number;
  tanks: TankReading[];
  active_alarms: ActiveAlarm[];
  throttled?: boolean;
  retry_after_sec?: number;
}

export interface HistoryPoint {
  ts: number;
  level_m: number | null;
  percent: number | null;
  current_ma: number | null;
  status: string;
}

export interface HistorySensorSeries {
  slot: number;
  name: string;
  short_label: string;
  full_level_m: number;
  empty_level_m: number;
  high_alarm_pct: number;
  low_alarm_pct: number;
  alarms_enabled: boolean;
  points: HistoryPoint[];
}

export interface HistoryResponse {
  range: HistoryRange;
  bucket_sec: number;
  from_ts: number;
  to_ts: number;
  sensors: HistorySensorSeries[];
}

export interface AlarmEvent {
  id: number;
  sensor_slot: number;
  sensor_name: string;
  alarm_type: string;
  level_m: number | null;
  percent: number | null;
  message: string;
  created_at: number;
}

export interface SystemSettings {
  driver_mode: DriverMode;
  modbus_host: string;
  modbus_port: number;
  modbus_timeout_sec: number;
  scan_mode: ScanMode;
  scan_interval_sec: number;
  retention_days: number;
  hysteresis_pct: number;
  fault_ma_threshold: number;
}

export interface SensorConfig {
  slot: number;
  enabled: boolean;
  name: string;
  short_label: string;
  slave_id: number;
  channel: number;
  sensor_range_m: number;
  empty_level_m: number;
  full_level_m: number;
  offset_m: number;
  high_alarm_pct: number;
  low_alarm_pct: number;
  alarms_enabled: boolean;
  latest?: {
    raw_adc: number | null;
    current_ma: number | null;
    level_m: number | null;
    percent: number | null;
    status: TankStatus;
    recorded_at: number | null;
  } | null;
}

export interface MockSlotState {
  slot: number;
  mode: MockSlotMode;
  manual_pct: number;
  manual_ma: number | null;
}

export interface SettingsResponse {
  settings: SystemSettings;
  sensors: SensorConfig[];
  mock_slots: MockSlotState[];
}

export interface TestModbusResult {
  ok: boolean;
  error: string | null;
  host?: string;
  port?: number;
  slave_id?: number;
  channels: Array<{
    channel: number;
    raw_adc: number;
    current_ma: number;
  }> | null;
}

export interface AuthChallengeResponse {
  locked: boolean;
  retry_after_sec: number;
  lock_scope: string;
  pow_enabled: boolean;
  challenge: string | null;
  difficulty: number;
  expires_at: number | null;
  totp_required: boolean;
}

export interface ActiveLockout {
  scope: 'ip' | 'global';
  target: string;
  strike_count: number;
  locked_until: number;
  retry_after_sec: number;
}

export interface AuthAuditLog {
  id: number;
  client_ip: string;
  event_type: string;
  detail: string;
  created_at: number;
}

export interface SecurityStatusResponse {
  is_default_password: boolean;
  hash_scheme: string;
  pow_enabled: boolean;
  pow_base_difficulty: number;
  totp_enabled: boolean;
  active_lockouts: ActiveLockout[];
  recent_logs: AuthAuditLog[];
}

export interface TotpSetupResponse {
  secret: string;
  otpauth_uri: string;
}
