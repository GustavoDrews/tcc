#!/usr/bin/env python3
"""Calcula os fatores de calibração a partir dos logs seriais do modo TESTE_SENSOR.

Uso:
  calibrar.py --off off.log --on on.log --vref 221.4 --iref 0.178 [--voltas 5]
  calibrar.py --off off.log --on on.log --vref 221.4 --watts-lampada 40 [--voltas 5]
  calibrar.py --autoteste

--iref: corrente de referência medida no shunt (V_shunt / R).
--watts-lampada: sem shunt, estima a corrente pela lâmpada incandescente: P = W·(V/220)^1,6; I = P/V.
--voltas: voltas do fio da carga pelo ZMCT103C; o fator final vale para 1 volta.

Lê os rótulos do firmware 2.0 e os do 1.x, que estão nos logs de calibracao/.
"""

import argparse
import math
import re
import statistics
import sys

PADROES = {
    "tensao": re.compile(r"^(?:Tensão RMS bruta|Voltage RMS raw): ([-\d.]+) ADC"),
    "corrente": re.compile(r"^(?:Corrente RMS bruta|Current RMS raw): ([-\d.]+) ADC"),
    "potencia": re.compile(r"^(?:Potência ativa|Active Power): ([-\d.]+) ADC\^2"),
}


def medias(linhas):
    valores = {chave: [] for chave in PADROES}
    for linha in linhas:
        for chave, padrao in PADROES.items():
            encontrado = padrao.match(linha.strip())
            if encontrado:
                valores[chave].append(float(encontrado.group(1)))
    if not all(valores.values()):
        raise ValueError("log sem leituras do TESTE_SENSOR")
    return {chave: statistics.mean(amostras) for chave, amostras in valores.items()} | {"quantidade": len(valores["tensao"])}


def corrente_lampada(watts_lampada, vref):
    return watts_lampada * (vref / 220.0) ** 1.6 / vref


def calibrar(off, on, vref, iref, voltas):
    fator_tensao = vref / on["tensao"]
    # O ruído sem carga não tem correlação com o sinal, então sai em quadratura.
    sinal_corrente = math.sqrt(max(on["corrente"] ** 2 - off["corrente"] ** 2, 0.0))
    fator_corrente = iref * voltas / sinal_corrente
    potencia = on["potencia"] * fator_tensao * fator_corrente / voltas
    potencia_off = off["potencia"] * fator_tensao * fator_corrente
    return {
        "fator_tensao": fator_tensao,
        "fator_corrente": fator_corrente,
        "potencia_w": potencia,
        "potencia_ref_w": vref * iref,
        "erro_potencia_pct": (potencia / (vref * iref) - 1.0) * 100.0,
        "potencia_off_w": potencia_off,
    }


def autoteste():
    off = medias(["Tensão RMS bruta: 400 ADC", "Corrente RMS bruta: 21 ADC", "Potência ativa: 0 ADC^2 [BRUTA/PROVISÓRIA]"])
    on = medias(["Tensão RMS bruta: 400 ADC", "Corrente RMS bruta: 190 ADC", "Potência ativa: 73500 ADC^2 [BRUTA/PROVISÓRIA]",
                 "Potência ativa: 999 W [CALIBRADA]"])
    antigo = medias(["Voltage RMS raw: 400 ADC", "Current RMS raw: 190 ADC", "Active Power: 73500 ADC^2 [RAW/PROVISIONAL]"])
    assert antigo == on
    resultado = calibrar(off, on, vref=220.0, iref=40.0 / 220.0, voltas=1)
    assert abs(resultado["fator_tensao"] - 0.55) < 1e-9
    assert abs(resultado["fator_corrente"] * math.sqrt(190**2 - 21**2) - 40.0 / 220.0) < 1e-9
    assert abs(corrente_lampada(40.0, 220.0) - 40.0 / 220.0) < 1e-12
    cinco = calibrar(off, {**on, "corrente": 950, "potencia": 367500}, 220.0, 40.0 / 220.0, voltas=5)
    assert abs(cinco["potencia_w"] - 5 * 73500 * 0.55 * cinco["fator_corrente"] / 5) < 1e-9
    print("autoteste ok")


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--autoteste", action="store_true")
    parser.add_argument("--off")
    parser.add_argument("--on")
    parser.add_argument("--vref", type=float)
    referencia = parser.add_mutually_exclusive_group()
    referencia.add_argument("--iref", type=float)
    referencia.add_argument("--watts-lampada", type=float)
    parser.add_argument("--voltas", type=int, default=1)
    args = parser.parse_args()

    if args.autoteste:
        autoteste()
        return
    if not (args.off and args.on and args.vref and (args.iref or args.watts_lampada)) or args.voltas < 1:
        parser.error("informe --off, --on, --vref e --iref ou --watts-lampada (--voltas >= 1)")

    with open(args.off, encoding="utf-8", errors="replace") as arquivo:
        off = medias(arquivo)
    with open(args.on, encoding="utf-8", errors="replace") as arquivo:
        on = medias(arquivo)
    iref = args.iref if args.iref else corrente_lampada(args.watts_lampada, args.vref)
    if on["potencia"] < 0:
        sys.exit("potência ativa negativa: inverta o sentido do fio no ZMCT103C e colete de novo")

    resultado = calibrar(off, on, args.vref, iref, args.voltas)
    print(f"leituras: off={off['quantidade']} on={on['quantidade']}")
    print(f"médias ON: V={on['tensao']:.3f} ADC  I={on['corrente']:.3f} ADC  P={on['potencia']:.1f} ADC^2")
    print(f"médias OFF: I={off['corrente']:.3f} ADC  P={off['potencia']:.1f} ADC^2")
    print(f"I_ref = {iref:.4f} A ({'shunt' if args.iref else 'nominal da lâmpada'}), voltas = {args.voltas}")
    print(f"fatorCalibracaoTensao = {resultado['fator_tensao']:.6f}")
    print(f"fatorCalibracaoCorrente = {resultado['fator_corrente']:.8f}")
    print(f"potência calculada {resultado['potencia_w']:.2f} W vs referência {resultado['potencia_ref_w']:.2f} W "
          f"({resultado['erro_potencia_pct']:+.2f} %)")
    print(f"potência sem carga: {resultado['potencia_off_w']:.3f} W")


if __name__ == "__main__":
    main()
