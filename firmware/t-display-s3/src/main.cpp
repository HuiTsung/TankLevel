#include <Arduino.h>
#include <ArduinoJson.h>
#include <HTTPClient.h>
#include <Preferences.h>
#include <TFT_eSPI.h>
#include <WiFi.h>
#include <WiFiClient.h>
#include <WiFiClientSecure.h>
#include <WiFiManager.h>

#include "config.h"
#include "display_ui.h"
#include "homekit_bridge.h"

static TFT_eSPI tft = TFT_eSPI();
static DisplayUI ui(tft);
static Preferences prefs;
static HomeKitBridge homekitBridge;

static String serverUrl = DEFAULT_SERVER_URL;
static uint32_t pollIntervalSec = DEFAULT_POLL_SEC;
static bool hkEnabled = DEFAULT_HK_ENABLED;
static uint8_t hkTankCount = DEFAULT_HK_TANKS;
static String hkPairingCode = DEFAULT_HK_CODE;

static DisplayData currentData;
static bool hasEverFetched = false;
static unsigned long lastSuccessMs = 0;
static unsigned long lastPollMs = 0;
static unsigned long lastCarouselMs = 0;
static unsigned long lastWifiRetryMs = 0;

static ViewMode viewMode = ViewMode::OVERVIEW;
static int focusTankIndex = 0;
static bool screenOn = true;

// Button states
static bool btn1Prev = HIGH;
static unsigned long btn1DownMs = 0;
static bool btn1LongHandled = false;
static bool btn2Prev = HIGH;
static unsigned long btn2DownMs = 0;
static bool btn2LongHandled = false;

static void redraw();

static void setScreenOn(bool on) {
    if (on == screenOn) return;
    if (!on) {
        digitalWrite(PIN_LCD_BL, LOW);
        ui.setDisplayPower(false);
        screenOn = false;
        Serial.println("[LCD] Screen OFF");
    } else {
        ui.setDisplayPower(true);
        screenOn = true;
        redraw();
        digitalWrite(PIN_LCD_BL, HIGH);
        lastPollMs = 0; // Refresh immediately after wake
        Serial.println("[LCD] Screen ON");
    }
}

static bool isValidPairingCode(const String& code) {
    if (code.length() != 8) return false;
    for (size_t i = 0; i < 8; i++) {
        if (!isdigit((unsigned char)code[i])) return false;
    }
    return true;
}

static void formatPairingCode(const String& code, char* out, size_t outSize) {
    if (isValidPairingCode(code)) {
        snprintf(out, outSize, "%c%c%c-%c%c-%c%c%c",
                 code[0], code[1], code[2], code[3], code[4], code[5], code[6], code[7]);
    } else {
        strlcpy(out, "466-37-726", outSize);
    }
}

static void loadConfig() {
    prefs.begin(NVS_NAMESPACE, true);
    serverUrl = prefs.getString("server_url", DEFAULT_SERVER_URL);
    pollIntervalSec = prefs.getUInt("poll_sec", DEFAULT_POLL_SEC);
    hkEnabled = prefs.getBool("hk_en", DEFAULT_HK_ENABLED);
    hkTankCount = prefs.getUChar("hk_tanks", DEFAULT_HK_TANKS);
    hkPairingCode = prefs.getString("hk_code", DEFAULT_HK_CODE);
    prefs.end();

    serverUrl.trim();
    while (serverUrl.endsWith("/")) {
        serverUrl.remove(serverUrl.length() - 1);
    }
    if (serverUrl.isEmpty()) {
        serverUrl = DEFAULT_SERVER_URL;
    }
    pollIntervalSec = constrain(pollIntervalSec, MIN_POLL_SEC, MAX_POLL_SEC);
    hkTankCount = (uint8_t)constrain((int)hkTankCount, 1, 4);
    hkPairingCode.trim();
    if (!isValidPairingCode(hkPairingCode)) {
        hkPairingCode = DEFAULT_HK_CODE;
    }
}

