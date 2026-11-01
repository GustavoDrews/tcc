# Firmware seguro ESP32

Firmware de medição, identidade e autenticação de leituras do TCC. TLS protege o canal ESP32 → Oracle. **Não há atualização remota (OTA):** cada ESP32 recebe um firmware gravado por USB e certificado; a versão (`VERSAO_FIRMWARE`, hoje `2.0.0`) é só informativa e é registrada no cadastro do medidor. O intervalo de envio é fixo (`INTERVALO_ENVIO_MS`, 24 h).

## Arquitetura

`main.cpp` coordena boot, Wi-Fi, NTP, modos de medição, comandos seriais, o ciclo de medição (a cada 5 s), o envio periódico e a consulta de configuração remota (a cada 5 min).

| Módulo | Responsabilidade |
|---|---|
| `config.h` | Constantes do protótipo e valores sobrescrevíveis por `segredos.h` ou `-D` (versão informativa, hosts, portas, períodos, modo) |
| `calibracao.h` | `ConfigCalibracao` e o gate `calibracaoValida` que libera o modo `REAL` |
| `identidade.*` | Device ID fixo, identidade Ed25519 e estado de provisionamento na NVS (namespace `identidade`) |
| `estado_provisionamento.*` | Máquina de estados `NAO_PROVISIONADO` → `PROVISIONADO` → `TLS_PROVISIONADO` |
| `identidade_tls.*` | Chave cliente ECDSA P-256, CSR, certificado e fingerprint; identidade TLS separada da Ed25519 |
| `protocolo_ativacao.*` | Texto canônico (`tcc-ativacao-v1`) e JSON da ativação |
| `armazenamento_sequencia.*` | Sequência monotônica persistente e estado do agendador (namespace `energia`) |
| `agendador_envio.*` | Quando enviar (período, violação, reenvio), contador cumulativo e checkpoints; sem dependência do Arduino |
| `protocolo.*` | Serialização canônica da leitura, SHA-256, assinatura e JSON |
| `cripto.*` | Chamada à biblioteca `rweather/Crypto` (Ed25519) |
| `medicao.*` | Tipos RAW e calibrado, conversão calibrada e valores simulados |
| `calculo_sensores.*` | Offset, RMS, potência, fator de potência e energia |
| `sensores.*` | Aquisição ADC e relatório serial, isolados do protocolo e do Oracle |
| `violacao.h`, `simulador_violacao.*` | Fonte de violação (hoje só o simulador por serial) |
| `transporte.*` | Wi-Fi, gate de NTP, HTTPS de bootstrap e mTLS obrigatório em `POST /leituras` e `POST /config-dispositivo` (consulta da trava de violação) |

Hardware alvo: ESP32-WROOM-32 / DOIT ESP32 DEVKIT V1. Placa configurada no PlatformIO: `esp32dev` (compatível com a DOIT DevKit V1).

## Requisitos e configuração

Instale o PlatformIO CLI (o CI usa `platformio==6.2.0`) ou a extensão PlatformIO. Copie a configuração local:

```sh
cp src/segredos.example.h.template src/segredos.h
```

Edite `src/segredos.h` com SSID, senha do Wi-Fi e endereços/nomes TLS do Oracle. `segredos.h` é ignorado pelo Git; o template versionado contém somente placeholders. Nunca coloque chave privada nesse arquivo. `ID_MEDIDOR` (padrão 1) também pode ser definido ali; na VPS, o ESP32-001 usa o medidor 4, porque o DadosIniciais ocupa 1 a 3.

Gere o certificado do servidor no Oracle e copie somente a Server CA pública para a trust anchor local:

```sh
cd services/oracle
CERT_SAN='IP:192.168.0.110,DNS:oracle.local' ./scripts/gerar-certs-dev.sh
```

Copie `services/oracle/certs/ca.crt` para `src/ca_tls.h` conforme `src/ca_tls.example.h`. O arquivo é ignorado pelo Git. Sem ele, o build usa o exemplo vazio e a conexão TLS falha (nunca cai para modo inseguro). O firmware nunca recebe a chave privada da Server CA, do servidor ou da Client CA. O certificado de servidor precisa conter SAN para `ORACLE_HOST`; mudar o IP exige gerar o certificado novamente.

