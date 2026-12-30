# LILYGO T-Display-S3 水位顯示器韌體

本韌體專為 **LILYGO T-Display-S3（ESP32-S3, 1.9 吋 ST7789V 170×320 螢幕）** 設計，透過 Wi-Fi 定時呼叫飛牛 Docker 服務的 `GET /api/display` 顯示水位，並支援實體按鍵**強制觸發後端掃描（`POST /api/scan`）**與**關閉／喚醒螢幕**。

## 功能特色
- **橫式 320×170 雙緩衝防閃爍（`TFT_eSprite`）**
- **自適應多水塔版面**：
  - 啟用 **1 個水塔**：大型液位槽圖形 + 超大百分比 + 公尺數 + 高低警戒刻度 + 狀態徽章
  - 啟用 **2–4 個水塔**：並排柱狀總覽，並可透過按鍵切換單塔詳情或自動輪播
- **實體按鍵即時掃描**：支援觸發後端 `POST /api/scan` 立即掃描 Modbus 水位（期間標題列顯示 `SCAN...`），完成後立刻拉取最新畫面
- **Apple HomeKit 原生橋接（HomeSpan）**：當裝置與 Apple 家庭中樞（HomePod / Apple TV）同區網時，可直接將 1–4 座水塔橋接至 iPhone / Apple Watch「家庭」App：
  - 以 **濕度感測器（`0–100%`）** 顯示即時水位百分比
  - 以 **漏水感測器** 推播高／低水位與斷線／通訊異常警報通知
- **一鍵關閉螢幕省電**：關閉背光並讓 ST7789V 進入休眠模式（不拉低 `GPIO15` 避免電池模式斷電）。啟用 HomeKit 的主機在關螢幕期間仍會於背景維持 API 更新與 HomeKit 警報連線；關閉 HomeKit 的副機則暫停輪詢以省電
- **警報變色提示**：高水位 / 斷線 / 通訊異常時外框與標題列轉紅；低水位轉琥珀色
- **WiFiManager 手機配網**：首次開機或長按 `GPIO0` 5 秒開啟熱點，可直接用手機設定 Wi-Fi、飛牛 Docker 網址與 HomeKit 開關/配對碼（存入 NVS Flash，日後免重燒）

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
   - **HomeKit Bridge**：`1`=開啟（主機預設）、`0`=關閉（**第 2 台以上副機請設 `0`，避免在「家庭」App 重複出現水塔**）
   - **HomeKit Tank Count**：要橋接至 HomeKit 的水塔數量（預設 `1`，範圍 `1–4`）
   - **HomeKit Setup Code**：8 位數配對碼（預設 `46637726`，即 `466-37-726`）
5. 按下 **Save**，裝置重連後即可即時顯示水位（長按 `GPIO0` 5 秒重設並儲存後會自動重啟套用）。

## Apple HomeKit 配對步驟
1. 確認 iPhone / HomePod / Apple TV 與 T-Display-S3 連在**同一個 Wi-Fi 區網**，且該台已開啟 `HomeKit Bridge = 1`。
2. 打開 iPhone **「家庭」App** → 右上角 **「＋」** → **加入配件** → **更多選項...**。
3. 點選 **`TankLevel Bridge`** → **仍要加入** → 輸入 8 位數配對碼（預設 **`466-37-726`**）。
4. 加入後每座水塔會顯示為一個 **濕度（`0–100%`）** 與 **漏水警報** 感測器，可在設定中開啟通知即可在 iPhone / Apple Watch 接收高低水位與斷線警報。
5. （解除配對）若需重新配對 HomeKit，將裝置接電腦開序列埠監控（`115200` baud），輸入 `H` 後按 Enter 即可清除 HomeKit 配對紀錄。

> 註：因整合 HomeSpan + TLS，本專案已附帶 `partitions_16mb.csv`（雙 3MB OTA 分區），並於 `platformio.ini` 鎖定 **`espressif32 @ 6.12.0`（Arduino Core 2.0.17）** 與 **`HomeSpan@^1.9.1`** 以確保與 `TFT_eSPI` 及 `WiFiManager` 相容。
>
> **Windows 疑難排解**：若本機曾先安裝過新版 `espressif32 9.x` 導致編譯出現 `xtensa-esp32s3-elf-g++: error: CreateProcess: No such file or directory`，原因是 PlatformIO 將舊版框架命名為 `framework-arduinoespressif32@3.20017...` 造成命令列超過 Windows 32KB 上限；請刪除 `C:\Users\<使用者>\.platformio\packages\framework-arduinoespressif32*` 與 `toolchain-riscv32-esp*` 後重新執行 `pio run`（PlatformIO 會自動以短資料夾名稱裝回 `6.12.0`）。
