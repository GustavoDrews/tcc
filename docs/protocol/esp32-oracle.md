# Protocolo ESP32 -> Oracle

Versão 2 (firmware `2.0.0`, ADR 0012). A versão 1 (`version=1`, rotas `/readings`, `/device-config`, `/enrollment` e nomes em inglês) não é mais aceita.

## Transporte TLS e mTLS

Leituras usam `POST https://<host-oracle>:3001/leituras` num listener com mTLS obrigatório. A ativação inicial usa `POST https://<host-oracle>:3002/ativacao`, num listener HTTPS separado, autenticado por token de uso único e prova Ed25519; esse listener não aceita leituras. A ESP32 valida a CA do servidor, a validade e o SAN do host/IP nos dois listeners. O Oracle exige certificado da CA de cliente no listener de leituras. Sem certificado válido o handshake não fecha; não há fallback.

O TLS autentica o Oracle, cifra o canal e protege a integridade do transporte. O mTLS autentica também o certificado TLS do dispositivo. A Ed25519 continua autenticando a ativação e o conteúdo da medição; o certificado TLS não assina leitura e não substitui a Ed25519.

A ESP32 confia na CA do servidor. O Oracle confia numa CA de cliente separada e consulta o `RegistroEnergia` em cada leitura. A chave privada da CA de cliente fica fora do Oracle, numa ferramenta administrativa offline; o Oracle só tem o certificado público.

## Identidade

### Fonte de verdade

O `RegistroEnergia` é a fonte permanente de `idMedidor`, `idDispositivo`, chave pública Ed25519 e estado ativo. O Oracle só valida: consulta `getMedidor(idMedidor)` em cada ativação e leitura e não guarda cache nem cadastro de identidade. O `idDispositivo` enviado pelo ESP32 é só um identificador; a autenticidade vem da assinatura Ed25519 conferida com a chave on-chain.

`identidadeDispositivo` é um campo administrativo, separado da chave Ed25519. Chave pública zero = `NAO_PROVISIONADO`; diferente de zero = `PROVISIONADO`. O primeiro provisionamento amarra de vez medidor, dispositivo e chave; não há troca silenciosa.

O dispositivo tem duas identidades: a chave Ed25519, para a prova da ativação e a assinatura da medição, e a chave TLS ECDSA P-256 com o certificado de cliente, para o handshake mTLS. A chave privada TLS nasce no ESP32, fica na NVS e nunca vai para o Oracle nem para o CSR.

### Ativação

O owner ou um operador cadastra o medidor e o `idDispositivo` no contrato, e o owner autoriza o Oracle. Com o Oracle no ar, o operador cria o token:

```sh
npm run ativacao:criar -- --id-medidor 1
```

A CLI confere se o medidor existe, está ativo e sem chave e se o Oracle está autorizado. Gera 256 bits aleatórios, mostra o token uma vez e guarda só o SHA-256 do token, o `idMedidor` e o vencimento em `services/oracle/data/` (fora do Git). A validade vem de `ORACLE_VALIDADE_TOKEN_ATIVACAO_SEGUNDOS`, 900 s por padrão. Um token novo para o mesmo medidor invalida o anterior.

O operador passa o token pelo Serial Monitor com `e:<token>`. O firmware gera o CSR localmente com `CN=<idDispositivo>` e URI SAN `urn:tcc:dispositivo:<idDispositivo>`; o CSR leva a chave pública TLS e é assinado pela chave privada TLS. O payload leva o CSR, `idDispositivo`, `idMedidor`, a chave pública Ed25519, o token e a prova de posse Ed25519 sobre o texto `tcc-ativacao-v1`, que inclui o SHA-256 do CSR. Nenhuma chave privada é enviada (o Oracle recusa `chavePrivada` e `privateKey`). O Oracle confere o TLS do servidor, o token, a prova, a assinatura e o formato do CSR, o URI SAN e o cadastro on-chain. Na primeira ativação chama `provisionarDispositivo`; no modo só TLS exige a mesma chave Ed25519 já gravada e não envia transação.

