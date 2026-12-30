#include "display_ui.h"
#include "config.h"

#include <cstring>

// RGB565 Palette
static constexpr uint16_t COL_BG        = 0x0841; // Deep navy-slate
static constexpr uint16_t COL_CARD      = 0x10A2; // Dark card
static constexpr uint16_t COL_BORDER    = 0x31A6; // Muted border
static constexpr uint16_t COL_TEXT      = 0xFFFF; // White
static constexpr uint16_t COL_MUTED     = 0x9CD3; // Light slate gray
static constexpr uint16_t COL_WATER     = 0x05BF; // Cyan-blue
static constexpr uint16_t COL_WATER_DK  = 0x0395; // Deeper blue
static constexpr uint16_t COL_OK        = 0x07E8; // Emerald green
static constexpr uint16_t COL_WARN      = 0xFD20; // Amber/Orange
static constexpr uint16_t COL_ALARM     = 0xF986; // Coral red
static constexpr uint16_t COL_BADGE_MK  = 0xFE60; // Yellow for mock badge

DisplayUI::DisplayUI(TFT_eSPI& tft) : _tft(tft), _spr(&tft) {}

void DisplayUI::begin() {
    _tft.init();
    _tft.setRotation(3);
    _tft.fillScreen(COL_BG);
    _spr.setColorDepth(16);
    void* ptr = _spr.createSprite(SCREEN_W, SCREEN_H);
    if (ptr == nullptr) {
        Serial.println("[LCD] 16-bit sprite alloc failed, retrying 8-bit");
        _spr.setColorDepth(8);
        ptr = _spr.createSprite(SCREEN_W, SCREEN_H);
    }
    Serial.printf("[LCD] init ok, psram=%d, freeHeap=%u, sprite=%p\n", psramFound(), ESP.getFreeHeap(), ptr);
}

void DisplayUI::setDisplayPower(bool on) {
    if (on) {
        _tft.writecommand(0x11); // SLPOUT
        delay(120);
        _tft.writecommand(0x29); // DISPON
    } else {
        _tft.writecommand(0x28); // DISPOFF
        _tft.writecommand(0x10); // SLPIN
    }
}

bool DisplayUI::isAlarm(const char* status) {
    return strcmp(status, "high_alarm") == 0 ||
           strcmp(status, "low_alarm") == 0 ||
           strcmp(status, "sensor_fault") == 0 ||
           strcmp(status, "comm_error") == 0;
}

bool DisplayUI::isFault(const char* status) {
    return strcmp(status, "sensor_fault") == 0 ||
           strcmp(status, "comm_error") == 0;
}

uint16_t DisplayUI::statusColor(const char* status) {
    if (strcmp(status, "high_alarm") == 0 || strcmp(status, "comm_error") == 0) {
        return COL_ALARM;
    }
    if (strcmp(status, "low_alarm") == 0 || strcmp(status, "sensor_fault") == 0) {
        return COL_WARN;
    }
    if (strcmp(status, "normal") == 0) {
        return COL_WATER;
    }
    return COL_MUTED;
}

const char* DisplayUI::statusShortText(const char* status) {
    if (strcmp(status, "normal") == 0) return "NORMAL";
    if (strcmp(status, "high_alarm") == 0) return "HIGH!";
    if (strcmp(status, "low_alarm") == 0) return "LOW!";
    if (strcmp(status, "sensor_fault") == 0) return "FAULT";
    if (strcmp(status, "comm_error") == 0) return "COMM ERR";
    return "WAIT";
}

void DisplayUI::renderBoot(const char* line1, const char* line2) {
    _spr.fillSprite(COL_BG);
    _spr.drawRoundRect(6, 6, SCREEN_W - 12, SCREEN_H - 12, 10, COL_WATER);

    _spr.setTextDatum(MC_DATUM);
    _spr.setTextColor(COL_WATER, COL_BG);
    _spr.drawString("TANK LEVEL", SCREEN_W / 2, 56, 4);

    _spr.setTextColor(COL_TEXT, COL_BG);
    _spr.drawString(line1, SCREEN_W / 2, 98, 2);

    _spr.setTextColor(COL_MUTED, COL_BG);
    _spr.drawString(line2, SCREEN_W / 2, 126, 2);

    _spr.pushSprite(0, 0);
}

