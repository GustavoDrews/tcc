import { Printer } from "lucide-react";
import QRCode from "qrcode";
import { useEffect, useState } from "react";
import type { Hash } from "viem";
import {
  Badge,
  Button,
  Dialog,
  LumenMark,
  QuoteReference,
  billStateLabels,
  bytes32ToText,
  daysBetween,
  formatBytes32,
  formatDate,
  formatDay,
  formatEth,
  formatValue,
  formatKwh,
  formatReferenceMonth,
  formatWei,
  formatWh
} from "@tcc/ui";
import { paymentUri, type BillStatement as Statement } from "../bills/statement";

interface BillStatementProps {
  statement: Statement | null;
  onClose: () => void;
  // Recibo: hash da transação payBill (evento BillPaid); null quando não encontrado.
  paymentTx?: Hash | null;
  // Injetável para teste; o padrão abre o diálogo de impressão do navegador ("Salvar como PDF").
  print?: () => void;
}

const unavailable = <span className="statement-na">Indisponível nesta consulta</span>;

export function BillStatement({ statement, onClose, paymentTx = null, print = () => window.print() }: BillStatementProps) {
  const uri = statement && !statement.paid ? paymentUri(statement) : null;
  const [qr, setQr] = useState<{ uri: string; svg: string } | null>(null);
  useEffect(() => {
    if (!uri) return;
    let active = true;
    void QRCode.toString(uri, { type: "svg", margin: 1 }).then((svg) => { if (active) setQr({ uri, svg }); });
    return () => { active = false; };
  }, [uri]);

  if (!statement) return null;
  const receipt = statement.paid;
  const kind = receipt ? "Recibo" : "Segunda via";
  const state = billStateLabels[statement.state];
  const device = statement.deviceId ? bytes32ToText(statement.deviceId) ?? formatBytes32(statement.deviceId) : null;

  return (
    <Dialog
      className="statement-dialog"
      description={receipt
        ? "Comprovante de pagamento. Imprimir ou salvar não gera nova cobrança."
        : "Segunda via da cobrança. Imprimir ou salvar não realiza pagamento."}
      footer={
        <>
          <Button onClick={onClose} variant="ghost">Fechar</Button>
          <Button icon={<Printer aria-hidden size={16} />} onClick={print} variant="primary">Imprimir / Salvar PDF</Button>
        </>
      }
      onClose={onClose}
      open
      size="lg"
      title={`${kind} · Cobrança #${statement.billId}`}
    >
      <article aria-label={`${kind} da cobrança ${statement.billId}`} className="statement">
        <p className="statement-brand"><LumenMark size={24} variant="client" />Lumen</p>
        <header className="statement-head">
          <div>
            <p className="statement-kicker">{kind}</p>
            <h3>Cobrança #{statement.billId.toString()}</h3>
            <p className="ui-muted">Medidor #{statement.meterId.toString()}{device ? ` · ${device}` : ""}</p>
          </div>
          <div className="statement-status">
            <Badge tone={state.tone}>{state.label}</Badge>
            {statement.paidAt !== null && <small>Paga em {formatDate(statement.paidAt)}</small>}
          </div>
        </header>

        <div className="statement-total">
          <div>
            <span>Referência</span>
            <strong>{formatReferenceMonth(statement.periodEnd)}</strong>
          </div>
          <div>
            <span>{receipt ? "Valor pago (ETH)" : "Total a pagar (ETH)"}</span>
            <strong>{formatValue(statement.amountWei)}</strong>
            <small>{formatEth(statement.amountWei)}</small>
          </div>
          <div>
            <span>Vencimento</span>
            <strong>{formatDay(statement.dueDate)}</strong>
          </div>
        </div>

        <section aria-label="Equivalente aproximado em reais" className="statement-brl">
          <h4>Equivalente aproximado em reais (BRL)</h4>
          {receipt && <p className="statement-note">Calculado com a cotação atual, não com a da data do pagamento.</p>}
          <QuoteReference amountWei={statement.amountWei} />
        </section>

        {receipt ? (
          <section>
            <h4>Pagamento</h4>
            <dl className="statement-grid">
              <div><dt>Pago em</dt><dd>{statement.paidAt !== null ? formatDate(statement.paidAt) : unavailable}</dd></div>
              <div><dt>Carteira pagadora</dt><dd><code>{statement.customer}</code></dd></div>
              <div><dt>Código da transação</dt><dd>{paymentTx ? <code>{paymentTx}</code> : unavailable}</dd></div>
            </dl>
          </section>
        ) : (
          <section className="statement-qr">
            {qr?.uri === uri
              ? <img alt="QR code de pagamento" src={`data:image/svg+xml;utf8,${encodeURIComponent(qr.svg)}`} />
              : <div aria-hidden className="statement-qr-placeholder" />}
            <div>
              <h4>Pagar com QR code</h4>
              <p className="statement-note">
                Leia o código com o aplicativo da sua carteira digital para pagar o valor exato desta cobrança. A carteira
                precisa estar conectada à rede do sistema.
              </p>
              <code>{uri}</code>
            </div>
          </section>
        )}

        <section>
          <h4>Leituras</h4>
          {statement.tamperDetected && (
            <p className="statement-note"><Badge tone="danger">Violação</Badge> O medidor registrou violação até o fim deste período. As leituras seguem válidas; a distribuidora foi alertada.</p>
          )}
          <div className="statement-scroll"><table className="statement-table">
            <thead>
              <tr><th>Leitura anterior</th><th>Leitura atual</th><th className="ui-align-end">Nº de dias</th><th className="ui-align-end">Consumo</th></tr>
            </thead>
            <tbody>
              <tr>
                <td>{formatDay(statement.periodStart)}<small>{statement.startReading ? formatWh(statement.startReading.energyWh) : unavailable}</small></td>
                <td>{formatDay(statement.periodEnd)}<small>{statement.endReading ? formatWh(statement.endReading.energyWh) : unavailable}</small></td>
                <td className="ui-align-end">{daysBetween(statement.periodStart, statement.periodEnd).toString()}</td>
                <td className="ui-align-end">{formatKwh(statement.consumptionWh)}<small>{formatWh(statement.consumptionWh)}</small></td>
              </tr>
            </tbody>
          </table></div>
          <p className="statement-note">
            Consumo = contador final − contador inicial
            {statement.readingsConsistent === true && " (conferido com as leituras registradas)"}
            {statement.readingsConsistent === false && " — divergência entre leituras e cobrança; contate a distribuidora"}
            {statement.readingsConsistent === null && " (leituras do período indisponíveis; valores conforme a cobrança)"}.
          </p>
        </section>

        <section>
          <h4>Dados para conferência</h4>
          <dl className="statement-grid">
            <div>
              <dt>Leitura anterior · nº {statement.startReadingIndex.toString()}</dt>
              <dd>{formatDate(statement.periodStart)} · <code title="Código de autenticação (dataHash)">{statement.startReading ? formatBytes32(statement.startReading.dataHash) : "—"}</code></dd>
            </div>
            <div>
              <dt>Leitura atual · nº {statement.endReadingIndex.toString()}</dt>
              <dd>{formatDate(statement.periodEnd)} · <code title="Código de autenticação (dataHash)">{statement.endReading ? formatBytes32(statement.endReading.dataHash) : "—"}</code></dd>
            </div>
            <div><dt>Tarifa desta cobrança</dt><dd>{formatWei(statement.tariffWeiPerWh)} por Wh</dd></div>
            <div><dt>Cálculo</dt><dd>{statement.consumptionWh.toString()} Wh × {statement.tariffWeiPerWh.toString()} wei/Wh</dd></div>
            <div><dt>Carteira do cliente</dt><dd><code>{statement.customer}</code></dd></div>
            <div><dt>Criada em</dt><dd>{formatDate(statement.createdAt)}</dd></div>
            <div><dt>Endereço do registro</dt><dd><code>{statement.registryAddress}</code></dd></div>
            <div><dt>Rede</dt><dd>#{statement.chainId}</dd></div>
          </dl>
        </section>

        <footer className="statement-foot">
          {receipt ? (
            <p>
              Emitido em {formatDate(statement.issuedAt)}. O pagamento pode ser conferido a qualquer momento pelo código
              da transação no registro do sistema.
            </p>
          ) : (
            <p>
              Emitida em {formatDate(statement.issuedAt)}. Este documento não é boleto; o pagamento é feito em ETH, no valor
              exato acima, pela carteira digital do titular.
            </p>
          )}
        </footer>
      </article>
    </Dialog>
  );
}
