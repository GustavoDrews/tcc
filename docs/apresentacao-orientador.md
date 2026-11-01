# Resumo para o orientador: o que existe e por que existe

Estado em 2026-10-28 (`v0.24.0`, firmware `1.5.0`), já com a decisão do orientador: **sem atualização remota de firmware (OTA)**. Cada funcionalidade abaixo responde a uma ameaça concreta. A coluna **Limite** diz o que ela *não* garante. Detalhes em [`seguranca.md`](seguranca.md), [`arquitetura.md`](arquitetura.md) e [`contrato-inteligente.md`](contrato-inteligente.md).

> **Nota (`v0.28.0`).** Desde então o código, as interfaces e os logs passaram para pt-BR (ADR 0012), sem mudar o comportamento: o contrato é o `RegistroEnergia` e o firmware é a `2.0.0`, por causa do protocolo novo.

**Premissa do trabalho.** Nada na blockchain prova que o sensor mede certo ou que o aparelho não foi violado (Oracle Problem). O protótipo **não resolve** isso; ele reduz a lacuna com identidade criptográfica por dispositivo, comunicação autenticada e um registro auditável.

## 1. O que mudou com a orientação

| Antes (`v0.23.0`) | Agora (`v0.24.0`) |
|---|---|
| Distribuidora registrava versões de firmware e SHA-256 no contrato, propunha a atualização e o cliente aprovava no dApp | **Removido.** O firmware é gravado e certificado antes da instalação |
| ESP32 baixava o binário do servidor OTA, conferia o hash, tinha rollback e piso anti-rollback | **Removido** (serviço `ota`, cliente OTA e namespace `ota` da NVS) |
| Contrato guardava o código em execução e bloqueava leituras se divergisse do publicado | **Removido.** Leituras não dependem de firmware |
| Distribuidora e cliente decidiam o intervalo de envio pelo dApp | **Removido.** Intervalo fixo no firmware (24 h) |
| Versão do firmware dependia do catálogo | A versão é um **campo informativo** do cadastro do medidor, corrigível pelo owner |

Fica como trabalho futuro o cadastro em duas etapas: a distribuidora registra o medidor e o cliente completa a carteira e o Wi-Fi no dApp Client.

## 2. Funcionalidades e a ameaça que cada uma trata

| Funcionalidade | Ameaça que trata | Limite |
|---|---|---|
| Assinatura Ed25519 de cada leitura + mTLS (P-256) | Forjar ou alterar uma leitura em trânsito; fingir ser um medidor | A chave fica na NVS (flash sem criptografia): quem tem a placa pode extraí-la |
| Vínculo on-chain `idDispositivo` ↔ `idMedidor` ↔ chave pública, conferido com o certificado | Um dispositivo enviar leituras em nome de outro medidor | — |
| Ativação com token de uso único, prova de posse da chave e CSR | Cadastrar um dispositivo falso | O token precisa ser entregue por canal confiável |
| `sequencia` e `timestamp` estritamente crescentes, impostos no contrato | Reenviar leituras antigas (replay) | — |
| Reenvio idempotente (o Oracle reconcilia pelo `hashDados`) | Duplicar uma transação por timeout de rede | — |
| `energiaWh` cumulativo que nunca diminui; cobrança por diferença entre duas leituras | Perder ou reduzir consumo após reset; cobrar errado | O contador vive na NVS, com checkpoint a cada 5 min (até 5 min de consumo podem se perder num reset) |
| Violação travada no contrato e liberação só pelo owner, com motivo | Esconder uma violação já detectada | A detecção é **simulada**, sem sensor físico |
| Troca de titular com aviso público de 7 dias (ou aceite do cliente atual) | A distribuidora redirecionar as cobranças de um medidor em silêncio | O owner pode trocar o titular depois do aviso: o abuso fica visível, não impedido |
| Cobrança sem sobreposição de períodos; cancelamento de cobrança não paga | Cobrar duas vezes o mesmo consumo; corrigir um erro | Cancelamento não estorna pagamento |
| Contrato como autoridade final | Oracle ou dApp falhos aceitarem dados inválidos | O Oracle continua sendo ponto único de confiança para publicar |
| RPC Gateway com lista de métodos permitidos e limite por IP; Caddy com TLS, HSTS e CSP; CI que varre segredos | Expor o nó, os dApps ou chaves | O RPC Gateway não tem autenticação |

## 3. Falhas encontradas na auditoria e corrigidas

Detalhe completo em `seguranca.md` §2.

| Achado | Gravidade | O que era | Situação |
|---|---|---|---|
| B1 | Alta | Cobranças com períodos sobrepostos cobravam o mesmo consumo duas vezes | Corrigido: o contrato recusa sobreposição (testes Foundry) |
| B10 | Média | Ativação sempre recusado no Oracle em container (faltava `openssl` na imagem) | Corrigido |
| B2, B5, B6, B11 | Baixa | Classificação de erro de RPC, vazamento de mensagens internas, `idDispositivo` aceito num lado e recusado no outro, cabeçalhos do nginx | Corrigidos, com testes |
| B3, B4, B7, B9 | Baixa/Info | Defeitos do OTA e das propostas de firmware | **Componente removido** na `v0.24.0` |

## 4. O que não está protegido

- **Integridade do firmware instalado.** Sem OTA, depende da certificação e da gravação física; nada on-chain verifica o software em execução. A versão no cadastro é só uma declaração da distribuidora.
- Calibração só de bancada (lâmpada de 40 W); não é metrológica.
- Sem sensor físico de violação.
- Chaves na NVS (não é secure element).
- O Anvil é controlado pelo operador: quem o opera pode reescrever o histórico.

## 5. Perguntas

1. O enquadramento "reduzir a lacuna, não resolver o Oracle Problem" é suficiente para a banca?
2. A pergunta de pesquisa e o objetivo geral citam atualização segura de firmware e rastreabilidade de versões. Como reescrevê-los agora que o OTA saiu? A rastreabilidade passa a ser só a versão informada no cadastro?
3. Contra quais atacantes o protótipo deve se declarar protegido (rede, cliente, firmware trocado, acesso físico, a própria distribuidora)?
4. O sensor físico de violação entra no escopo, ou fica como trabalho futuro?
5. Rede: chain própria como premissa, ou comparação com L2 ([`estudo-familia-l2-chain-propria.md`](estudo-familia-l2-chain-propria.md))?
6. Que evidências a avaliação (objetivo 13) deve apresentar: testes de ataque, custo de gás, duração da coleta real?
