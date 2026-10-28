# Resumo para o orientador: o que existe e por que existe

Estado em 2026-10-28 (`v0.23.0`, firmware `1.4.0`). Cada funcionalidade abaixo responde a uma ameaça concreta. A coluna **Limite** diz o que ela *não* garante. Detalhes em [`seguranca.md`](seguranca.md), [`arquitetura.md`](arquitetura.md) e [`contrato-inteligente.md`](contrato-inteligente.md).

**Premissa do trabalho.** Nada na blockchain prova que o sensor mede certo ou que o aparelho não foi violado (Oracle Problem). O protótipo **não resolve** isso; ele reduz a lacuna com identidade criptográfica por dispositivo, comunicação autenticada, firmware rastreável e um registro auditável.

## 1. Funcionalidades e a ameaça que cada uma trata

| Funcionalidade | Ameaça que trata | Limite |
|---|---|---|
| Assinatura Ed25519 de cada leitura + mTLS (P-256) | Forjar ou alterar uma leitura em trânsito; fingir ser um medidor | A chave fica na NVS (flash sem criptografia): quem tem a placa pode extraí-la |
| Vínculo on-chain `deviceId` ↔ `meterId` ↔ chave pública, conferido com o certificado | Um dispositivo enviar leituras em nome de outro medidor | — |
| Enrollment com token de uso único, prova de posse da chave e CSR | Cadastrar um dispositivo falso | O token precisa ser entregue por canal confiável |
| `sequence` e `timestamp` estritamente crescentes, impostos no contrato | Reenviar leituras antigas (replay) | — |
| Reenvio idempotente (o Oracle reconcilia pelo `dataHash`) | Duplicar uma transação por timeout de rede | — |
| `energyWh` cumulativo que nunca diminui; cobrança por diferença entre duas leituras | Perder ou reduzir consumo após reset; cobrar errado | O contador vive na NVS, com checkpoint a cada 5 min (até 5 min de consumo podem se perder num reset) |
| Tamper com trava (latch) no contrato | Esconder uma violação já detectada | A detecção é **simulada**, sem sensor físico |
| Firmware autorizado por medidor e hash SHA-256 on-chain | Instalar um binário diferente do publicado | O binário não é assinado: a confiança está no hash entregue pelo Oracle |
| OTA com rollback automático (10 min sem alcançar o Oracle) e piso de `securityVersion` | Firmware com defeito deixar o medidor mudo; voltar a uma versão vulnerável | O piso fica na NVS, não em eFuse: acesso físico pode apagá-lo |
| Hash do código em execução on-chain; leituras recusadas se divergir do publicado | Medidor rodando firmware diferente do publicado | **Autodeclarado**: sem Secure Boot, um firmware adulterado pode mentir |
| Consentimento do cliente para trocar firmware ou intervalo (segurança: após 7 dias de aviso público) | A distribuidora impor mudanças no medidor do cliente | O owner pode trocar o titular com 7 dias de aviso: o abuso fica visível, não impedido |
| Cobrança sem sobreposição de períodos; cancelamento de cobrança não paga | Cobrar duas vezes o mesmo consumo; corrigir um erro | Cancelamento não estorna pagamento |
| Contrato como autoridade final | Oracle ou dApp falhos aceitarem dados inválidos | O Oracle continua sendo ponto único de confiança para publicar |
| RPC Gateway com lista de métodos permitidos e limite por IP; Caddy com TLS, HSTS e CSP; CI que varre segredos | Expor o nó, os dApps ou chaves | O RPC Gateway não tem autenticação |

## 2. Falhas encontradas na auditoria e corrigidas

Detalhe completo em `seguranca.md` §2.

| Achado | Gravidade | O que era | Correção |
|---|---|---|---|
| B1 | Alta | Cobranças com períodos sobrepostos cobravam o mesmo consumo duas vezes | Contrato recusa sobreposição (testes Foundry) |
| B4 | Baixa | Propostas pendentes sobreviviam à troca de cliente | Trocar de cliente cancela as propostas |
| B10 | Média | Enrollment sempre recusado no Oracle em container (faltava `openssl` na imagem) | Dependência incluída na imagem |
| B7 | Baixa | Falha de rede no OTA gerava novo download a cada 5 min | Espera progressiva (10 min até 6 h) |
| B2, B5, B6, B9, B11 | Baixa/Info | Classificação de erro de RPC, vazamento de mensagens internas, `deviceId` aceito num lado e recusado no outro, escape de log, cabeçalhos do nginx | Corrigidos, com testes |
| B3 | Baixa | Atraso e reenvio quando uma leitura chega durante a espera do recibo | **Aceito**, sem perda de dados |

## 3. O que não está protegido

- Calibração só de bancada (lâmpada de 40 W); não é metrológica.
- Secure Boot preparado, **não ativo**; sem Flash Encryption.
- Sem sensor físico de tamper.
- Binário OTA sem assinatura; anti-rollback não está em eFuse.
- Versão e código em execução autodeclarados (sem atestação).
- Chaves na NVS (não é secure element).
- O Anvil é controlado pelo operador: quem o opera pode reescrever o histórico.

## 4. Perguntas

1. O enquadramento "reduzir a lacuna, não resolver o Oracle Problem" é suficiente para a banca?
2. Contra quais atacantes o protótipo deve se declarar protegido (rede, cliente, firmware trocado, acesso físico, a própria distribuidora)?
3. Secure Boot ativo e sensor de tamper físico entram no escopo, ou ficam como trabalho futuro?
4. Rede: chain própria como premissa, ou comparação com L2 ([`estudo-familia-l2-chain-propria.md`](estudo-familia-l2-chain-propria.md))?
5. Que evidências a avaliação (objetivo 13) deve apresentar: testes de ataque, custo de gás, duração da coleta real?