static void saveConfig(
    const String& url,
    uint32_t pollSec,
    bool enableHk,
    uint8_t tanks,
    const String& code
) {
    String clean = url;
    clean.trim();
    while (clean.endsWith("/")) {
        clean.remove(clean.length() - 1);
    }
    if (clean.isEmpty()) clean = DEFAULT_SERVER_URL;
    pollSec = constrain(pollSec, MIN_POLL_SEC, MAX_POLL_SEC);
    tanks = (uint8_t)constrain((int)tanks, 1, 4);
    String cleanCode = code;
    cleanCode.trim();
    cleanCode.replace("-", "");
    if (!isValidPairingCode(cleanCode)) {
        cleanCode = DEFAULT_HK_CODE;
    }

    prefs.begin(NVS_NAMESPACE, false);
    prefs.putString("server_url", clean);
    prefs.putUInt("poll_sec", pollSec);
    prefs.putBool("hk_en", enableHk);
    prefs.putUChar("hk_tanks", tanks);
    prefs.putString("hk_code", cleanCode);
    prefs.end();

    serverUrl = clean;
    pollIntervalSec = pollSec;
    hkEnabled = enableHk;
    hkTankCount = tanks;
    hkPairingCode = cleanCode;
}

static void startConfigPortal(bool forcePortal) {
    WiFiManager wm;
    wm.setAPCallback([](WiFiManager* myWm) {
        Serial.printf(
            "[AP] Active SSID=%s IP=%s\n",
            WiFi.softAPSSID().c_str(),
            WiFi.softAPIP().toString().c_str()
        );
        ui.renderPortal(AP_NAME, WiFi.softAPIP().toString().c_str());
        (void)myWm;
    });
    wm.setConfigPortalTimeout(180);

    char pollStr[12];
    char hkEnStr[4];
    char hkTanksStr[4];
    snprintf(pollStr, sizeof(pollStr), "%lu", (unsigned long)pollIntervalSec);
    snprintf(hkEnStr, sizeof(hkEnStr), "%d", hkEnabled ? 1 : 0);
    snprintf(hkTanksStr, sizeof(hkTanksStr), "%u", (unsigned)hkTankCount);

    WiFiManagerParameter pServer("server_url", "Server URL (http://IP:8080 or https://domain)", serverUrl.c_str(), 160);
    WiFiManagerParameter pPoll("poll_sec", "Poll Interval (sec, 2-300)", pollStr, 8);
    WiFiManagerParameter pHkEn("hk_en", "HomeKit Bridge (1=On, 0=Off for 2nd unit)", hkEnStr, 2);
    WiFiManagerParameter pHkTanks("hk_tanks", "HomeKit Tank Count (1-4)", hkTanksStr, 2);
    WiFiManagerParameter pHkCode("hk_code", "HomeKit Setup Code (8 digits)", hkPairingCode.c_str(), 12);
    wm.addParameter(&pServer);
    wm.addParameter(&pPoll);
    wm.addParameter(&pHkEn);
    wm.addParameter(&pHkTanks);
    wm.addParameter(&pHkCode);

    bool paramsSaved = false;
    auto persistPortalParams = [&]() {
        String newUrl = String(pServer.getValue());
        uint32_t newPoll = (uint32_t)strtoul(pPoll.getValue(), nullptr, 10);
        if (newPoll < MIN_POLL_SEC || newPoll > MAX_POLL_SEC) {
            newPoll = DEFAULT_POLL_SEC;
        }
        bool newHkEn = (atoi(pHkEn.getValue()) != 0);
        uint8_t newHkTanks = (uint8_t)constrain(atoi(pHkTanks.getValue()), 1, 4);
        String newHkCode = String(pHkCode.getValue());
        if (!newUrl.isEmpty()) {
            saveConfig(newUrl, newPoll, newHkEn, newHkTanks, newHkCode);
            paramsSaved = true;
        }
    };
    wm.setSaveParamsCallback(persistPortalParams);

    bool ok = false;
    if (forcePortal) {
        // Clear any stale STA connection or leftover SoftAP SSID from previous firmware
        // so ESP32-S3 starts "TankLevel-Setup" cleanly without channel or port conflicts.
        WiFi.softAPdisconnect(true);
        WiFi.disconnect(false, false);
        WiFi.mode(WIFI_OFF);
        delay(150);
        WiFi.mode(WIFI_AP_STA);
        delay(150);
        ui.renderPortal(AP_NAME, "192.168.4.1");
        ok = wm.startConfigPortal(AP_NAME);
    } else {
        WiFi.softAPdisconnect(true);
        ui.renderBoot("Connecting Wi-Fi...", "AP: TankLevel-Setup if failed");
        ok = wm.autoConnect(AP_NAME);
    }

    if (!paramsSaved) {
        persistPortalParams();
    }

    if (forcePortal && (ok || paramsSaved)) {
        // Restart cleanly so HomeKit bridge topology reflects updated settings
        ui.renderBoot("Config Saved", "Restarting...");
        delay(800);
        ESP.restart();
    }

    if (!ok) {
        Serial.println("[WiFi] Portal timed out or failed");
        ui.renderError("Wi-Fi DISCONNECTED", "Press Reset or hold BTN1", serverUrl.c_str());
    } else {
        Serial.printf(
            "[WiFi] Connected! IP=%s Server=%s HK=%d(%u)\n",
            WiFi.localIP().toString().c_str(),
            serverUrl.c_str(),
            hkEnabled ? 1 : 0,
            (unsigned)hkTankCount
        );
    }
}

