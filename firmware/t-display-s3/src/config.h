#pragma once

#include <Arduino.h>

// LILYGO T-Display-S3 hardware pins
static constexpr uint8_t PIN_POWER_ON = 15;   // Must drive HIGH for LCD power
static constexpr uint8_t PIN_LCD_BL   = 38;   // Backlight control pin (digital HIGH/LOW)
static constexpr uint8_t PIN_BTN_1    = 0;    // Left/Boot button: short=screen on/off, long(5s)=WiFi portal
static constexpr uint8_t PIN_BTN_2    = 14;   // Right button: short=scan(1 tank)/view(multi), long(1s)=force scan

// Display geometry (landscape rotation=3)
static constexpr int SCREEN_W = 320;
static constexpr int SCREEN_H = 170;

// WiFiManager captive portal settings
static constexpr const char* AP_NAME = "TankLevel-Setup";
static constexpr const char* NVS_NAMESPACE = "tankcfg";

// Defaults
static constexpr const char* DEFAULT_SERVER_URL = "http://192.168.100.10:8080";
static constexpr uint32_t DEFAULT_POLL_SEC = 5;
static constexpr uint32_t MIN_POLL_SEC = 2;
static constexpr uint32_t MAX_POLL_SEC = 300;
static constexpr uint32_t CAROUSEL_INTERVAL_MS = 5000;
static constexpr uint32_t LONG_PRESS_MS = 5000;
static constexpr uint32_t SCAN_HOLD_MS = 1000;
static constexpr uint32_t DEBOUNCE_MS = 50;

// Backlight is controlled via digitalWrite HIGH/LOW to match TFT_eSPI::init()

// Apple HomeKit (HomeSpan) defaults
// Set DEFAULT_HK_ENABLED to false (or set "0" in WiFiManager portal) on secondary displays
// so multiple T-Display-S3 units do not register duplicate tanks in Apple Home.
static constexpr bool DEFAULT_HK_ENABLED = true;
static constexpr uint8_t DEFAULT_HK_TANKS = 1;
static constexpr const char* DEFAULT_HK_CODE = "46637726"; // Pairing PIN: 466-37-726
