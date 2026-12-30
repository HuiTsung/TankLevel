#pragma once

#include <Arduino.h>

#include "display_ui.h"

struct TankHumidityService;
struct TankAlarmService;

class HomeKitBridge {
public:
    void begin(const char* ssid, const char* password, const char* pairingCode, uint8_t tankCount);
    void poll();
    void update(const DisplayData& data, bool stale);
    bool isStarted() const { return _started; }

private:
    bool _started = false;
    uint8_t _tankCount = 0;
    TankHumidityService* _humidityServices[4] = {nullptr, nullptr, nullptr, nullptr};
    TankAlarmService* _alarmServices[4] = {nullptr, nullptr, nullptr, nullptr};
};