## Modos de firmware

`Config::modoFirmware`, em `src/config.h`, define `TESTE_SENSOR`, `SIMULACAO` ou `REAL`. O valor versionado é `SIMULACAO`; use `TESTE_SENSOR` durante a validação de hardware.

### TESTE_SENSOR

Inicializa os sensores e imprime diagnóstico serial. Produz `MedicaoBruta` com valores ADC, potência em domínio bruto e energia provisória em ADC²·h. Não cria `Medicao` oficial, não assina e não faz POST para o Oracle nem para a blockchain. Fatores `1.0` são provisórios e não significam calibração física.

### SIMULACAO

Mantém o fluxo validado: `Medicao` simulada em unidades físicas, serialização canônica, hash SHA-256, assinatura Ed25519, HTTPS para o Oracle e processamento posterior na blockchain. Não depende dos sensores nem da calibração.

A carga simulada é constante (220 V, 1 A, 220 W, FP 1,0). A energia não é fixa: a cada medição o firmware soma `220 W × tempo real decorrido` ao contador cumulativo, que é persistido na NVS. Dois relatórios consecutivos mostram contadores diferentes e consumo positivo (220 Wh por hora).

### Cadência de envio

Medição (5 s), checkpoint do contador na NVS (5 min), relatório ao Oracle (24 h) e consulta de configuração remota (5 min) são independentes. O relatório periódico e a exceção imediata de violação são decididos por `src/agendador_envio.cpp` (sem dependência do Arduino, testado em `test/test_agendador`). O período é fixo no firmware (desde a `v0.24.0` não muda on-chain). Para demonstração com período compilado curto:

```sh
PLATFORMIO_BUILD_FLAGS="-D INTERVALO_ENVIO_MS=30000" pio run -e esp32dev -t upload
```

