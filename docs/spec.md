# 水塔水位監測系統規格書（TankLevel）

## 1. 系統目標與架構總覽

本系統用於監測 1 至 4 座水塔之即時水位，硬體採用 **4–20mA 靜壓式水位感測器（0–3.0M）** → **艾莫迅 `LORA-MODBUS-4AI`** → LoRa 433MHz → **艾莫迅 `LORA-ETH` Gateway** → **Modbus TCP** → **飛牛 NAS Docker 單一容器服務**。

```text
[水位感測器 0-3M 4-20mA] (1~4 顆)
         │
         ▼
[LORA-MODBUS-4AI] (AI0-AI3, Slave ID 可設)
         │ LoRa 無線
         ▼
[LORA-ETH Gateway] (預設 192.168.100.50:506, 同時僅支援 1 路 Modbus TCP Client)
         │ Ethernet / Modbus TCP
         ▼
[Docker 單一容器：FastAPI + pymodbus + SQLite(WAL) + React/Vite]
     ├──► Web Dashboard (電腦 / 手機 RWD, REST + WebSocket)
     └──► GET /api/display ──► [LILYGO T-Display-S3 1.9" 唯讀顯示]
```

## 2. 硬體通訊與換算公式

### 2.1 Modbus 暫存器定義（`LORA-MODBUS-4AI`）
- **功能碼**：`0x04`（Read Input Registers）
- **起始位址**：`0x0000`，數量：`4`（對應 PLC 位址 `30001–30004`）
  - `0x0000`：AI0（原始值 `0–4095`）
  - `0x0001`：AI1（原始值 `0–4095`）
  - `0x0002`：AI2（原始值 `0–4095`）
  - `0x0003`：AI3（原始值 `0–4095`）
- **連線限制**：`LORA-ETH` 的 Modbus TCP 模式**同時僅允許 1 路 Client**，因此由後端 `ModbusDriver` 以 `asyncio.Lock` 獨佔單一連線，並依 `slave_id` 合併批次讀取 `0x0000–0x0003` 以減少 LoRa 半雙工往返。

### 2.2 類比電流與水位百分比換算
`LORA-MODBUS-4AI` 類比電流範圍為 `0–20mA` 對應 `0–4095`：

- `current_ma = (raw_adc / 4095.0) * 20.0`
- 斷線/故障判定：`current_ma < fault_ma_threshold`（預設 `3.5 mA`）→ 標記為 `sensor_fault`，`level_m = null`、`percent = null`。
- 正常水位（公尺）：
  - `level_m = max(0.0, ((current_ma - 4.0) / 16.0) * sensor_range_m + offset_m)`
  - 預設 `sensor_range_m = 3.0`、`offset_m = 0.0`。
- 百分比（%）：
  - `raw_percent = ((level_m - empty_level_m) / (full_level_m - empty_level_m)) * 100.0`
  - `percent = clamp(raw_percent, 0.0, 100.0)`
  - 預設 `empty_level_m = 0.0`、`full_level_m = 1.8`（水塔實際滿水約 `1.5–2.0M`，可逐槽設定）。

## 3. 警報狀態機與遲滯防抖

狀態優先序：`comm_error` > `sensor_fault` > (`normal` 若關閉該槽警報) > `high_alarm` / `low_alarm` > `normal`。

- 高水位觸發：`raw_percent >= high_alarm_pct`；解除：`raw_percent <= high_alarm_pct - hysteresis_pct`
- 低水位觸發：`raw_percent <= low_alarm_pct`；解除：`raw_percent >= low_alarm_pct + hysteresis_pct`
- 預設：`high_alarm_pct = 90%`、`low_alarm_pct = 20%`、`hysteresis_pct = 3%`。
- 狀態發生變化時寫入 `alarm_events` 並透過 WebSocket 廣播 `alarm_event`。
- 網頁通知機制：
  - **頁內警示橫幅 + Toast + 可開關 Web Audio 提示音**：HTTP 與 HTTPS 皆可即時運作。
  - **瀏覽器系統通知（`Notification API`）**：僅於安全環境（HTTPS 或 `localhost`）自動啟用。

## 4. API 與 WebSocket 契約

### 4.1 公開端點（免密碼）
| 方法 | 路徑 | 說明 |
|---|---|---|
| GET | `/api/health` | Docker 健康檢查 |
| GET | `/api/status` | 系統掃描狀態與各啟用水塔最新數值/警報 |
| POST | `/api/scan` | 手動立即掃描（含 2 秒防連點與併發鎖） |
| GET | `/api/history?range=1h\|6h\|24h\|7d\|30d&slot=all\|1..4` | 歷史趨勢查詢（後端自動分桶降採樣） |
| GET | `/api/alarms?limit=50` | 警報歷史紀錄 |
| GET | `/api/display` | 給 T-Display-S3 的精簡唯讀 JSON |
| WS | `/ws` | 即時推播 `reading_update`、`alarm_event`、`settings_updated` |

### 4.2 驗證端點
| 方法 | 路徑 | 說明 |
|---|---|---|
| POST | `/api/auth/login` | 驗證管理員密碼，核發 HttpOnly Session Cookie |
| POST | `/api/auth/logout` | 清除 Session Cookie |
| GET | `/api/auth/me` | 查詢目前驗證狀態 |
| PUT | `/api/auth/password` | 修改管理員密碼（需登入） |

