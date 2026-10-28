#!/usr/bin/env python3
"""Calcula os fatores de calibração a partir de logs seriais do modo SENSOR_TEST.

Uso:
  calibrate.py --off off.log --on on.log --vref 221.4 --iref 0.178 [--turns 5]
  calibrate.py --off off.log --on on.log --vref 221.4 --lamp-watts 40 [--turns 5]
  calibrate.py --self-test

--iref: corrente de referência medida pelo shunt (V_shunt / R).
--lamp-watts: sem shunt, estima a corrente pela lâmpada incandescente: P = W·(V/220)^1,6; I = P/V.
--turns: voltas do fio da carga pelo ZMCT103C; o fator final vale para 1 volta.
"""

import argparse
import math
import re
import statistics
import sys

PATTERNS = {
    "voltage": re.compile(r"^Voltage RMS raw: ([-\d.]+) ADC"),
    "current": re.compile(r"^Current RMS raw: ([-\d.]+) ADC"),
    "power": re.compile(r"^Active Power: ([-\d.]+) ADC\^2"),
}


def averages(lines):
    values = {key: [] for key in PATTERNS}
    for line in lines:
        for key, pattern in PATTERNS.items():
            match = pattern.match(line.strip())
            if match:
                values[key].append(float(match.group(1)))
    if not all(values.values()):
        raise ValueError("log sem leituras do SENSOR_TEST")
    return {key: statistics.mean(samples) for key, samples in values.items()} | {"count": len(values["voltage"])}


def lamp_current(lamp_watts, vref):
    return lamp_watts * (vref / 220.0) ** 1.6 / vref


def calibrate(off, on, vref, iref, turns):
    voltage_factor = vref / on["voltage"]
    # Ruído sem carga é descorrelacionado do sinal: remove em quadratura.
    current_signal = math.sqrt(max(on["current"] ** 2 - off["current"] ** 2, 0.0))
    current_factor = iref * turns / current_signal
    power = on["power"] * voltage_factor * current_factor / turns
    power_off = off["power"] * voltage_factor * current_factor
    return {
        "voltageFactor": voltage_factor,
        "currentFactor": current_factor,
        "power_w": power,
        "power_ref_w": vref * iref,
        "power_error_pct": (power / (vref * iref) - 1.0) * 100.0,
        "power_off_w": power_off,
    }


def self_test():
    off = averages(["Voltage RMS raw: 400 ADC", "Current RMS raw: 21 ADC", "Active Power: 0 ADC^2"])
    on = averages(["Voltage RMS raw: 400 ADC", "Current RMS raw: 190 ADC", "Active Power: 73500 ADC^2"])
    result = calibrate(off, on, vref=220.0, iref=40.0 / 220.0, turns=1)
    assert abs(result["voltageFactor"] - 0.55) < 1e-9
    assert abs(result["currentFactor"] * math.sqrt(190**2 - 21**2) - 40.0 / 220.0) < 1e-9
    assert abs(lamp_current(40.0, 220.0) - 40.0 / 220.0) < 1e-12
    five = calibrate(off, {**on, "current": 950, "power": 367500}, 220.0, 40.0 / 220.0, turns=5)
    assert abs(five["power_w"] - 5 * 73500 * 0.55 * five["currentFactor"] / 5) < 1e-9
    print("self-test ok")


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--self-test", action="store_true")
    parser.add_argument("--off")
    parser.add_argument("--on")
    parser.add_argument("--vref", type=float)
    reference = parser.add_mutually_exclusive_group()
    reference.add_argument("--iref", type=float)
    reference.add_argument("--lamp-watts", type=float)
    parser.add_argument("--turns", type=int, default=1)
    args = parser.parse_args()

    if args.self_test:
        self_test()
        return
    if not (args.off and args.on and args.vref and (args.iref or args.lamp_watts)) or args.turns < 1:
        parser.error("informe --off, --on, --vref e --iref ou --lamp-watts (--turns >= 1)")

    with open(args.off, encoding="utf-8", errors="replace") as file:
        off = averages(file)
    with open(args.on, encoding="utf-8", errors="replace") as file:
        on = averages(file)
    iref = args.iref if args.iref else lamp_current(args.lamp_watts, args.vref)
    if on["power"] < 0:
        sys.exit("potência ativa negativa: inverta o sentido do fio no ZMCT103C e colete de novo")

    result = calibrate(off, on, args.vref, iref, args.turns)
    print(f"leituras: off={off['count']} on={on['count']}")
    print(f"médias ON: V={on['voltage']:.3f} ADC  I={on['current']:.3f} ADC  P={on['power']:.1f} ADC^2")
    print(f"médias OFF: I={off['current']:.3f} ADC  P={off['power']:.1f} ADC^2")
    print(f"I_ref = {iref:.4f} A ({'shunt' if args.iref else 'nominal da lâmpada'}), voltas = {args.turns}")
    print(f"voltageCalibrationFactor = {result['voltageFactor']:.6f}")
    print(f"currentCalibrationFactor = {result['currentFactor']:.8f}")
    print(f"potência calculada {result['power_w']:.2f} W vs referência {result['power_ref_w']:.2f} W "
          f"({result['power_error_pct']:+.2f} %)")
    print(f"potência sem carga: {result['power_off_w']:.3f} W")


if __name__ == "__main__":
    main()
