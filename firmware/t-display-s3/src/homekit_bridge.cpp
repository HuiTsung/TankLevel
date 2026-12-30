#include "homekit_bridge.h"

#include <HomeSpan.h>
#include <cmath>
#include <cstring>

struct TankHumidityService : Service::HumiditySensor {
    SpanCharacteristic* humidity;
    SpanCharacteristic* active;
    SpanCharacteristic* fault;
    float lastPct = -1.0f;
    bool lastActive = false;
    uint8_t lastFault = 1;

    TankHumidityService() : Service::HumiditySensor() {
        humidity = new Characteristic::CurrentRelativeHumidity(0.0);
        humidity->setRange(0, 100);
        active = new Characteristic::StatusActive(false);
        fault = new Characteristic::StatusFault(1);
    }

    void apply(bool isActive, bool isFault, float pct) {
        uint8_t faultVal = isFault ? 1 : 0;
        if (lastActive != isActive) {
            active->setVal(isActive);
            lastActive = isActive;
        }
        if (lastFault != faultVal) {
            fault->setVal(faultVal);
            lastFault = faultVal;
        }
        if (isActive && !isFault) {
            float clamped = constrain(pct, 0.0f, 100.0f);
            if (lastPct < 0.0f || fabsf(clamped - lastPct) >= 0.5f) {
                humidity->setVal(clamped);
                lastPct = clamped;
            }
        }
    }
};

struct TankAlarmService : Service::LeakSensor {
    SpanCharacteristic* leak;
    SpanCharacteristic* active;
    SpanCharacteristic* fault;
    bool lastActive = false;
    uint8_t lastFault = 1;
    uint8_t lastLeak = 0;

    TankAlarmService() : Service::LeakSensor() {
        leak = new Characteristic::LeakDetected(Characteristic::LeakDetected::NOT_DETECTED);
        active = new Characteristic::StatusActive(false);
        fault = new Characteristic::StatusFault(1);
    }

    void apply(bool isActive, bool isFault, bool isAlarm) {
        uint8_t faultVal = isFault ? 1 : 0;
        uint8_t leakVal = isAlarm ? Characteristic::LeakDetected::DETECTED
                                  : Characteristic::LeakDetected::NOT_DETECTED;
        if (lastActive != isActive) {
            active->setVal(isActive);
            lastActive = isActive;
        }
        if (lastFault != faultVal) {
            fault->setVal(faultVal);
            lastFault = faultVal;
        }
        if (lastLeak != leakVal) {
            leak->setVal(leakVal);
            lastLeak = leakVal;
        }
    }
};

static bool statusIsAlarm(const char* status) {
    return strcmp(status, "high_alarm") == 0 ||
           strcmp(status, "low_alarm") == 0 ||
           strcmp(status, "sensor_fault") == 0 ||
           strcmp(status, "comm_error") == 0;
}

static bool statusIsFault(const char* status) {
    return strcmp(status, "sensor_fault") == 0 ||
           strcmp(status, "comm_error") == 0 ||
           strcmp(status, "unknown") == 0;
}

void HomeKitBridge::begin(
    const char* ssid,
    const char* password,
    const char* pairingCode,
    uint8_t tankCount
) {
    if (_started) return;

    _tankCount = (uint8_t)constrain((int)tankCount, 1, 4);

    homeSpan.setLogLevel(0);
    // Use dedicated HAP port to avoid conflicting with WiFiManager on port 80
    // (Apple HomeKit discovers the port automatically via mDNS SRV record).
    homeSpan.setPortNum(1201);
    homeSpan.setWifiCredentials(ssid, password);
    homeSpan.setPairingCode(pairingCode);
    homeSpan.begin(Category::Bridges, "TankLevel Bridge");

    // Accessory 1: Bridge metadata
    new SpanAccessory();
      new Service::AccessoryInformation();
        new Characteristic::Identify();
        new Characteristic::Name("TankLevel Bridge");
        new Characteristic::Manufacturer("TankLevel");
        new Characteristic::Model("T-Display-S3");
        new Characteristic::SerialNumber("TL-BRIDGE-01");
        new Characteristic::FirmwareRevision("1.2.0");

    // Bridged tank accessories (1..4)
    for (uint8_t i = 0; i < _tankCount; i++) {
        char nameBuf[24];
        char serialBuf[20];
        snprintf(nameBuf, sizeof(nameBuf), "Water Tank %u", (unsigned)(i + 1));
        snprintf(serialBuf, sizeof(serialBuf), "TL-TANK-%u", (unsigned)(i + 1));

        new SpanAccessory();
          new Service::AccessoryInformation();
            new Characteristic::Identify();
            new Characteristic::Name(nameBuf);
            new Characteristic::Manufacturer("TankLevel");
            new Characteristic::Model("LoRa-4-20mA");
            new Characteristic::SerialNumber(serialBuf);
            new Characteristic::FirmwareRevision("1.2.0");

          _humidityServices[i] = new TankHumidityService();
          _alarmServices[i] = new TankAlarmService();
    }

    _started = true;
    Serial.printf("[HomeKit] Bridge started for %u tank(s), pairing code configured\n", (unsigned)_tankCount);
}

void HomeKitBridge::poll() {
    if (_started) {
        homeSpan.poll();
    }
}

void HomeKitBridge::update(const DisplayData& data, bool stale) {
    if (!_started) return;

    for (uint8_t i = 0; i < _tankCount; i++) {
        if (_humidityServices[i] == nullptr || _alarmServices[i] == nullptr) {
            continue;
        }
        if (stale || !data.valid) {
            _humidityServices[i]->apply(false, true, 0.0f);
            _alarmServices[i]->apply(false, true, false);
            continue;
        }

        // Prefer matching by slot number (1..4), falling back to positional index
        const TankDisplayItem* matched = nullptr;
        int targetSlot = (int)i + 1;
        for (int j = 0; j < data.tankCount; j++) {
            if (data.tanks[j].slot == targetSlot) {
                matched = &data.tanks[j];
                break;
            }
        }
        if (matched == nullptr && i < data.tankCount) {
            matched = &data.tanks[i];
        }

        if (matched == nullptr) {
            _humidityServices[i]->apply(false, false, 0.0f);
            _alarmServices[i]->apply(false, false, false);
            continue;
        }

        bool fault = statusIsFault(matched->status) || !matched->hasValue;
        bool alarm = statusIsAlarm(matched->status);
        _humidityServices[i]->apply(true, fault, matched->hasValue ? matched->pct : 0.0f);
        _alarmServices[i]->apply(true, fault, alarm);
    }
}