### 4.3 管理員受保護端點（需 Session Cookie 或 Bearer Token）
| 方法 | 路徑 | 說明 |
|---|---|---|
| GET / PUT | `/api/settings` | 讀取 / 更新系統掃描、Modbus、保留天數與警報全域設定 |
| PUT | `/api/sensors/{slot}` | 更新槽位 1–4 啟用、站號/通道、校正與警報門檻 |
| POST | `/api/test-modbus` | 單次測試 Modbus TCP 連線並回傳 4 通道原始 ADC/mA |
| GET / PUT | `/api/mock` | 讀取 / 更新內建模擬器模式（自動波動 / 手動拉桿 / 斷線 / 逾時） |
| DELETE | `/api/alarms` | 清除歷史警報紀錄 |

### 4.4 `GET /api/display` 精簡格式（供 LILYGO T-Display-S3）
```json
{
  "ts": 1735542000,
  "time_str": "15:20:00",
  "scan_mode": "auto",
  "driver_mode": "mock",
  "has_alarm": false,
  "tanks": [
    {
      "slot": 1,
      "label": "T1",
      "pct": 72.5,
      "m": 1.31,
      "full_m": 1.8,
      "hi": 90.0,
      "lo": 20.0,
      "status": "normal"
    }
  ]
}
```
> `status` 可能值：`normal`、`high_alarm`、`low_alarm`、`sensor_fault`、`comm_error`、`unknown`。異常時 `pct` 與 `m` 為 `null`。

## 5. 歷史保留與降採樣
- 預設保留 `90 天`（可設定 1–3650 天），啟動時與每小時自動清理過期 `readings` 與 `alarm_events`。
- 降採樣分桶：
  - `1h`：原始資料點
  - `6h`：60 秒平均
  - `24h`：300 秒（5 分鐘）平均
  - `7d`：1800 秒（30 分鐘）平均
  - `30d`：7200 秒（2 小時）平均

## 6. 安全性與飛牛 Docker 佈署
- 密碼採標準庫 `PBKDF2-HMAC-SHA256`（隨機 salt）雜湊儲存。
- 登入防暴力破解限流：`POST /api/auth/login` 依來源 IP（支援 `X-Forwarded-For` / `X-Real-IP`）限制 5 分鐘內連續失敗 5 次即鎖定 5 分鐘（回傳 `HTTP 429` 與 `Retry-After`）。
- Session token 採 `HMAC-SHA256` 簽章，效期 7 天；Cookie 設定 `HttpOnly`、`SameSite=Lax`，`Secure` 依請求協定與 `X-Forwarded-Proto` 自動決定（同時相容 Lucky HTTPS 與飛牛區網 HTTP）。
- Uvicorn 啟動加上 `--proxy-headers --forwarded-allow-ips "*"` 以正確解析 Lucky 反向代理標頭。
- Docker 掛載 `./data:/app/data`，預設埠 `8080`，時區 `Asia/Taipei`，初始密碼由 `ADMIN_PASSWORD` 環境變數指定（預設 `admin123`，對外網開放時務必更換為強密碼）。

## 7. LILYGO T-Display-S3 韌體設計
- 開發框架：PlatformIO + Arduino（ESP32-S3，1.9" ST7789V 170×320 8-bit Parallel）。
- 通訊模式：支援 `http://` 與 `https://`（`WiFiClientSecure`）自動切換並跟隨轉址，可連線區網位址或 Lucky 反向代理網域；定時透過 `GET /api/display` 取得精簡顯示資料，並可由實體按鍵呼叫 `POST /api/scan` 觸發後端即時掃描（再立即重拉 `GET /api/display`）。
- **Apple HomeKit 橋接（HomeSpan `^1.9.1`）**：
  - 使用官方 `default_16MB.csv`（雙 6.25MB OTA app 分區）以容納 HomeSpan + WiFiClientSecure + TFT_eSPI + WiFiManager。
  - 以 `Category::Bridges` 建立 `TankLevel Bridge`，依 NVS 設定的 `hk_tanks`（1–4）建立子配件，每座水塔掛載 `HumiditySensor`（`0–100%` 顯示水位）與 `LeakSensor`（觸發高/低水位與斷線/通訊異常推播）。
  - WiFiManager 提供 `hk_en` 開關（`1=開啟`、`0=關閉`），讓多台 T-Display-S3 共存時僅指定 1 台橋接至 HomeKit，避免「家庭」App 重複出現。
- 螢幕省電控制：透過關閉背光 PWM 與 ST7789V 休眠指令（`DISPOFF 0x28` + `SLPIN 0x10`）關閉螢幕，不拉低 `PIN_POWER_ON (GPIO15)` 以確保電池供電穩定；未啟用 HomeKit 的副機在關螢幕期間暫停週期性 HTTP 輪詢，啟用 HomeKit 的主機仍維持背景更新與警報推播。
- 橫式 320×170 雙緩衝（`TFT_eSprite`）防閃爍：
  - 1 槽或單塔詳情：大型水塔圖形 + 超大百分比 + 公尺數 + 警戒刻度 + 狀態徽章。
  - 2–4 槽總覽：並排柱狀卡片，顯示短標籤、百分比、公尺數與警報色框。
- 配網：WiFiManager 熱點 `TankLevel-Setup`，設定 Wi-Fi 與飛牛伺服器網址並寫入 NVS `Preferences`。
- 實體按鍵：
  - `GPIO0` 短按：開／關螢幕（喚醒時立即刷新最新水位）。
  - `GPIO0` 長按 5 秒：自動喚醒螢幕並重新開啟配網熱點。
  - `GPIO14` 短按：關螢幕時喚醒；開螢幕且 1 槽時強制立即掃描；2–4 槽時切換顯示模式（總覽 / 單塔詳情 / 自動輪播）。
  - `GPIO14` 長按 1 秒：不論水塔數量或螢幕狀態，一律強制立即掃描更新（標題列顯示 `SCAN...`）。
