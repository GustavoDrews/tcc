#pragma once

class TamperSource {
public:
    virtual ~TamperSource() = default;
    virtual bool read() const = 0;
    virtual bool processCommand(char command) = 0;
};
