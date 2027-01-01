# TankLevel 水塔水位監測系統

一套專為 **4–20mA 水位感測器 + 艾莫迅 `LORA-MODBUS-4AI` + `LORA-ETH` Gateway** 打造的水塔水位監測系統，支援電腦/手機響應式網頁、歷史趨勢圖、高低水位警報、**LILYGO T-Display-S3（1.9 吋）** 顯示器（支援實體按鍵強制掃描與開關螢幕）與 **飛牛 NAS（fnOS）Docker** 單容器佈署。

---

## 系統架構

```text
[水位感測器 0–3M, 4–20mA] (1~4 顆)
         │
         ▼
[LORA-MODBUS-4AI] (FC04, 0x0000~0x0003, 0–20mA ↔ 0–4095)
         │ LoRa 無線
         ▼
[LORA-ETH Gateway] (預設 192.168.100.50:506, 同時僅支援 1 路 Client)
         │ Modbus TCP
         ▼
[飛牛 Docker 單一容器：FastAPI + pymodbus + SQLite(WAL) + React/Vite]
     ├──► Web 儀表板（電腦 / 手機 RWD, WebSocket 即時推播）
     └──► GET /api/display · POST /api/scan ──► [LILYGO T-Display-S3 1.9" 顯示器]
```

## 專案目錄
- `backend/`：Python FastAPI 後端、`pymodbus` 單連線輪詢、模擬器驅動、SQLite 資料庫與測試套件。
- `frontend/`：React + TypeScript + Vite + Tailwind CSS v4 儀表板與密碼保護設定頁。
- `firmware/t-display-s3/`：LILYGO T-Display-S3 PlatformIO 韌體（內建 WiFiManager 手機配網）。
- `tools/modbus_simulator.py`：獨立 Modbus TCP 模擬器（模擬 `LORA-ETH` + `LORA-MODBUS-4AI`）。
- `docs/spec.md`：系統規格書（其餘為原廠硬體手冊與示意圖）。
- `Dockerfile` / `docker-compose.yml`：飛牛 NAS 單容器佈署檔。

---

## 一、飛牛 NAS（fnOS）Docker 佈署

### 方式 A（推薦）：直接從 GitHub（GHCR）拉取映像，免上傳原始碼
本專案已配置 GitHub Actions（[.github/workflows/docker-publish.yml](.github/workflows/docker-publish.yml)），每次推送至 `main` 或建立 `v*` 標籤時，會自動執行測試並發布支援 `amd64` / `arm64` 的映像至 `ghcr.io/huitsung/tanklevel:latest`。

1. （首次設定）待 GitHub Actions 建置完成後，若倉庫為 Private，請至 GitHub 頁面 → `Packages` → `tanklevel` → `Package settings` 將可見度改為 **Public**（或於飛牛 Docker 登入 GHCR Personal Access Token）。
2. 在飛牛 **Docker → Compose** 新增專案，直接貼上 [docker-compose.yml](docker-compose.yml) 內容即可（不需上傳程式碼資料夾）。
3. （強烈建議）於環境變數調整預設密碼與連接埠：
   - `ADMIN_PASSWORD`：初始管理員密碼（預設 `admin123`；進入網頁設定後也可隨時修改）
   - `TANKLEVEL_PORT`：對外連接埠（預設 `8080`）
4. 啟動後開啟瀏覽器前往 `http://<飛牛NAS-IP>:8080`（或反向代理網址 `https://tank.mini.edu.kg`）即可使用。
5. 所有設定、感測器校正、歷史水位（預設保留 90 天）與警報紀錄皆保存於 `./data/tanklevel.db`，日後只需在飛牛重新拉取最新映像並重建容器即可無痛升級。

### 方式 B：從原始碼本機建置
若想自行修改並於飛牛本機編譯映像，請上傳整個專案資料夾，將 `docker-compose.yml` 內的 `image:` 註解並取消 `build:` 區塊註解後啟動。

---

## 二、硬體採購期間：雙軌模擬測試

### 方式 A：網頁內建模擬模式（預設啟動）
1. 點擊右上角鎖頭「設定」，輸入管理員密碼（預設 `admin123`）。
2. 切換至 **「模擬測試控制台」** 分頁，可針對槽位 1–4 切換：
   - **自動波動**：模擬自然進水與用水波形
   - **手動拉桿**：即時拖拉 0–100% 測試高低水位警報
   - **模擬斷線**：回傳 `< 3.5mA` 原始值驗證 `感測器斷線` 告警
   - **模擬逾時**：模擬 Modbus 無回應驗證 `通訊異常` 告警

### 方式 B：獨立 Python Modbus TCP 封包模擬器
於開發電腦執行（需安裝 `pymodbus==3.8.6`）：

```bash
python tools/modbus_simulator.py --host 0.0.0.0 --port 15060 --slave-id 1 --mode wave
```

或模擬固定電流（AI0=12mA, AI1=8mA, AI2=16mA, AI3=4mA）：

```bash
python tools/modbus_simulator.py --port 15060 --slave-id 1,2 --mode static --ma 12.0,8.0,16.0,4.0
```

