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

bool isNewerVersion(const char *current, const char *candidate) {
    uint32_t a[3], b[3];
    if (!parseVersion(current, a) || !parseVersion(candidate, b)) return false;
    for (int i = 0; i < 3; ++i) {
        if (b[i] != a[i]) return b[i] > a[i];
    }
    return false;
}