static int httpRequest(
    const String& url,
    bool isPost,
    const char* postBody,
    String* outPayload,
    uint32_t timeoutMs
) {
    HTTPClient http;
    http.setTimeout(timeoutMs);
    http.setFollowRedirects(HTTPC_STRICT_FOLLOW_REDIRECTS);

    int code = -1;
    bool isHttps = url.startsWith("https://");
    if (isHttps) {
        WiFiClientSecure secureClient;
        // Skip CA pinning so auto-renewed reverse-proxy TLS certs (e.g. Lucky) keep working
        secureClient.setInsecure();
        if (!http.begin(secureClient, url)) {
            return -1;
        }
        if (isPost) {
            http.addHeader("Content-Type", "application/json");
            code = http.POST(postBody ? postBody : "{}");
        } else {
            code = http.GET();
        }
        if (code == HTTP_CODE_OK && outPayload != nullptr) {
            *outPayload = http.getString();
        }
        http.end();
    } else {
        WiFiClient plainClient;
        if (!http.begin(plainClient, url)) {
            return -1;
        }
        if (isPost) {
            http.addHeader("Content-Type", "application/json");
            code = http.POST(postBody ? postBody : "{}");
        } else {
            code = http.GET();
        }
        if (code == HTTP_CODE_OK && outPayload != nullptr) {
            *outPayload = http.getString();
        }
        http.end();
    }
    return code;
}

static bool fetchDisplayData() {
    if (WiFi.status() != WL_CONNECTED) {
        return false;
    }

    String endpoint = serverUrl + "/api/display";
    String payload;
    int code = httpRequest(endpoint, false, nullptr, &payload, 6000);
    if (code != HTTP_CODE_OK) {
        Serial.printf("[HTTP] GET %s failed: %d\n", endpoint.c_str(), code);
        return false;
    }

    JsonDocument doc;
    DeserializationError err = deserializeJson(doc, payload);
    if (err) {
        Serial.printf("[JSON] parse error: %s\n", err.c_str());
        return false;
    }

    DisplayData next;
    next.valid = true;
    next.hasAlarm = doc["has_alarm"] | false;
    strlcpy(next.timeStr, doc["time_str"] | "--:--:--", sizeof(next.timeStr));
    strlcpy(next.scanMode, doc["scan_mode"] | "auto", sizeof(next.scanMode));
    strlcpy(next.driverMode, doc["driver_mode"] | "mock", sizeof(next.driverMode));

    JsonArray arr = doc["tanks"].as<JsonArray>();
    int idx = 0;
    for (JsonObject obj : arr) {
        if (idx >= 4) break;
        TankDisplayItem& item = next.tanks[idx];
        item.slot = obj["slot"] | (idx + 1);
        strlcpy(item.label, obj["label"] | "T?", sizeof(item.label));
        if (!obj["pct"].isNull() && !obj["m"].isNull()) {
            item.hasValue = true;
            item.pct = obj["pct"].as<float>();
            item.meter = obj["m"].as<float>();
        } else {
            item.hasValue = false;
        }
        item.fullMeter = obj["full_m"] | 1.8f;
        item.hi = obj["hi"] | 90.0f;
        item.lo = obj["lo"] | 20.0f;
        strlcpy(item.status, obj["status"] | "unknown", sizeof(item.status));
        idx++;
    }
    next.tankCount = idx;
    currentData = next;
    if (focusTankIndex >= currentData.tankCount) {
        focusTankIndex = 0;
    }
    hasEverFetched = true;
    lastSuccessMs = millis();
    homekitBridge.update(currentData, false);
    return true;
}