void DisplayUI::renderPortal(const char* apName, const char* apIp) {
    _spr.fillSprite(COL_BG);
    _spr.drawRoundRect(4, 4, SCREEN_W - 8, SCREEN_H - 8, 10, COL_WARN);

    _spr.setTextDatum(TC_DATUM);
    _spr.setTextColor(COL_WARN, COL_BG);
    _spr.drawString("Wi-Fi SETUP MODE", SCREEN_W / 2, 16, 4);

    _spr.setTextColor(COL_TEXT, COL_BG);
    char buf[48];
    snprintf(buf, sizeof(buf), "AP: %s", apName);
    _spr.drawString(buf, SCREEN_W / 2, 62, 2);

    snprintf(buf, sizeof(buf), "Open: http://%s", apIp);
    _spr.setTextColor(COL_WATER, COL_BG);
    _spr.drawString(buf, SCREEN_W / 2, 92, 4);

    _spr.setTextColor(COL_MUTED, COL_BG);
    _spr.drawString("Set Wi-Fi & Server URL on phone", SCREEN_W / 2, 134, 2);

    _spr.pushSprite(0, 0);
}

void DisplayUI::renderError(const char* title, const char* detail, const char* serverUrl) {
    _spr.fillSprite(COL_BG);
    _spr.drawRoundRect(4, 4, SCREEN_W - 8, SCREEN_H - 8, 10, COL_ALARM);

    _spr.setTextDatum(TC_DATUM);
    _spr.setTextColor(COL_ALARM, COL_BG);
    _spr.drawString(title, SCREEN_W / 2, 28, 4);

    _spr.setTextColor(COL_TEXT, COL_BG);
    _spr.drawString(detail, SCREEN_W / 2, 74, 2);

    _spr.setTextColor(COL_MUTED, COL_BG);
    _spr.drawString(serverUrl, SCREEN_W / 2, 104, 2);
    _spr.drawString("Hold BTN1 5s to reconfigure Wi-Fi", SCREEN_W / 2, 134, 2);

    _spr.pushSprite(0, 0);
}

void DisplayUI::drawHeader(const DisplayData& data, ViewMode mode, bool wifiOk, bool stale, bool scanning) {
    uint16_t barCol = data.hasAlarm ? COL_ALARM : COL_CARD;
    _spr.fillRect(0, 0, SCREEN_W, 24, barCol);

    // Left: status dot + mode badge
    uint16_t dotCol = scanning ? COL_WATER : (!wifiOk ? COL_ALARM : (stale ? COL_WARN : COL_OK));
    _spr.fillCircle(12, 12, 4, dotCol);

    _spr.setTextDatum(ML_DATUM);
    _spr.setTextColor(COL_TEXT, barCol);
    if (data.hasAlarm) {
        _spr.drawString("ALARM", 22, 12, 2);
    } else if (strcmp(data.driverMode, "mock") == 0) {
        _spr.setTextColor(COL_BADGE_MK, barCol);
        _spr.drawString("MOCK", 22, 12, 2);
    } else {
        _spr.drawString(strcmp(data.scanMode, "manual") == 0 ? "MANUAL" : "AUTO", 22, 12, 2);
    }

    // Center: view indicator when multiple tanks exist
    _spr.setTextDatum(MC_DATUM);
    _spr.setTextColor(data.hasAlarm ? COL_TEXT : COL_MUTED, barCol);
    if (data.tankCount > 1) {
        const char* modeStr = (mode == ViewMode::CAROUSEL) ? "AUTO-ROTATE" :
                              (mode == ViewMode::SINGLE) ? "DETAIL" : "OVERVIEW";
        _spr.drawString(modeStr, SCREEN_W / 2, 12, 2);
    } else {
        _spr.drawString("TANK LEVEL", SCREEN_W / 2, 12, 2);
    }

    // Right: scanning indicator or server time (HH:MM:SS)
    _spr.setTextDatum(MR_DATUM);
    if (scanning) {
        _spr.setTextColor(data.hasAlarm ? COL_TEXT : COL_WATER, barCol);
        _spr.drawString("SCAN...", SCREEN_W - 8, 12, 2);
    } else {
        _spr.setTextColor(COL_TEXT, barCol);
        _spr.drawString(stale ? "STALE" : data.timeStr, SCREEN_W - 8, 12, 2);
    }
}

