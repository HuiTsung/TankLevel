#pragma once

#include <Arduino.h>
#include <TFT_eSPI.h>

struct TankDisplayItem {
    int slot = 0;
    char label[12] = "";
    bool hasValue = false;
    float pct = 0.0f;
    float meter = 0.0f;
    float fullMeter = 1.8f;
    float hi = 90.0f;
    float lo = 20.0f;
    char status[16] = "unknown";
};

struct DisplayData {
    bool valid = false;
    bool hasAlarm = false;
    char timeStr[12] = "--:--:--";
    char scanMode[10] = "auto";
    char driverMode[10] = "mock";
    int tankCount = 0;
    TankDisplayItem tanks[4];
};

enum class ViewMode {
    OVERVIEW,   // Auto: single big view if 1 tank, bars if 2-4 tanks
    SINGLE,     // Fixed single tank detail
    CAROUSEL    // Auto-cycle single tank detail
};

class DisplayUI {
public:
    explicit DisplayUI(TFT_eSPI& tft);
    void begin();
    void setDisplayPower(bool on);
    void renderBoot(const char* line1, const char* line2);
    void renderPortal(const char* apName, const char* apIp);
    void renderError(const char* title, const char* detail, const char* serverUrl);
    void renderData(const DisplayData& data, ViewMode mode, int focusIndex, bool wifiOk, bool stale, bool scanning = false);

private:
    TFT_eSPI& _tft;
    TFT_eSprite _spr;

    static bool isAlarm(const char* status);
    static bool isFault(const char* status);
    static uint16_t statusColor(const char* status);
    static const char* statusShortText(const char* status);

    void drawHeader(const DisplayData& data, ViewMode mode, bool wifiOk, bool stale, bool scanning = false);
    void drawSingleTank(const TankDisplayItem& tank, int idx, int total);
    void drawOverviewBars(const DisplayData& data);
};