static void redraw() {
    bool wifiOk = (WiFi.status() == WL_CONNECTED);
    bool stale = !hasEverFetched || ((millis() - lastSuccessMs) > (pollIntervalSec * 3000UL + 5000UL));
    if (!hasEverFetched) {
        if (!wifiOk) {
            ui.renderError("NO WI-FI", "Reconnecting...", serverUrl.c_str());
        } else {
            ui.renderError("SERVER OFFLINE", "Waiting for /api/display", serverUrl.c_str());
        }
        return;
    }
    ui.renderData(currentData, viewMode, focusTankIndex, wifiOk, stale);
}

static void cycleViewMode() {
    if (currentData.tankCount <= 1) {
        viewMode = ViewMode::OVERVIEW;
        focusTankIndex = 0;
        return;
    }
    if (viewMode == ViewMode::OVERVIEW) {
        viewMode = ViewMode::SINGLE;
        focusTankIndex = 0;
    } else if (viewMode == ViewMode::SINGLE) {
        if (focusTankIndex + 1 < currentData.tankCount) {
            focusTankIndex++;
        } else {
            viewMode = ViewMode::CAROUSEL;
            focusTankIndex = 0;
            lastCarouselMs = millis();
        }
    } else {
        viewMode = ViewMode::OVERVIEW;
        focusTankIndex = 0;
    }
    redraw();
}

static void forceScanAndRefresh() {
    if (!screenOn) {
        setScreenOn(true);
    }

    bool wifiOk = (WiFi.status() == WL_CONNECTED);
    if (hasEverFetched) {
        ui.renderData(currentData, viewMode, focusTankIndex, wifiOk, false, true);
    } else {
        ui.renderBoot("Scanning...", serverUrl.c_str());
    }

    if (wifiOk) {
        String scanEndpoint = serverUrl + "/api/scan";
        int code = httpRequest(scanEndpoint, true, "{}", nullptr, 8000);
        if (code != HTTP_CODE_OK) {
            Serial.printf("[HTTP] POST %s failed: %d\n", scanEndpoint.c_str(), code);
        }
        fetchDisplayData();
    }

    lastPollMs = millis();
    redraw();
}

static void handleButtons() {
    unsigned long now = millis();

    // Button 1 (GPIO0): short = toggle screen on/off, long(5s) = WiFi portal
    bool b1 = digitalRead(PIN_BTN_1);
    if (btn1Prev == HIGH && b1 == LOW) {
        btn1DownMs = now;
        btn1LongHandled = false;
    } else if (b1 == LOW && !btn1LongHandled && (now - btn1DownMs >= LONG_PRESS_MS)) {
        btn1LongHandled = true;
        if (!screenOn) {
            setScreenOn(true);
        }
        // Set one-shot flag and reboot into a clean setup portal before HomeSpan starts
        prefs.begin(NVS_NAMESPACE, false);
        prefs.putBool("force_ap", true);
        prefs.end();
        ui.renderBoot("Entering Setup...", "AP: TankLevel-Setup");
        delay(400);
        ESP.restart();
    } else if (btn1Prev == LOW && b1 == HIGH) {
        if (!btn1LongHandled && (now - btn1DownMs >= DEBOUNCE_MS)) {
            setScreenOn(!screenOn);
        }
    }
    btn1Prev = b1;

    // Button 2 (GPIO14): long(1s) = force scan, short = wake / scan (1 tank) / cycle view (multi)
    bool b2 = digitalRead(PIN_BTN_2);
    if (btn2Prev == HIGH && b2 == LOW) {
        btn2DownMs = now;
        btn2LongHandled = false;
    } else if (b2 == LOW && !btn2LongHandled && (now - btn2DownMs >= SCAN_HOLD_MS)) {
        btn2LongHandled = true;
        forceScanAndRefresh();
    } else if (btn2Prev == LOW && b2 == HIGH) {
        if (!btn2LongHandled && (now - btn2DownMs >= DEBOUNCE_MS)) {
            if (!screenOn) {
                setScreenOn(true);
            } else if (currentData.tankCount <= 1) {
                forceScanAndRefresh();
            } else {
                cycleViewMode();
            }
        }
    }
    btn2Prev = b2;
}