void DisplayUI::drawSingleTank(const TankDisplayItem& tank, int idx, int total) {
    bool fault = isFault(tank.status);
    uint16_t col = statusColor(tank.status);
    float pct = (!fault && tank.hasValue) ? constrain(tank.pct, 0.0f, 100.0f) : 0.0f;

    // Tank graphic on left
    const int tx = 20;
    const int ty = 34;
    const int tw = 86;
    const int th = 122;

    // Small cap on top
    _spr.fillRoundRect(tx + 24, ty - 6, 38, 8, 3, COL_BORDER);
    // Outer tank shell
    _spr.fillRoundRect(tx, ty, tw, th, 8, COL_CARD);

    // Inner fill area
    const int ix = tx + 4;
    const int iy = ty + 4;
    const int iw = tw - 8;
    const int ih = th - 8;

    if (fault) {
        _spr.drawLine(ix, iy, ix + iw, iy + ih, COL_ALARM);
        _spr.drawLine(ix + iw, iy, ix, iy + ih, COL_ALARM);
    } else if (pct > 0.0f) {
        int fillH = (int)(ih * (pct / 100.0f));
        int fillY = iy + ih - fillH;
        _spr.fillRoundRect(ix, fillY, iw, fillH, 4, col);
        if (fillH > 6) {
            _spr.fillRect(ix, fillY, iw, 3, COL_TEXT);
        }
    }

    // Hi/Lo alarm reference lines
    int hiY = iy + (int)(ih * (1.0f - constrain(tank.hi, 0.0f, 100.0f) / 100.0f));
    int loY = iy + (int)(ih * (1.0f - constrain(tank.lo, 0.0f, 100.0f) / 100.0f));
    for (int x = ix; x < ix + iw; x += 6) {
        _spr.drawFastHLine(x, hiY, 3, COL_ALARM);
        _spr.drawFastHLine(x, loY, 3, COL_WARN);
    }

    _spr.drawRoundRect(tx, ty, tw, th, 8, isAlarm(tank.status) ? col : COL_BORDER);

    // Right info panel
    const int rx = 124;
    _spr.setTextDatum(TL_DATUM);
    _spr.setTextColor(COL_TEXT, COL_BG);
    char labelBuf[24];
    if (total > 1) {
        snprintf(labelBuf, sizeof(labelBuf), "%s (%d/%d)", tank.label, idx + 1, total);
    } else {
        snprintf(labelBuf, sizeof(labelBuf), "%s", tank.label);
    }
    _spr.drawString(labelBuf, rx, 34, 4);

    // Status pill
    _spr.fillRoundRect(SCREEN_W - 88, 34, 78, 22, 6, col);
    _spr.setTextDatum(MC_DATUM);
    _spr.setTextColor(COL_BG, col);
    _spr.drawString(statusShortText(tank.status), SCREEN_W - 49, 45, 2);

    // Big percentage
    _spr.setTextDatum(ML_DATUM);
    _spr.setTextColor(fault ? COL_ALARM : col, COL_BG);
    if (!fault && tank.hasValue) {
        char pctBuf[16];
        snprintf(pctBuf, sizeof(pctBuf), "%.1f", tank.pct);
        int w = _spr.drawString(pctBuf, rx, 94, 6);
        _spr.setTextColor(COL_MUTED, COL_BG);
        _spr.drawString("%", rx + w + 4, 100, 4);
    } else {
        _spr.drawString("--.-%", rx, 94, 6);
    }

    // Meter height
    _spr.setTextDatum(BL_DATUM);
    _spr.setTextColor(COL_TEXT, COL_BG);
    char mBuf[32];
    if (!fault && tank.hasValue) {
        snprintf(mBuf, sizeof(mBuf), "%.2fm / %.2fm", tank.meter, tank.fullMeter);
    } else {
        snprintf(mBuf, sizeof(mBuf), "-- m / %.2fm", tank.fullMeter);
    }
    _spr.drawString(mBuf, rx, 150, 4);

    // Footer micro hint
    _spr.setTextDatum(BR_DATUM);
    _spr.setTextColor(COL_MUTED, COL_BG);
    char limBuf[24];
    snprintf(limBuf, sizeof(limBuf), "L:%.0f H:%.0f", tank.lo, tank.hi);
    _spr.drawString(limBuf, SCREEN_W - 10, 162, 1);
}

