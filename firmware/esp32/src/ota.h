#pragma once

// Checks the local OTA server and installs a newer firmware when available.
// Returns true only when an update was installed (the device restarts right after).
bool checkAndApplyOta();