void setup() {
    Serial.begin(115200);
    delay(200);
    Serial.println("\n[BOOT] TankLevel T-Display-S3 starting...");

    // Crucial for LILYGO T-Display-S3 battery/LCD power rail (do NOT pull LOW to turn off screen)
    pinMode(PIN_POWER_ON, OUTPUT);
    digitalWrite(PIN_POWER_ON, HIGH);

    pinMode(PIN_BTN_1, INPUT_PULLUP);
    pinMode(PIN_BTN_2, INPUT_PULLUP);

    ui.begin();
    pinMode(PIN_LCD_BL, OUTPUT);
    digitalWrite(PIN_LCD_BL, HIGH);
    loadConfig();

    // Check and clear one-shot portal flag requested by 5s hold on BTN1
    prefs.begin(NVS_NAMESPACE, false);
    bool forceAp = prefs.getBool("force_ap", false);
    if (forceAp) {
        prefs.putBool("force_ap", false);
    }
    prefs.end();

    ui.renderBoot("Initializing...", serverUrl.c_str());

    startConfigPortal(forceAp);

    if (hkEnabled && WiFi.status() == WL_CONNECTED) {
        char formattedPin[16];
        char pinLine[32];
        formatPairingCode(hkPairingCode, formattedPin, sizeof(formattedPin));
        snprintf(pinLine, sizeof(pinLine), "HK PIN: %s", formattedPin);
        ui.renderBoot("HomeKit Bridge Ready", pinLine);
        delay(1500);
        homekitBridge.begin(
            WiFi.SSID().c_str(),
            WiFi.psk().c_str(),
            hkPairingCode.c_str(),
            hkTankCount
        );
    }

    lastPollMs = 0;
}

void loop() {
    handleButtons();
    homekitBridge.poll();

    unsigned long now = millis();

    // Background Wi-Fi reconnect
    if (WiFi.status() != WL_CONNECTED && (now - lastWifiRetryMs >= 10000UL)) {
        lastWifiRetryMs = now;
        WiFi.reconnect();
    }

    // Pause HTTP polling while screen is OFF only on secondary units without HomeKit
    if (!screenOn && !homekitBridge.isStarted()) {
        delay(10);
        return;
    }

    // Periodic API poll (keeps HomeKit updated even while screen is OFF)
    if (lastPollMs == 0 || (now - lastPollMs >= pollIntervalSec * 1000UL)) {
        lastPollMs = now;
        fetchDisplayData();
        bool stale = !hasEverFetched || ((millis() - lastSuccessMs) > (pollIntervalSec * 3000UL + 5000UL));
        if (stale && homekitBridge.isStarted()) {
            homekitBridge.update(currentData, true);
        }
        if (screenOn) {
            redraw();
        }
    }

    // Carousel rotation (only when screen is ON)
    if (screenOn && viewMode == ViewMode::CAROUSEL && currentData.tankCount > 1) {
        if (now - lastCarouselMs >= CAROUSEL_INTERVAL_MS) {
            lastCarouselMs = now;
            focusTankIndex = (focusTankIndex + 1) % currentData.tankCount;
            redraw();
        }
    }

    delay(10);
}