void DisplayUI::drawOverviewBars(const DisplayData& data) {
    int count = constrain(data.tankCount, 1, 4);
    const int margin = 8;
    const int gap = 6;
    int cardW = (SCREEN_W - margin * 2 - gap * (count - 1)) / count;
    const int cardY = 30;
    const int cardH = SCREEN_H - cardY - 6;

    for (int i = 0; i < count; i++) {
        const auto& t = data.tanks[i];
        int x = margin + i * (cardW + gap);
        bool fault = isFault(t.status);
        bool alarm = isAlarm(t.status);
        uint16_t col = statusColor(t.status);

        _spr.fillRoundRect(x, cardY, cardW, cardH, 6, COL_CARD);
        _spr.drawRoundRect(x, cardY, cardW, cardH, 6, alarm ? col : COL_BORDER);

        // Label
        _spr.setTextDatum(TC_DATUM);
        _spr.setTextColor(COL_TEXT, COL_CARD);
        _spr.drawString(t.label, x + cardW / 2, cardY + 6, 2);

        // Mini bar inside
        int barX = x + 12;
        int barY = cardY + 26;
        int barW = cardW - 24;
        int barH = 62;
        _spr.fillRoundRect(barX, barY, barW, barH, 4, COL_BG);

        if (fault) {
            _spr.drawLine(barX + 2, barY + 2, barX + barW - 2, barY + barH - 2, COL_ALARM);
            _spr.drawLine(barX + barW - 2, barY + 2, barX + 2, barY + barH - 2, COL_ALARM);
        } else if (t.hasValue) {
            float pct = constrain(t.pct, 0.0f, 100.0f);
            int fillH = (int)((barH - 4) * (pct / 100.0f));
            if (fillH > 0) {
                _spr.fillRoundRect(barX + 2, barY + barH - 2 - fillH, barW - 4, fillH, 2, col);
            }
        }
        _spr.drawRoundRect(barX, barY, barW, barH, 4, COL_BORDER);

        // Percentage text
        _spr.setTextDatum(TC_DATUM);
        _spr.setTextColor(fault ? COL_ALARM : col, COL_CARD);
        char buf[16];
        if (!fault && t.hasValue) {
            snprintf(buf, sizeof(buf), "%.0f%%", t.pct);
        } else {
            snprintf(buf, sizeof(buf), "ERR");
        }
        _spr.drawString(buf, x + cardW / 2, cardY + 95, 4);

        // Meter text
        _spr.setTextColor(COL_MUTED, COL_CARD);
        if (!fault && t.hasValue) {
            snprintf(buf, sizeof(buf), "%.2fm", t.meter);
        } else {
            snprintf(buf, sizeof(buf), "%s", statusShortText(t.status));
        }
        _spr.drawString(buf, x + cardW / 2, cardY + 118, 2);
    }
}

void DisplayUI::renderData(const DisplayData& data, ViewMode mode, int focusIndex, bool wifiOk, bool stale, bool scanning) {
    _spr.fillSprite(COL_BG);

    // Outer alarm border flash
    drawHeader(data, mode, wifiOk, stale, scanning);

    if (data.tankCount == 0) {
        _spr.setTextDatum(MC_DATUM);
        _spr.setTextColor(COL_MUTED, COL_BG);
        _spr.drawString("No tanks enabled", SCREEN_W / 2, SCREEN_H / 2 + 8, 4);
    } else if (data.tankCount == 1) {
        drawSingleTank(data.tanks[0], 0, 1);
    } else if (mode == ViewMode::OVERVIEW) {
        drawOverviewBars(data);
    } else {
        int safeIdx = focusIndex % data.tankCount;
        if (safeIdx < 0) safeIdx = 0;
        drawSingleTank(data.tanks[safeIdx], safeIdx, data.tankCount);
    }

    if (data.hasAlarm) {
        _spr.drawRect(0, 0, SCREEN_W, SCREEN_H, COL_ALARM);
        _spr.drawRect(1, 1, SCREEN_W - 2, SCREEN_H - 2, COL_ALARM);
    }

    _spr.pushSprite(0, 0);
}
