#include "ota_version.h"

bool parseVersion(const char *text, uint32_t out[3]) {
    if (text == nullptr) return false;
    for (int part = 0; part < 3; ++part) {
        if (*text < '0' || *text > '9') return false;
        uint32_t value = 0;
        while (*text >= '0' && *text <= '9') {
            value = value * 10 + static_cast<uint32_t>(*text - '0');
            if (value > 99999) return false;
            ++text;
        }
        out[part] = value;
        if (part < 2) {
            if (*text != '.') return false;
            ++text;
        }
    }
    return *text == '\0';
}

uint32_t encodeVersion(const char *text) {
    uint32_t parts[3];
    if (!parseVersion(text, parts) || parts[1] > 99 || parts[2] > 99) return 0;
    return parts[0] * 10000 + parts[1] * 100 + parts[2];
}

bool shouldInstallFirmware(uint32_t running, uint32_t target, uint32_t targetSecurityVersion, uint32_t securityFloor,
                           uint32_t failedVersion) {
    return target != 0 && target != running && target != failedVersion && targetSecurityVersion >= securityFloor;
}

uint32_t otaRetryDelaySeconds(uint32_t failures) {
    constexpr uint32_t firstDelaySeconds = 10 * 60;
    constexpr uint32_t maximumDelaySeconds = 6 * 60 * 60;
    uint32_t delaySeconds = firstDelaySeconds;
    for (uint32_t failure = 1; failure < failures && delaySeconds < maximumDelaySeconds; ++failure) {
        delaySeconds *= 2;
    }
    return delaySeconds < maximumDelaySeconds ? delaySeconds : maximumDelaySeconds;
}

bool otaRetryDue(uint32_t target, uint32_t retryVersion, uint32_t retryAtEpoch, uint32_t nowEpoch) {
    return target != retryVersion || nowEpoch >= retryAtEpoch;
}
