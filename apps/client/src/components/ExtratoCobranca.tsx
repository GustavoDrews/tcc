import { Printer } from "lucide-react";
import QRCode from "qrcode";
import { useEffect, useState } from "react";
import type { Hash } from "viem";
import {
  Selo,
  Botao,
  Dialogo,
  MarcaLumen,
  ReferenciaCotacao,
  rotulosEstadoCobranca,
  bytes32ParaTexto,
  diasEntre,
  formatarBytes32,
  formatarData,
  formatarDia,
  formatarEth,
  formatarValor,
  formatarKwh,
  formatarMesReferencia,
  formatarWei,
  formatarWh
} from "@tcc/ui";
import { uriPagamento, type ExtratoCobranca as Statement } from "../bills/extrato";

interface ExtratoCobrancaProps {
  extrato: Statement | null;
  onFechar: () => void;
  // Recibo: hash da transação pagarCobranca (evento CobrancaPaga); null quando não encontrado.
  txPagamento?: Hash | null;
  // Injetável para teste; o padrão abre o diálogo de impressão do navegador ("Salvar como PDF").
  imprimir?: () => void;
}

const indisponivel = <span className="extrato-na">Indisponível nesta consulta</span>;

export function ExtratoCobranca({ extrato, onFechar, txPagamento = null, imprimir = () => window.print() }: ExtratoCobrancaProps) {
  const uri = extrato && !extrato.paga ? uriPagamento(extrato) : null;
  const [qr, setQr] = useState<{ uri: string; svg: string } | null>(null);
  useEffect(() => {
    if (!uri) return;
    let ativo = true;
    void QRCode.toString(uri, { type: "svg", margin: 1 }).then((svg) => { if (ativo) setQr({ uri, svg }); });
    return () => { ativo = false; };
  }, [uri]);

  if (!extrato) return null;
  const recibo = extrato.paga;
  const tipo = recibo ? "Recibo" : "Segunda via";
  const estado = rotulosEstadoCobranca[extrato.estado];
  const dispositivo = extrato.idDispositivo ? bytes32ParaTexto(extrato.idDispositivo) ?? formatarBytes32(extrato.idDispositivo) : null;

  return (
    <Dialogo
      className="extrato-dialogo"
      descricao={recibo
        ? "Comprovante de pagamento. Imprimir ou salvar não gera nova cobrança."
        : "Segunda via da cobrança. Imprimir ou salvar não realiza pagamento."}
      rodape={
        <>
          <Botao onClick={onFechar} variante="fantasma">Fechar</Botao>
          <Botao icone={<Printer aria-hidden size={16} />} onClick={imprimir} variante="primario">Imprimir / Salvar PDF</Botao>
        </>
      }
      onFechar={onFechar}
      open
      size="lg"
      title={`${tipo} · Cobrança #${extrato.idCobranca}`}
    >
      <article aria-label={`${tipo} da cobrança ${extrato.idCobranca}`} className="extrato">
        <p className="extrato-marca"><MarcaLumen size={24} variante="cliente" />Lumen</p>
        <header className="extrato-cabeca">
          <div>
            <p className="extrato-sobretitulo">{tipo}</p>
            <h3>Cobrança #{extrato.idCobranca.toString()}</h3>
            <p className="ui-apagado">Medidor #{extrato.idMedidor.toString()}{dispositivo ? ` · ${dispositivo}` : ""}</p>
          </div>
          <div className="extrato-estado">
            <Selo tom={estado.tom}>{estado.rotulo}</Selo>
            {extrato.pagaEm !== null && <small>Paga em {formatarData(extrato.pagaEm)}</small>}
          </div>
        </header>

        <div className="extrato-total">
          <div>
            <span>Referência</span>
            <strong>{formatarMesReferencia(extrato.fimPeriodo)}</strong>
          </div>
          <div>
            <span>{recibo ? "Valor pago (ETH)" : "Total a pagar (ETH)"}</span>
            <strong>{formatarValor(extrato.valorWei)}</strong>
            <small>{formatarEth(extrato.valorWei)}</small>
          </div>
          <div>
            <span>Vencimento</span>
            <strong>{formatarDia(extrato.vencimento)}</strong>
          </div>
        </div>

        <section aria-label="Equivalente aproximado em reais" className="extrato-brl">
          <h4>Equivalente aproximado em reais (BRL)</h4>
          {recibo && <p className="extrato-nota">Calculado com a cotação atual, não com a da data do pagamento.</p>}
          <ReferenciaCotacao valorWei={extrato.valorWei} />
        </section>

        {recibo ? (
          <section>
            <h4>Pagamento</h4>
            <dl className="extrato-grade">
              <div><dt>Pago em</dt><dd>{extrato.pagaEm !== null ? formatarData(extrato.pagaEm) : indisponivel}</dd></div>
              <div><dt>Carteira pagadora</dt><dd><code>{extrato.cliente}</code></dd></div>
              <div><dt>Código da transação</dt><dd>{txPagamento ? <code>{txPagamento}</code> : indisponivel}</dd></div>
            </dl>
          </section>
        ) : (
          <section className="extrato-qr">
            {qr?.uri === uri
              ? <img alt="QR code de pagamento" src={`data:image/svg+xml;utf8,${encodeURIComponent(qr.svg)}`} />
              : <div aria-hidden className="extrato-qr-marcador" />}
            <div>
              <h4>Pagar com QR code</h4>
              <p className="extrato-nota">
                Leia o código com o aplicativo da sua carteira digital para pagar o valor exato desta cobrança. A carteira
                precisa estar conectada à rede do sistema.
              </p>
              <code>{uri}</code>
            </div>
          </section>
        )}

        <section>
          <h4>Leituras</h4>
          {extrato.violacaoDetectada && (
            <p className="extrato-nota"><Selo tom="perigo">Violação</Selo> O medidor registrou violação até o fim deste período. As leituras seguem válidas; a distribuidora foi alertada.</p>
          )}
          <div className="extrato-rolagem"><table className="extrato-tabela">
            <thead>
              <tr><th>Leitura anterior</th><th>Leitura atual</th><th className="ui-alinhar-fim">Nº de dias</th><th className="ui-alinhar-fim">Consumo</th></tr>
            </thead>
            <tbody>
              <tr>
                <td>{formatarDia(extrato.inicioPeriodo)}<small>{extrato.leituraInicial ? formatarWh(extrato.leituraInicial.energiaWh) : indisponivel}</small></td>
                <td>{formatarDia(extrato.fimPeriodo)}<small>{extrato.leituraFinal ? formatarWh(extrato.leituraFinal.energiaWh) : indisponivel}</small></td>
                <td className="ui-alinhar-fim">{diasEntre(extrato.inicioPeriodo, extrato.fimPeriodo).toString()}</td>
                <td className="ui-alinhar-fim">{formatarKwh(extrato.consumoWh)}<small>{formatarWh(extrato.consumoWh)}</small></td>
              </tr>
            </tbody>
          </table></div>
          <p className="extrato-nota">
            Consumo = contador final − contador inicial
            {extrato.leiturasCoerentes === true && " (conferido com as leituras registradas)"}
            {extrato.leiturasCoerentes === false && " — divergência entre leituras e cobrança; contate a distribuidora"}
            {extrato.leiturasCoerentes === null && " (leituras do período indisponíveis; valores conforme a cobrança)"}.
          </p>
        </section>

        <section>
          <h4>Dados para conferência</h4>
          <dl className="extrato-grade">
            <div>
              <dt>Leitura anterior · nº {extrato.indiceLeituraInicial.toString()}</dt>
              <dd>{formatarData(extrato.inicioPeriodo)} · <code title="Código de autenticação (hashDados)">{extrato.leituraInicial ? formatarBytes32(extrato.leituraInicial.hashDados) : "—"}</code></dd>
            </div>
            <div>
              <dt>Leitura atual · nº {extrato.indiceLeituraFinal.toString()}</dt>
              <dd>{formatarData(extrato.fimPeriodo)} · <code title="Código de autenticação (hashDados)">{extrato.leituraFinal ? formatarBytes32(extrato.leituraFinal.hashDados) : "—"}</code></dd>
            </div>
            <div><dt>Tarifa desta cobrança</dt><dd>{formatarWei(extrato.tarifaWeiPorWh)} por Wh</dd></div>
            <div><dt>Cálculo</dt><dd>{extrato.consumoWh.toString()} Wh × {extrato.tarifaWeiPorWh.toString()} wei/Wh</dd></div>
            <div><dt>Carteira do cliente</dt><dd><code>{extrato.cliente}</code></dd></div>
            <div><dt>Criada em</dt><dd>{formatarData(extrato.criadaEm)}</dd></div>
            <div><dt>Endereço do registro</dt><dd><code>{extrato.enderecoRegistro}</code></dd></div>
            <div><dt>Rede</dt><dd>#{extrato.chainId}</dd></div>
          </dl>
        </section>

        <footer className="extrato-pe">
          {recibo ? (
            <p>
              Emitido em {formatarData(extrato.emitidoEm)}. O pagamento pode ser conferido a qualquer momento pelo código
              da transação no registro do sistema.
            </p>
          ) : (
            <p>
              Emitida em {formatarData(extrato.emitidoEm)}. Este documento não é boleto; o pagamento é feito em ETH, no valor
              exato acima, pela carteira digital do titular.
            </p>
          )}
        </footer>
      </article>
    </Dialogo>
  );
}
