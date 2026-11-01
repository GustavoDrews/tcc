# ADR 0009: Sem OTA (decisão do orientador, reafirmada)

**Status:** Proposto

> Os identificadores, rotas e arquivos citados são os da época, em inglês; a correspondência com os nomes atuais está na [ADR 0012](0012-identificadores-em-portugues.md).

## Contexto

Em 2026-10-28 o orientador retirou a atualização remota de firmware do escopo; a `v0.24.0` removeu o OTA e tudo que dependia dele.

## Decisão

Esta entrega **não** reintroduz OTA, hash de firmware on-chain, aprovação de versão, rollback ou piso de segurança. A versão do firmware segue como campo **informativo** do cadastro (`Meter.firmwareVersion`), corrigível pelo Gerente e pelo Administrador.

## Consequências

- Nenhum teste ou tela de OTA existe para remover ou criar.
- A pergunta de pesquisa e o objetivo geral do TCC ainda citam atualização segura de firmware: o texto precisa ser revisado com o orientador (`CLAUDE.md`).