O Oracle guarda o CSR público em `services/oracle/data/csrs-clientes/medidor-<id>.csr`. O administrador assina fora do Oracle com `npm run tls:assinar-csr-cliente -- <csr> <idDispositivo> <certificado.pem>`. A ferramenta confere a autoassinatura e o URI SAN antes de emitir o certificado `clientAuth` com a CA de cliente e imprime o comando `c:<base64>`, só com o certificado público, para o Serial. O firmware confere a chave, o CN e o estado antes de gravar o certificado e passar a `TLS_PROVISIONADO`.

Se a Ed25519 já estiver provisionada e a emissão falhar, o operador roda `npm run ativacao:criar -- --id-medidor <id> --apenas-tls`; o token novo permite reenviar CSR e prova com a mesma chave on-chain. Token consumido ou recusado não volta a valer.

Depois do HTTP 201 da ativação, o firmware apaga o token e grava `PROVISIONADO`; fica `TLS_NAO_PROVISIONADO` até receber o certificado. Depois da importação, o estado gravado vira `TLS_PROVISIONADO`. As leituras ficam bloqueadas até lá. Os boots seguintes reaproveitam as duas chaves e o certificado.

Reset de desenvolvimento exige contrato novo e apagar a NVS/flash de propósito, as duas coisas juntas. Manter o medidor provisionado e apagar só a chave da ESP32 resulta em recusa.

Não existe cadastro permanente off-chain (`devices.json` foi removido). Tokens são temporários e o CSR é só artefato de emissão, não fonte de identidade. O contrato não registra certificados.

## Leitura com identidade TLS

1. O TLS confere a CA e o SAN do servidor; o handshake exige cadeia de cliente assinada pela CA de cliente.
2. O Oracle extrai o único URI SAN e resolve o `idDispositivo` por `medidorDoDispositivo`/`getMedidor` on-chain; exige medidor ativo e chave Ed25519 provisionada.
3. `idDispositivo` e `idMedidor` do JSON precisam bater com o certificado e o medidor resolvidos. Formato do `idDispositivo` no protocolo inteiro (ativação, leituras e URI SAN): 1 a 32 caracteres ASCII entre letras, dígitos, `.`, `_` e `-`, começando por letra ou dígito; fora disso, `422`.
4. O Oracle confere a assinatura Ed25519, a sequência, o timestamp, a violação e a medição, e então envia a transação.

Certificado válido de medidor inativo ou desconhecido não autoriza leitura. Certificado de `ESP32-001` com payload de `ESP32-002` é recusado, assim como certificado de dispositivo não cadastrado on-chain.

## Validação física do mTLS

Resultados de bancada informados na versão 1 do protocolo (antes da ADR 0012):

- **Positivo: PASSOU.** A ESP32 conferiu o certificado do servidor, o Oracle aceitou o certificado de cliente, o handshake fechou, a leitura voltou HTTP `201`, o Oracle validou a Ed25519 e o evento de leitura foi confirmado on-chain.
- **CA de cliente errada: PASSOU.** Com a CA errada no ESP32, o handshake mTLS foi recusado e o Oracle não viu nenhum POST.
- Durante parte do teste negativo o ESP32 estava em modo de simulação; por isso o contador de leituras on-chain não é evidência isolada nesse teste. A evidência principal é a recusa do handshake antes do POST.

São testes físicos informados pelo operador, não resultados da suíte automatizada. A versão 2 muda nomes e rotas, não o TLS; os testes físicos precisam ser refeitos com o firmware `2.0.0`.

## Payload

`POST /leituras` recebe:

```json
{
  "idMedidor": 1,
  "idDispositivo": "ESP32-001",
  "sequencia": 15,
  "timestamp": 1791234567,
  "tensaoMv": 220000,
  "correnteMa": 1000,
  "potenciaAtivaMw": 220000,
  "energiaWh": 5280,
  "fatorPotencia": 1000,
  "violacaoDetectada": false,
  "assinatura": "0x<64 bytes em hex>"
}
```

Os inteiros também aceitam texto decimal, para caber `uint256`. `fatorPotencia` vai de 0 a 1000. `energiaWh` é o **contador cumulativo** do medidor (Wh inteiros, arredondado para baixo); V, I, P e FP são a última amostra instantânea.

## Cadência: medição, envio e escrita on-chain

Três frequências independentes (`src/config.h`):