接著在網頁設定頁將 Gateway 位址指向該模擬器 IP 與 Port，按「測試讀取 FC04」驗證封包解析，再切換為「真實 Modbus TCP」模式即可做端對端實測。

---

## 三、硬體到位後：現場切換真實 Modbus TCP 檢查表

1. **接線與供電**：
   - 水位感測器（0–3M, 4–20mA）依序接入 `LORA-MODBUS-4AI` 的 `AI0–AI3` 與共地端子，撥碼開關切至 **電流輸入（0–20mA）**。
2. **Gateway 與 4AI 配對**：
   - 登入 `LORA-ETH` 網頁，啟用 **MODBUS TCP 模式**（Port 預設 `506`），設定固定 IP（如 `192.168.100.50`）並**關閉其他 TCP Server/Client 模式**避免衝突。
   - 確認 `LORA-ETH` 與 `LORA-MODBUS-4AI` 的 LoRa **頻率、擴頻因子、頻寬** 匹配（可參考 `docs/` 原廠手冊與配置影片）。
3. **網頁端測試與切換**：
   - 進入「設定 → 掃描與連線」，填入 Gateway IP 與 `506`，按 **「測試讀取 FC04 (AI0–AI3)」** 確認能讀回 `4–20mA`（約 `819–4095` ADC）。
   - 前往「感測器管理」，設定每顆感測器的**站號、通道、量程（3.0M）、空水高度、實際滿水高度（如 1.8M）、偏移量 Offset**。
   - 前往「模擬測試控制台」，切換為 **「真實 Modbus TCP」**。
4. **擴充 2–4 個水塔**：
   - 直接在「感測器管理」勾選啟用槽位 2–4，可共接在同一台 4AI 模組（同站號不同通道）或獨立多台 4AI 模組（不同站號），系統會自動依站號合併批次讀取。

---

## 四、LILYGO T-Display-S3（1.9 吋）顯示器與 Apple HomeKit

支援與飛牛同區網（HTTP）或異地反向代理（`https://tank.mini.edu.kg`）連線，並內建 **HomeSpan 原生 Apple HomeKit 橋接**（可於配網頁切換開關，多台共存不重複）。詳細編譯燒錄、配網與 HomeKit 配對步驟請參閱 [firmware/t-display-s3/README.md](firmware/t-display-s3/README.md)。

---

## 五、Lucky 反向代理與安全注意事項（例：`https://tank.mini.edu.kg`）
1. **強密碼設定**：對外網開放前，請務必於 `docker-compose.yml` 修改 `ADMIN_PASSWORD`（或於網頁設定頁變更管理員密碼）；新密碼須至少 8 碼且包含 2 種以上字元類型，系統會拒絕常見弱密碼，並在變更後強制登出其他裝置。
2. **SSL 與 WebSocket**：請於 Lucky 啟用 **HTTPS** 並保持 **WebSocket** 轉發開啟；容器預設僅信任內網反向代理（`TRUSTED_PROXIES`）解析真實來源 IP，經 HTTPS 連線時會自動啟用 `Secure` Cookie 與瀏覽器原生系統通知（`Notification API`）。
3. **多層防算力破解保護**：
   - **記憶體困難雜湊（`scrypt`）**：`N=65536, r=8, p=1`（約 64 MiB RAM/次）大幅提高離線 GPU/ASIC 破解成本；舊版 `PBKDF2` 雜湊將於登入成功時自動無痛升級。
   - **動態 PoW 運算挑戰（`LOGIN_POW_ENABLED=true`）**：登入前由瀏覽器完成一次性 SHA-256 Proof-of-Work（基礎 14 bits，異常嘗試自動提升至最高 20 bits），純 TypeScript 實作同時相容區網 HTTP 與 HTTPS，並在伺服器驗證密碼前阻擋高頻爆破與 DoS。
   - **持久化遞增鎖定與全域防護**：限流狀態保存於 SQLite（重啟容器仍保留）；單一 IP 10 分鐘內失敗 5 次遞增鎖定（5 分 → 15 分 → 1 小時 → 24 小時），外網分散式攻擊 10 分鐘累計 15 次則啟動外網全域鎖定（區網私有 IP 不受影響）。
   - **可選 TOTP 雙重驗證（2FA）**：可於「設定 → 安全與密碼」啟用，相容 Apple 密碼、Google Authenticator、Bitwarden 等驗證器 App，並可檢視近期登入安全稽核紀錄與手動解除鎖定。
4. **T-Display-S3 連線建議**：與飛牛同區網時建議填寫 `http://<飛牛NAS-IP>:8080`；若置於異地網路亦可直接填寫 `https://tank.mini.edu.kg`（韌體已支援自動切換 TLS）。

---

## 六、網頁警報通知說明
- **頁內警示橫幅 + Toast + 可開關提示音 + 警報歷史紀錄**：在飛牛區網 **HTTP 與 HTTPS** 下皆可即時運作。
- **瀏覽器系統通知（Notification API）**：受瀏覽器安全限制，將於 **HTTPS 或 `localhost`** 環境自動啟用。
