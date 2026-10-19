import { Printer } from "lucide-react";
import {
  Badge,
  Button,
  Dialog,
  billStateLabels,
  bytes32ToText,
  formatBytes32,
  formatDate,
  formatDay,
  formatEth,
  formatValue,
  formatKwh,
  formatWei,
  formatWh
} from "@tcc/ui";
import type { BillStatement as Statement } from "../bills/statement";

interface BillStatementProps {
  statement: Statement | null;
  onClose: () => void;
  // Injetável para teste; o padrão abre o diálogo de impressão do navegador ("Salvar como PDF").
  print?: () => void;
}

const unavailable = <span className="statement-na">Indisponível nesta consulta</span>;

export function BillStatement({ statement, onClose, print = () => window.print() }: BillStatementProps) {
  if (!statement) return null;
  const state = billStateLabels[statement.state];
  const device = statement.deviceId ? bytes32ToText(statement.deviceId) ?? formatBytes32(statement.deviceId) : null;

  return (
    <Dialog
      className="statement-dialog"
      description="Representação da cobrança registrada on-chain. Gerar ou imprimir não cria transação."
      footer={
        <>
          <Button onClick={onClose} variant="ghost">Fechar</Button>
          <Button icon={<Printer aria-hidden size={16} />} onClick={print} variant="primary">Imprimir / Salvar PDF</Button>
        </>
      }
      onClose={onClose}
      open
      size="lg"
      title={`Segunda via · Cobrança #${statement.billId}`}
    >
      <article aria-label={`Segunda via da cobrança ${statement.billId}`} className="statement">
        <header className="statement-head">
          <div>
            <p className="statement-kicker">Segunda via</p>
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
            <span>Valor</span>
            <strong>{formatValue(statement.amountWei)}</strong>
            <small>{formatEth(statement.amountWei)}</small>
          </div>
          <div>
            <span>Vencimento</span>
            <strong>{formatDay(statement.dueDate)}</strong>
          </div>
          <div>
            <span>Consumo</span>
            <strong>{formatKwh(statement.consumptionWh)}</strong>
            <small>{formatWh(statement.consumptionWh)}</small>
          </div>
        </div>

        <section>
          <h4>Período e leituras</h4>
          <table className="statement-table">
            <thead><tr><th>Leitura</th><th>Data</th><th className="ui-align-end">Contador</th><th>Hash da leitura (dataHash)</th></tr></thead>
            <tbody>
              <tr>
                <td>Inicial · índice {statement.startReadingIndex.toString()}</td>
                <td>{formatDate(statement.periodStart)}</td>
                <td className="ui-align-end">{statement.startReading ? formatWh(statement.startReading.energyWh) : unavailable}</td>
                <td><code>{statement.startReading ? formatBytes32(statement.startReading.dataHash) : "—"}</code></td>
              </tr>
              <tr>
                <td>Final · índice {statement.endReadingIndex.toString()}</td>
                <td>{formatDate(statement.periodEnd)}</td>
                <td className="ui-align-end">{statement.endReading ? formatWh(statement.endReading.energyWh) : unavailable}</td>
                <td><code>{statement.endReading ? formatBytes32(statement.endReading.dataHash) : "—"}</code></td>
              </tr>
            </tbody>
          </table>
          <p className="statement-note">
            Consumo = contador final − contador inicial
            {statement.readingsConsistent === true && " (conferido com as leituras on-chain)"}
            {statement.readingsConsistent === false && " — divergência entre leituras e cobrança; consulte a distribuidora"}
            {statement.readingsConsistent === null && " (leituras de borda não carregadas; valores conforme a cobrança)"}.
          </p>
        </section>

        <section>
          <h4>Dados para conferência</h4>
          <dl className="statement-grid">
            <div><dt>Tarifa desta cobrança</dt><dd>{formatWei(statement.tariffWeiPerWh)} por Wh</dd></div>
            <div><dt>Cálculo</dt><dd>{statement.consumptionWh.toString()} Wh × {statement.tariffWeiPerWh.toString()} wei/Wh</dd></div>
            <div><dt>Carteira do cliente</dt><dd><code>{statement.customer}</code></dd></div>
            <div><dt>Criada em</dt><dd>{formatDate(statement.createdAt)}</dd></div>
            <div><dt>Contrato EnergyRegistry</dt><dd><code>{statement.registryAddress}</code></dd></div>
            <div><dt>Rede</dt><dd>Chain ID {statement.chainId} (Anvil)</dd></div>
          </dl>
        </section>

        <footer className="statement-foot">
          <p>
            Emitida em {formatDate(statement.issuedAt)} a partir dos dados do contrato. Este documento não é boleto nem
            meio de pagamento; o pagamento é feito em ETH pela função payBill, no valor exato acima.
          </p>
        </footer>
      </article>
    </Dialog>
  );
}