| Frequência | Configuração | Padrão | Efeito |
|---|---|---|---|
| Medição local | `intervaloMedicaoMs` | 5 s | Atualiza a última amostra e soma `P·Δt` ao contador na RAM. Não envia nada. |
| Gravação na NVS | `INTERVALO_GRAVACAO_ENERGIA_MS` | 5 min | Grava o contador em mWh. Num reset inesperado perde no máximo a energia de um intervalo. |
| Envio ao Oracle | `INTERVALO_ENVIO_MS` | 24 h | Um `POST /leituras`, ou seja, uma transação `registrarLeitura` por medidor por período. |

**Período.** É rolante, pelo relógio de parede (NTP), não um dia de calendário: o envio vence quando `agora − último envio confirmado ≥ INTERVALO_ENVIO_MS`. O instante do último envio fica na NVS, então reiniciar não zera a contagem. O primeiro envio de um dispositivo novo sai assim que houver hora válida. O período é fixo no firmware; para demonstrar, `-D INTERVALO_ENVIO_MS=30000`.

**Violação.** Na primeira detecção local, o firmware grava `violacaoPend=true` na NVS **antes** de qualquer tentativa de rede e envia na hora uma leitura extra com `violacaoDetectada=true`, sem esperar o período e sem mexer na cadência. A pendência só sai quando o Oracle confirma (2xx); timeout, erro de rede, 5xx, resposta ilegível, 4xx ou reinício mantêm a pendência, que é reenviada. Depois de confirmada (`violacaoConf=true` na NVS), toda leitura seguinte sai com `violacaoDetectada=true`, mesmo que o simulador volte a `false`, porque o contrato não aceita `false` depois de `true`. Novas transições locais não geram outra leitura extra.

NVS do firmware: namespace `energia` com `sequencia`, `energiaMilliWh`, `ultimoEnvioEm`, `violacaoPend`, `violacaoConf`; namespace `identidade` com `privada`, `publica`, `provisionado`; namespace `identidadetls` com `privada`, `certificado`. Antes de cada envio o contador é gravado, para que reiniciar nunca deixe o valor local abaixo do que já foi enviado.

## Respostas do Oracle e reenvio

| HTTP | Significado | Firmware |
|---|---|---|
| `201` | Leitura registrada nesta requisição (`estado: "registrada"`, `hashTransacao`). | Confirmado. |
| `200` | Esta mesma leitura (medidor, `sequencia` e `hashDados` iguais) já é a última confirmada on-chain (`estado: "ja-registrada"`, `hashTransacao: null`). | Confirmado. |
| `502` / `504` | Resultado desconhecido: RPC fora do ar ou confirmação sem resposta no prazo (`ORACLE_PRAZO_TRANSACAO_MS`). A transação ainda pode ser minerada. | Reenvia **o mesmo payload** (mesma `sequencia`) a cada 10 s. |
| `409` | Conflito: `sequencia` já usada por **outra** leitura, `sequencia` atrás do estado confirmado, timestamp que não cresce ou contador menor. | Descarta este payload; depois de 5 min monta outro (nova `sequencia`, dados atuais). |
| `422` | Recusa definitiva: identidade, assinatura, medidor inativo ou revert do contrato (`ViolacaoJaDetectada`, `ContadorEnergiaDiminuiu`…). | Igual ao `409`. |

Os erros vêm como `{ "sucesso": false, "erro": "<mensagem>" }`; o firmware decide pelo código HTTP. Um `409` nunca conta como sucesso. O Oracle só responde `200` depois de reler o estado on-chain e conferir o `hashDados`. Timeout de confirmação também não conta como falha: o reenvio do mesmo payload é reconciliado com o contrato, e, enquanto a transação está no mempool do mesmo processo, o Oracle espera por ela em vez de transmitir outra.

## Violação simulada

A ESP32 ainda não tem sensor físico de lacre. `violacaoDetectada` vem de um simulador controlado pelo Serial Monitor: `t` alterna o estado e `r` mostra o estado atual. O estado inicial é `false`. O simulador fica na RAM; o aviso pendente e a trava confirmada ficam na NVS (ver "Cadência").

