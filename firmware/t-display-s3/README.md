# LILYGO T-Display-S3 水位顯示器韌體

本韌體專為 **LILYGO T-Display-S3（ESP32-S3, 1.9 吋 ST7789V 170×320 螢幕）** 設計，透過 Wi-Fi 定時呼叫飛牛 Docker 服務的 `GET /api/display` 顯示水位，並支援實體按鍵**強制觸發後端掃描（`POST /api/scan`）**與**關閉／喚醒螢幕**。

## 功能特色
- **橫式 320×170 雙緩衝防閃爍（`TFT_eSprite`）**
- **自適應多水塔版面**：
  - 啟用 **1 個水塔**：大型液位槽圖形 + 超大百分比 + 公尺數 + 高低警戒刻度 + 狀態徽章
  - 啟用 **2–4 個水塔**：並排柱狀總覽，並可透過按鍵切換單塔詳情或自動輪播
- **實體按鍵即時掃描**：支援觸發後端 `POST /api/scan` 立即掃描 Modbus 水位（期間標題列顯示 `SCAN...`），完成後立刻拉取最新畫面
- **一鍵關閉螢幕省電**：關閉背光並讓 ST7789V 進入休眠模式（不拉低 `GPIO15` 避免電池模式斷電），關螢幕期間暫停週期性 HTTP 輪詢，喚醒時立即刷新
- **警報變色提示**：高水位 / 斷線 / 通訊異常時外框與標題列轉紅；低水位轉琥珀色
- **WiFiManager 手機配網**：首次開機或長按 `GPIO0` 5 秒開啟熱點，可直接用手機設定 Wi-Fi 與飛牛 Docker 網址（存入 NVS Flash，日後免重燒）

## 實體按鍵說明
| 按鍵 | 腳位 | 操作 | 功能 |
|---|---|---|---|
| 左鍵（BOOT） | `GPIO0` | 短按 | **開／關螢幕**（喚醒時立即刷新最新水位） |
| 左鍵（BOOT） | `GPIO0` | **長按 5 秒** | 自動喚醒螢幕並開啟 Wi-Fi 與伺服器設定熱點 |
| 右鍵（KEY） | `GPIO14` | 短按 | 關螢幕時：喚醒螢幕；開螢幕且 **1 座水塔**：**強制立即掃描更新**；**2–4 座水塔**：切換檢視模式（總覽 / 單塔 / 輪播） |
| 右鍵（KEY） | `GPIO14` | **長按 1 秒** | 不論水塔數量或螢幕狀態，一律（喚醒並）**強制立即掃描更新**（`POST /api/scan` → `GET /api/display`） |

## 編譯與燒錄（VS Code + PlatformIO）
1. 安裝 **VS Code** 與 **PlatformIO IDE** 擴充套件。
2. 以 VS Code 開啟資料夾 `firmware/t-display-s3/`。
3. 確認 `platformio.ini` 內已自動定義 T-Display-S3 的 8-bit Parallel 腳位，**不需手動修改 `TFT_eSPI` 的 `User_Setup.h`**。
4. 將 LILYGO T-Display-S3 以 USB-C 接上電腦，執行：
   - **PlatformIO: Build**（或終端機執行 `pio run`）
   - **PlatformIO: Upload**（或終端機執行 `pio run -t upload`）

## 首次手機配網步驟
1. 通電後若找不到已存 Wi-Fi，螢幕會顯示 **`Wi-Fi SETUP MODE`** 與熱點名稱 **`TankLevel-Setup`**。
2. 使用手機連接 Wi-Fi 熱點 `TankLevel-Setup`。
3. 瀏覽器會自動跳出設定頁（或手動開啟 `http://192.168.4.1`）。
4. 點選 **Configure WiFi**，輸入現場 Wi-Fi 名稱/密碼，並填入：
   - **Server URL**：支援區網 HTTP（如 `http://192.168.100.10:8080`）或反向代理 HTTPS 網址（如 `https://tank.mini.edu.kg`），結尾不加 `/`
   - **Poll Interval**：預設 `5` 秒（範圍 `2–300`）
5. 按下 **Save**，裝置重連後即可即時顯示水位。
