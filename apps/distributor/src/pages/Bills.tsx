import { useEffect, useState, type FormEvent } from "react";
import type { Bill } from "@tcc/types/src/index";
import { getConsumptionWh } from "../blockchain/config";
import type { MeterView } from "../blockchain/registry";
import { ReadingRangeSelector } from "../components/ReadingRangeSelector";
import { formatAddress, formatDate, formatEth } from "../utils/format";

interface BillsProps {
  meters: MeterView[];
  bills: Bill[];
  tariffWeiPerWh: bigint;
  disabled: boolean;
  onSetTariff: (weiPerWh: string) => void;
  onCreateBill: (meterId: bigint, startIndex: bigint, endIndex: bigint, dueDate: bigint) => void;
}

function initialDueDate(): string {
  const due = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);
  due.setMinutes(due.getMinutes() - due.getTimezoneOffset());
  return due.toISOString().slice(0, 16);
}

export function Bills({
  meters,
  bills,
  tariffWeiPerWh,
  disabled,
  onSetTariff,
  onCreateBill
}: BillsProps) {
  const [tariff, setTariff] = useState(tariffWeiPerWh.toString());
  const [meterId, setMeterId] = useState("");
  const [startIndex, setStartIndex] = useState("");
  const [endIndex, setEndIndex] = useState("");
  const [dueDate, setDueDate] = useState(initialDueDate);
  const [formError, setFormError] = useState("");
  useEffect(() => {
    setTariff(tariffWeiPerWh.toString());
  }, [tariffWeiPerWh]);
  const selectedMeter = meters.find(({ meter }) => meter.id.toString() === meterId);
  const alreadyBilled = bills.some((bill) =>
    bill.meterId.toString() === meterId
      && bill.startReadingIndex.toString() === startIndex
      && bill.endReadingIndex.toString() === endIndex
  );
  let consumptionPreview = "";
  let consumptionError = "";
  if (selectedMeter && startIndex !== "" && endIndex !== "") {
    const initial = selectedMeter.readings[Number(startIndex)];
    const final = selectedMeter.readings[Number(endIndex)];
    if (initial && final) {
      try {
        consumptionPreview = getConsumptionWh(initial.energyWh, final.energyWh).toString();
      } catch (error) {
        consumptionError = error instanceof Error ? error.message : String(error);
      }
    }
  }

  return (
    <>
      <div className="page-heading">
        <div><p className="eyebrow">Gestão financeira local</p><h1>Cobranças</h1></div>
      </div>
      <section className="panel">
        <div className="section-heading"><div><p className="eyebrow">Tarifa simples</p><h2>Tarifa global</h2></div></div>
        <form
          className="inline-form tariff-form"
          onSubmit={(event: FormEvent<HTMLFormElement>) => {
            event.preventDefault();
            if (/^[0-9]+$/.test(tariff) && BigInt(tariff) > 0n) onSetTariff(tariff);
          }}
        >
          <label>
            Wei por Wh
            <input
              inputMode="numeric"
              pattern="[0-9]+"
              required
              value={tariff}
              onChange={(event) => setTariff(event.target.value)}
            />
          </label>
          <button className="button button-secondary" disabled={disabled || !/^[0-9]+$/.test(tariff) || BigInt(tariff || "0") <= 0n}>
            Salvar tarifa
          </button>
          <span className="muted">Tarifa atual: {tariffWeiPerWh.toString()} wei/Wh</span>
        </form>
      </section>

      <section className="panel">
        <div className="section-heading"><div><p className="eyebrow">Ação administrativa</p><h2>Gerar cobrança</h2></div></div>
        <form
          onSubmit={(event: FormEvent<HTMLFormElement>) => {
            event.preventDefault();
            setFormError("");
            if (!meterId || startIndex === "" || endIndex === "" || !dueDate) {
              setFormError("Selecione medidor, duas leituras e vencimento.");
              return;
            }
            const dueTimestamp = Math.floor(new Date(dueDate).getTime() / 1000);
            if (!Number.isSafeInteger(dueTimestamp)) {
              setFormError("Informe uma data de vencimento válida.");
              return;
            }
            if (consumptionError || !consumptionPreview || alreadyBilled) {
              setFormError(consumptionError || (alreadyBilled ? "Este período já foi cobrado." : "Escolha leituras válidas com consumo positivo."));
              return;
            }
            onCreateBill(BigInt(meterId), BigInt(startIndex), BigInt(endIndex), BigInt(dueTimestamp));
          }}
        >
          <ReadingRangeSelector
            meters={meters}
            meterId={meterId}
            startIndex={startIndex}
            endIndex={endIndex}
            onMeterChange={(value) => {
              setMeterId(value);
              setStartIndex("");
              setEndIndex("");
            }}
            onStartChange={setStartIndex}
            onEndChange={setEndIndex}
          />
          <div className="form-grid form-grid-register bill-form-row">
            <label>
              Vencimento
              <input required type="datetime-local" value={dueDate} onChange={(event) => setDueDate(event.target.value)} />
            </label>
            <div className="bill-preview">
              <span>Cliente associado</span>
              <strong>{selectedMeter?.customer ?? "Selecione um medidor associado"}</strong>
            </div>
            <button
              className="button button-primary"
              disabled={
                disabled
                || !selectedMeter?.customer
                || startIndex === ""
                || endIndex === ""
                || !consumptionPreview
                || Boolean(consumptionError)
                || alreadyBilled
              }
            >
              {alreadyBilled ? "Período já cobrado" : "Gerar cobrança"}
            </button>
          </div>
          {consumptionError && <p className="inline-error">{consumptionError}</p>}
          {consumptionPreview && !consumptionError && (
            <p className="bill-preview-line">
              Consumo do período: <strong>{consumptionPreview} Wh</strong>
              {tariffWeiPerWh > 0n && (
                <> · Valor estimado: <strong>{formatEth(BigInt(consumptionPreview) * tariffWeiPerWh)}</strong></>
              )}
            </p>
          )}
          {formError && <p className="inline-error">{formError}</p>}
          <p className="small-note">
            O contrato lê os índices escolhidos, calcula o delta em Wh, aplica a tarifa vigente e
            impede cobrar o mesmo par de leituras novamente. Cada cobrança preserva sua tarifa.
          </p>
        </form>
      </section>

      <section className="panel table-panel">
        <div className="section-heading"><div><p className="eyebrow">Registro on-chain</p><h2>Todas as cobranças</h2></div></div>
        <div className="table-scroll">
          <table>
            <thead>
              <tr><th>ID</th><th>Cliente</th><th>Medidor</th><th>Período</th><th>Consumo</th><th>Tarifa</th><th>Valor</th><th>Vencimento</th><th>Status</th></tr>
            </thead>
            <tbody>
              {bills.map((bill) => (
                <tr key={bill.id.toString()}>
                  <td>#{bill.id.toString()}</td>
                  <td><code>{formatAddress(bill.customer)}</code></td>
                  <td>#{bill.meterId.toString()}</td>
                  <td>{formatDate(bill.periodStart)} – {formatDate(bill.periodEnd)}</td>
                  <td>{bill.consumptionWh.toString()} Wh</td>
                  <td>{bill.tariffWeiPerWh.toString()} wei/Wh</td>
                  <td>{formatEth(bill.amountWei)}</td>
                  <td>{formatDate(bill.dueDate)}</td>
                  <td><span className={`status-pill ${bill.paid ? "status-good" : "status-pending"}`}>
                    {bill.paid ? "Paga" : "Pendente"}
                  </span></td>
                </tr>
              ))}
              {bills.length === 0 && <tr><td className="empty-cell" colSpan={9}>Nenhuma cobrança cadastrada.</td></tr>}
            </tbody>
          </table>
        </div>
      </section>
    </>
  );
}
