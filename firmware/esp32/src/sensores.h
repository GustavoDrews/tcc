#pragma once

#include "medicao.h"

/// ADCs de 12 bits com atenuação para tensão (GPIO35) e corrente (GPIO34).
void iniciarSensores();
/// Amostra os dois sensores e preenche os valores brutos, sem calibração.
bool capturarMedicaoBruta(uint64_t timestamp, MedicaoBruta &medicao);
/// Modo TESTE_SENSOR: diagnóstico pela serial, sem assinatura nem envio.
void iniciarTesteSensor();
void executarTesteSensor();