Valores abaixo de 1 s (relatório) ou 1 min (checkpoint) falham na compilação. Semântica do período, violação pendente e códigos de resposta: [`docs/protocol/esp32-oracle.md`](../../docs/protocol/esp32-oracle.md#cadência-medição-envio-e-escrita-on-chain).

Logs de boot mostram o estado restaurado:

```text
[ENERGIA] Contador restaurado: 5280.611 Wh
[ENVIO] Intervalo: 86400 s, epoch do último envio: 1791234567
[VIOLACAO] Aviso pendente: não, confirmada on-chain: não
```

### REAL

Modo atual do protótipo (calibração de bancada). Coleta os sensores em `MedicaoBruta`, converte usando `ConfigCalibracao`, assina e envia somente quando `calibracaoValida` é `true`. Com `false`, imprime:

```text
[MEDICAO] Calibração não validada
[MEDICAO] Envio de medição real desativado
```

Nesse estado não cria nem envia `Medicao` oficial ao Oracle nem à blockchain. A consulta da trava de violação continua ativa, para que o dispositivo limpe a trava local quando a distribuidora regulariza o medidor.

## Comandos seriais

No Serial Monitor (115200 baud), cada comando seguido de Enter:

| Comando | Efeito |
|---|---|
| `e:<token>` | Inicia a ativação com o token de uso único (64 caracteres hex) gerado no Oracle |
| `c:<certificado-base64>` | Importa o certificado de cliente assinado offline (só após a ativação Ed25519) |
| `o` | Força a consulta de configuração remota (`/config-dispositivo`) imediatamente |
| `t` | Alterna o simulador de violação entre NORMAL e DETECTADA |
| `r` | Mostra o estado atual do simulador de violação |

## Simulação de violação

Ainda não existe sensor físico de lacre ou violação. Nesta etapa, `violacaoDetectada` vem de um simulador de software, sem GPIO novo e sem alterar a fiação, o ZMPT101B ou o ZMCT103C.

O estado inicial é `false` e aparece como `[VIOLACAO] Estado: NORMAL`. O estado atual é copiado para `Medicao`, incluído na serialização canônica e protegido pelo mesmo SHA-256 e assinatura Ed25519 da medição. A implementação usa `FonteViolacao`, portanto um sensor físico futuro poderá substituir `SimuladorViolacao` sem alterar `Medicao`, protocolo, assinatura ou Oracle.

A primeira transição para detectado gera uma leitura extra imediata; a notificação fica persistida na NVS até ser confirmada on-chain, e as leituras seguintes continuam com `violacaoDetectada = true` mesmo que o simulador volte a NORMAL (trava). Esta simulação valida o fluxo de integridade, mas não representa detecção física real. O contrato mantém a violação como estado travado e rejeita leituras posteriores com `false` até a distribuidora regularizar o medidor no dApp (`regularizarViolacao`). Na consulta de configuração seguinte (até 5 min; reiniciar antecipa), `/config-dispositivo` responde `violacaoDetectada: false`, o firmware limpa a trava da NVS e loga `[VIOLACAO] Regularizada on-chain pela distribuidora`. Se o simulador ainda estiver em DETECTADA, uma nova leitura de violação trava o medidor de novo.

## RAW e calibrado

Valores ADC não são automaticamente mV, mA, W ou Wh. A conversão ocorre somente em `converterMedicaoBruta`, usando `fatorTensao` e `fatorCorrente`. A potência usa o produto dos dois fatores. A energia oficial usa somente potência calibrada. `Medicao` contém os campos esperados pelo Oracle; `MedicaoBruta` nunca é serializado como payload oficial.

Mapeamento atual:

```text
GPIO35 (ADC1) -> saída condicionada de tensão ZMPT101B
GPIO34 (ADC1) -> saída condicionada de corrente ZMCT103C
```

Parâmetros de amostragem:

```text
resolução ADC: 12 bits (0..4095)
atenuação: ADC_11db
taxa nominal: 4000 amostras/s
amostras por janela: 4000
duração nominal: 1 segundo
frequência esperada: rede de 50/60 Hz
```

A janela contém aproximadamente 50 ciclos a 50 Hz ou 60 ciclos a 60 Hz. Cada par de amostras é coletado consecutivamente, preservando sincronismo suficiente para o primeiro teste. O erro de fase dos sensores e do condicionamento ainda precisa ser caracterizado na calibração.

Em cada janela, o offset é a média ADC de cada canal e é subtraído antes do RMS. A potência ativa usa as mesmas amostras sincronizadas. Valores mín./máx. aparecem no relatório; leituras dentro de 50 counts dos limites 0/4095 geram aviso de saturação.

## Estado atual da calibração

**Calibração de bancada concluída em 2026-10-27, não metrológica.** `src/config.h` tem `fatorCalibracaoTensao = 0.551036`, `fatorCalibracaoCorrente = 0.00063108`, `calibracaoValida = true` e `modoFirmware = REAL`. O medidor 4 (`ESP32-001`) foi calibrado e validado com o firmware `1.3.0` (`10300`, SHA-256 `0x415bab0989b57a67aaea5fd8861812c6bda4f6b60982ee75b591fedc2f3e4dd8`) e roda hoje na VPS a `1.4.0` (`10400`, mesmos fatores, aquisição a cada 5 s), com leituras reais gravadas on-chain. Resultados na seção "Resultado da calibração de bancada" abaixo.

O `TESTE_SENSOR` imprime também `V`/`A`/`W [CALIBRADA]` com os fatores vigentes, para conferir contra a referência.

### Procedimento de calibração de bancada

Calibração de bancada, **não metrológica**: multímetro classe hobby (Exbom MD-180L, 3½ dígitos, sem corrente AC) e uma lâmpada incandescente de 220 V / 40 W (carga resistiva, FP ≈ 1).

1. **Segurança.** Montar e mexer em fios só com a tomada desligada. Multímetro em ACV 750 V para a rede; nunca Ω ou A com a rede ligada. Depois de calibrar, não mexer no trimpot do ZMPT101B.
2. **Coleta** em `TESTE_SENSOR`, cerca de 1 min por cenário: `pio device monitor -e esp32dev | tee calib-<cenario>.log`.
   - `off`: lâmpada desligada.
   - `on1`: lâmpada ligada, fio passando 1× pelo ZMCT103C.
   - `onN`: lâmpada ligada, fio enrolado N× (ex.: 5) pelo ZMCT103C. A corrente vista é N× maior: um segundo ponto com a mesma lâmpada, que testa a linearidade.
   - Anotar a tensão da tomada (`V_ref`, ACV) no início e no fim de cada cenário e usar a média.
   - `Potência ativa` negativa com a lâmpada ligada: inverter o sentido do fio no ZMCT (senão a potência vira 0 e a energia não acumula).
3. **Referência de corrente** (o MD-180L não mede corrente AC):
   - **Shunt (±3 %, recomendado):** resistor de 10 Ω / ≥ 2 W em série com a lâmpada. Medir `R` com tudo desligado (escala 200 Ω, descontando as pontas em curto); com a lâmpada ligada, medir a queda em ACV 2 V/20 V. `I_ref = V_shunt / R`.
   - **Nominal da lâmpada (±8 %):** `I_ref = 40·(V_ref/220)^1,6 / V_ref` (`--watts-lampada 40`).
4. **Fatores:** `scripts/calibrar.py --off calib-off.log --on calib-on1.log --vref <V> --iref <A>` (ou `--watts-lampada 40`; `--voltas N` para o log `onN`). Imprime `fatorCalibracaoTensao` (`V_ref / V_adc`), `fatorCalibracaoCorrente` (`I_ref / √(I_on² − I_off²)`, para 1 volta), o erro da potência contra `V_ref·I_ref` e a potência sem carga. `--autoteste` confere as contas.
5. **Validação:** gravar os fatores em `src/config.h`, regravar em `TESTE_SENSOR` e repetir `on1`/`onN`. Aceite: tensão ±2 %, corrente ±5 %, potência ±5 % nos dois pontos, potência sem carga < 1 W.
6. **Liberar `REAL`:** `modoFirmware = ModoFirmware::REAL`, `calibracaoValida = true`. Grave a imagem por USB (`pio run -e esp32dev -t upload`) e confira se a versão informada no cadastro do medidor (dApp Distributor) é a gravada (`VERSAO_FIRMWARE`). O contador `energiaWh` da NVS já traz energia simulada e não pode diminuir on-chain: a primeira leitura `REAL` é o marco de corte do faturamento.

Limitações: referência sem rastreabilidade metrológica; um só tipo de carga (resistiva), estendido por voltas no TC; FP ≈ 0,97 numa carga resistiva indica ~3 % de defasagem entre os canais, sem correção de fase; ruído de corrente ≈ 20 mA sem carga (a potência ativa não é afetada, porque o ruído não se correlaciona com a tensão).

### Resultado da calibração de bancada (2026-10-27)

Logs seriais brutos em [`calibracao/`](calibracao/): `off.log` (lâmpada desligada), `on1.log` (ligada, 1 volta no TC), `validacao-on1.log` (já com os fatores). Referências: tensão de 222 V no multímetro (ACV 750 V, três leituras iguais, antes da coleta); corrente pela lâmpada incandescente Taschibra 220 V / 40 W, `I_ref = 40·(V/220)^1,6 / V`.

| Coleta | V (ADC) | I (ADC) | P (ADC²) |
|---|---|---|---|
| `off` (57 janelas) | 402,88 | 16,80 | 261,5 |
| `on1` (56 janelas) | 400,32 | 289,06 | 113.222 |

Fatores (`scripts/calibrar.py --off calibracao/off.log --on calibracao/on1.log --vref 220.59 --watts-lampada 40`): a tensão de 220,59 V durante o `on1` vem do canal de tensão escalado pela coleta `off` (222 V ↔ 402,88 ADC).

| Validação | Medido | Referência | Erro | Aceite |
|---|---|---|---|---|
| Corrente (`validacao-on1.log`) | 0,1810 A | 0,1824 A | −0,8 % | ±5 % ✅ |
| Potência (`validacao-on1.log`) | 39,15 W | 40,34 W | −2,9 % | ±5 % ✅ |
| Potência sem carga (`off`) | 0,09 W | 0 W | — | < 1 W ✅ |
| Leituras on-chain na VPS (seq. 2–4, intervalo de 60 s) | 220,8–221,0 V; 0,180 A; 38,93–39,03 W; FP 0,979 | 40 W | −2,6 % | ±5 % ✅ |

A tensão **não tem validação independente**: o fator vem dos 222 V, e o multímetro foi danificado por um curto acidental durante o ensaio (o disjuntor desarmou), antes de uma segunda medição. A incerteza da tensão fica dominada pela do multímetro (≈ ±1–2 % na escala 750 V). O teste de linearidade com N voltas no TC não foi feito: 5 voltas saturariam o ADC, e o máximo seguro com a carga de 40 W é 2. Ficam valendo as limitações acima: um único ponto de carga resistiva, referência de corrente nominal (±8 %) e FP de 0,978 numa carga resistiva (~2 % de defasagem entre canais, sem correção de fase).

Corte de faturamento: a NVS foi apagada antes do `REAL`, então o contador `energiaWh` do medidor 4 começou em 0 Wh e só contém energia medida.

Não conecte tensão de rede diretamente ao ESP32. O ESP32 deve receber somente saídas condicionadas e isoladas dos módulos sensores. Não conecte o ZMCT103C diretamente à rede nem altere hardware energizado.

## TESTE_SENSOR físico (ensaio anterior, sem calibração)

Teste executado com a luminária desligada, ligada e desligada novamente. Os valores abaixo são RAW e não representam V, A ou W calibrados.

### Luminária desligada

- Tensão RMS bruta: aproximadamente 399–400 ADC
- Corrente RMS bruta: aproximadamente 21–22 ADC
- Potência ativa bruta: aproximadamente −295 a 347 ADC², próximo de zero frente ao estado ON
- Potência aparente bruta: aproximadamente 8.400–8.800 ADC²
- Fator de potência: aproximadamente −0,034 a 0,040
- saturação: nenhuma observada

### Luminária ligada

- Tensão RMS bruta: aproximadamente 399–400 ADC
- Corrente RMS bruta: aproximadamente 189–190 ADC
- Potência ativa bruta: aproximadamente 73.000–74.000 ADC²
- Potência aparente bruta: aproximadamente 75.000–76.000 ADC²
- Fator de potência: aproximadamente 0,97
- saturação: nenhuma observada

### Luminária desligada novamente

A corrente RAW e a potência ativa retornaram para perto do comportamento anterior. A tensão RAW permaneceu presente, como esperado para um canal de tensão energizado. Nenhuma saturação foi observada.

Nesta etapa os sensores só demonstraram resposta física à carga; a calibração veio depois (seção anterior). A corrente com a lâmpada ligada subiu de ~190 para ~289 ADC entre este ensaio e a calibração, com a mesma lâmpada: provavelmente outra montagem do fio no TC. Os fatores valem para a montagem da calibração.

## Criptografia e identidade

Ed25519 é usado por interoperabilidade ESP32/Node para ativação, prova de posse e assinatura das medições. A ESP32 gera essa chave na primeira inicialização e grava a chave privada/pública na NVS. Os boots seguintes carregam os mesmos bytes. O firmware mostra somente o ID do dispositivo, o ID do medidor e a chave pública.

A chave privada não é enviada, serializada ou impressa. A NVS não é secure element.

### Identidade TLS e estados

A ESP32 mantém uma segunda identidade, sem reutilizar a chave Ed25519: chave ECDSA P-256 para mTLS. O mbedTLS gera a chave privada no dispositivo, persiste o PEM na NVS e cria o CSR com `CN=<idDispositivo>` e URI SAN `urn:tcc:dispositivo:<idDispositivo>`. O CSR contém somente a chave pública e atributos; não leva chave privada, senha do Wi-Fi ou token.

Estados persistentes: `NAO_PROVISIONADO` (Ed25519 ausente on-chain), `PROVISIONADO` (Ed25519 registrada, aguardando emissão/importação TLS) e `TLS_PROVISIONADO` (certificado correspondente salvo). O estado antigo `PROVISIONADO` continua compatível. A chave TLS não é regenerada quando existe valor na NVS; falha de leitura/integridade interrompe o boot, sem sobrescrever.

### Ativação e estado

`RegistroEnergia` é a fonte de verdade permanente para `idMedidor`, `idDispositivo`, chave pública Ed25519 e estado ativo. `identidadeDispositivo` é um campo administrativo antigo; não substitui a chave pública. `chavePublica == 0` representa `NAO_PROVISIONADO`; chave registrada representa `PROVISIONADO`.

O operador gera um token de uso único com `npm run ativacao:criar -- --id-medidor 1`. O token de 256 bits tem validade configurável (900 s por padrão) e fica apenas em RAM na ESP32. Enviar `e:<token>` inicia o bootstrap via HTTPS na porta `ORACLE_PORTA_ATIVACAO`, separada do listener mTLS. O firmware envia o CSR junto de `idDispositivo`, `idMedidor`, chave pública Ed25519, token e prova Ed25519. O transcript `tcc-ativacao-v1` assina também o SHA-256 do CSR. Chaves privadas nunca entram no payload. Depois do HTTP 201, o token sai da RAM e o estado `PROVISIONADO` é salvo.

O Oracle valida o CSR e a identidade on-chain, provisiona a Ed25519 uma vez e salva o CSR público em armazenamento temporário. O administrador assina fora do runtime do Oracle com `npm run tls:assinar-csr-cliente -- <csr> <idDispositivo> <cert-cliente.pem>`. A chave privada da Client CA permanece na estação administrativa. O operador envia o certificado público como `c:<base64-certificado>` no Serial Monitor. O firmware valida o parse do certificado, a correspondência da chave pública com a chave privada TLS persistida e o CN igual ao idDispositivo antes de salvar o certificado e avançar para `TLS_PROVISIONADO`.

Se on-chain já estiver `PROVISIONADO` mas o certificado TLS faltar, use um token novo com `npm run ativacao:criar -- --id-medidor 1 --apenas-tls`. O firmware repete CSR/prova usando a mesma chave Ed25519; o Oracle não chama `provisionarDispositivo` novamente.

Os boots seguintes carregam as mesmas chaves TLS/Ed25519 e o certificado. Leituras só saem em `TLS_PROVISIONADO`; antes disso não há tentativa mTLS nem fallback para TLS unilateral. O Oracle obtém o idDispositivo do URI SAN, confirma ativo/provisionado em `RegistroEnergia`, confere os IDs do payload e valida a assinatura Ed25519 contra a chave on-chain.

O reset de desenvolvimento exige redeploy do contrato e apagamento deliberado da NVS/flash do protótipo; faça ambos juntos e gere nova identidade/token. Não limpe apenas a ESP32 mantendo o medidor provisionado. Não existe reset de identidade para produção.

## Sequência

A sequência é reservada e persistida na NVS antes do envio, então um reinício nunca reutiliza um número. O mesmo payload (mesma sequência) é reenviado enquanto o resultado for desconhecido (timeout, 5xx, falha de rede); só uma rejeição definitiva (4xx) descarta o payload, e o próximo usa uma sequência nova. O reboot recupera o valor salvo. NVS indisponível interrompe o envio.

## TLS e logs

Antes do handshake, o firmware exige horário válido via NTP. `WiFiClientSecure` valida a Server CA, a validade temporal e o SAN do Oracle via `ca_tls.h`; para `/leituras` e `/config-dispositivo`, apresenta o certificado de cliente e a chave privada TLS salvos na NVS. Falha de mTLS encerra a tentativa sem POST e nunca cai para HTTPS unilateral. A ativação usa apenas o listener de bootstrap com TLS de servidor.

Envio de uma leitura (mTLS):

```text
[TLS] Identidade do cliente: ESP32-001
[TLS] Autenticação mútua ativada
[TLS] Conectando ao Oracle 192.168.x.x:3001
[TLS] Certificado do servidor conferido
[TLS] Certificado de cliente aceito
[HTTP] POST /leituras por HTTPS
[ORACLE] Resposta HTTPS: 201
```

Na ativação (porta 3002) não aparecem as linhas de identidade de cliente: só `Conectando`, `Certificado do servidor conferido`, `POST /ativacao` e a resposta.

Nunca use `setInsecure()`. Nunca imprima chave privada TLS/Ed25519, chave privada de CA, senha do Wi-Fi ou token. Os logs podem mostrar idDispositivo, estado e fingerprint do certificado. A chave privada TLS permanece na NVS sem proteção dedicada; Secure Boot e Flash Encryption são etapas futuras.

## Protocolo

Os bytes canônicos são UTF-8 ASCII, sem JSON, com os campos nesta ordem e separados por `\n`:

```text
versao=2
idMedidor=1
idDispositivo=ESP32-001
sequencia=15
timestamp=1791234567
tensaoMv=220000
correnteMa=1000
potenciaAtivaMw=220000
energiaWh=5280
fatorPotencia=1000
violacaoDetectada=false
```

Inteiros usam decimal sem zeros à esquerda; booleanos são `true` ou `false`; o ID do dispositivo tem de 1 a 32 caracteres ASCII entre letras, dígitos, `.`, `_` e `-`, começando por letra ou dígito (o Oracle recusa outros formatos; `isIdDispositivoValido` em `identidade_tls.cpp` ainda aceita `.`, `_` ou `-` no primeiro caractere, divergência a alinhar no futuro; o ID compilado, `ESP32-001`, segue o formato). O SHA-256 desses bytes é assinado com Ed25519. Implementação pareada com `services/oracle/src/canonico.ts`; especificação completa em [`docs/protocol/esp32-oracle.md`](../../docs/protocol/esp32-oracle.md).

## Compilar, testar e gravar

```sh
pio device list
pio run -e esp32dev
pio test -e native
pio run -e esp32dev -t upload --upload-port /dev/ttyUSB0
pio device monitor --port /dev/ttyUSB0 --baud 115200
```

Use somente a porta retornada por `pio device list`.

**Versão do firmware.** `VERSAO_FIRMWARE` (padrão `2.0.0`) é impressa no boot (`[BOOT] Versão do firmware: …`) e informada pela distribuidora no cadastro do medidor (`registrarMedidor`); o contrato não a usa para aceitar ou recusar leituras. A cópia do binário `1.4.0`, que roda no ESP32-001 da VPS até a migração para a `2.0.0`, fica em `firmware/esp32/releases/1.4.0.bin` (pasta ignorada pelo Git).

Os testes nativos (`test/`) cobrem agendamento e cadência (`test_agendador`), cálculo RMS/potência/energia (`test_calculo_sensores`), protocolo de ativação (`test_ativacao`), e violação (`test_violacao`). TLS, NVS e Wi-Fi dependem do hardware e não são exercitados por eles.

## Limitações

### Protege

- canal cifrado, autenticação do Oracle e do dispositivo via mTLS;
- integridade da mensagem;
- autenticidade do dispositivo via assinatura Ed25519;
- replay básico através de sequência persistente;
- associação on-chain entre idDispositivo, idMedidor e chave pública;
- bootstrap controlado por token expirável e prova de posse;

### Ainda não protege

- extração física das chaves privadas Ed25519/TLS;
- firmware malicioso;
- comprometimento físico do dispositivo;
- comprometimento do canal sem a CA correta;
- integridade do firmware instalado: sem OTA, depende da certificação e da gravação física;
- secure element e rotação automatizada de certificados.

## Roadmap de segurança do firmware

1. Calibração metrológica (hoje: calibração de bancada com multímetro e carga nominal)
2. Sensor físico de violação e lacre
3. Proteção avançada da chave
4. Atestação da versão do firmware (hoje: só informada no cadastro do medidor)
5. Cadastro em duas etapas: a distribuidora registra o medidor e o cliente informa carteira e Wi-Fi no dApp Client