```text
ESP32
  -> violacaoDetectada
  -> Medicao
  -> texto canônico
  -> SHA-256
  -> assinatura Ed25519
  -> Oracle
  -> RegistroEnergia
```

`violacaoDetectada` faz parte da mensagem assinada e do `hashDados` enviado ao contrato. Mudar só esse campo sem assinar de novo invalida a leitura. A simulação não representa detecção física; um sensor real deve substituir o `SimuladorViolacao` sem mudar o resto do fluxo.

## Texto canônico e assinatura

UTF-8 ASCII sem JSON, na ordem fixa, `\n` entre linhas e sem `\n` no fim:

```text
versao=2
idMedidor=<decimal>
idDispositivo=<ASCII>
sequencia=<decimal>
timestamp=<decimal>
tensaoMv=<decimal>
correnteMa=<decimal>
potenciaAtivaMw=<decimal>
energiaWh=<decimal>
fatorPotencia=<decimal>
violacaoDetectada=<true|false>
```

Calcula `SHA-256(bytesCanonicos)` e assina com Ed25519. A assinatura tem 64 bytes, em hex com `0x`. O Oracle remonta os bytes, calcula o SHA-256 e confere com a chave pública lida do `RegistroEnergia` antes de enviar qualquer transação. Implementações pareadas: `firmware/esp32/src/protocolo.cpp` e `services/oracle/src/canonico.ts`.

O texto da ativação (`protocolo_ativacao.cpp` e `ativacao.ts`) é:

```text
tcc-ativacao-v1
idMedidor=<decimal>
idDispositivo=<ASCII>
chavePublica=<0x + 64 hex minúsculos>
tokenAtivacao=<64 hex minúsculos>
csrTlsSha256=<64 hex do SHA-256 do CSR em PEM>
```

## Hash on-chain

Depois da autenticação, o Oracle calcula o `hashDados` igual ao contrato:

```text
keccak256(abi.encode(
  idMedidor, timestamp, tensaoMv, correnteMa, potenciaAtivaMw,
  energiaWh, fatorPotencia, sequencia, violacaoDetectada
))
```

Esse hash não inclui a assinatura e não substitui o SHA-256 assinado.

No contrato, `registrarLeitura` também exige `energiaWh >= medidor.ultimaEnergiaWh` (`ContadorEnergiaDiminuiu`) e emite, além de `LeituraRegistrada`, o evento `ResumoEnergiaRegistrado(idMedidor, sequencia, energiaAnteriorWh, energiaWh, consumoWh, violacaoDetectada)`. O valor anterior vem do estado on-chain (`Medidor.ultimaEnergiaWh`, `0` no primeiro registro), nunca do dispositivo. O evento sai em toda leitura aceita, periódica ou de violação.

## Consulta da trava de violação (`POST /config-dispositivo`)

Mesmo listener mTLS de `/leituras` (`:3001`). A identidade vem **só** do certificado (URI SAN → `medidorDoDispositivo`). O firmware manda `{}` e o Oracle **descarta o corpo**. Medidor não cadastrado ou não provisionado: `422`.

O Oracle só **lê** o contrato (`getMedidor`) e responde `200` na hora, sem transação:

```json
{ "sucesso": true, "idMedidor": "1", "violacaoDetectada": false }
```

`violacaoDetectada` é a trava on-chain do medidor. Se o firmware tem violação confirmada (`violacaoConf` na NVS) e recebe `false`, a distribuidora regularizou o medidor (`regularizarViolacao`): ele zera `violacaoConf` e volta a enviar o estado do sensor local. Um aviso ainda pendente (`violacaoPend`) nunca é apagado, e campo ausente mantém a trava local. O ESP32 consulta 30 s depois do boot e a cada 5 min (ou na hora, com `o` no Serial).

## Regras

O Oracle recusa certificado ausente ou inválido, URI SAN errado, dispositivo desconhecido ou inativo, assinatura Ed25519 ausente ou inválida, chave pública desconhecida, dispositivo e medidor que não batem, payload alterado, sequência repetida ou menor, timestamp que não cresce, contador de energia menor e dados inválidos. Uma trava por `idDispositivo` serializa as requisições simultâneas no processo. O contrato continua sendo a autoridade final. Códigos de resposta: tabela em "Respostas do Oracle e reenvio".
