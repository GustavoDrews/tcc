import type { CustomerMeterView } from "../blockchain/registry";
import { consumptionSegments, totalConsumptionWh } from "../blockchain/customer";
import { formatDate, formatWh } from "../utils/format";

export function Consumption({ meters }: { meters: CustomerMeterView[] }) {
  return (
    <>
      <div className="page-heading">
        <div><p className="eyebrow">Leituras on-chain</p><h1>Consumo</h1></div>
      </div>
      {meters.length === 0 && <section className="panel"><p className="muted">Nenhum medidor associado a esta carteira.</p></section>}
      {meters.map(({ meter, readings }) => {
        const segments = consumptionSegments(readings);
        return (
          <section className="panel table-panel" key={meter.id.toString()}>
            <div className="section-heading">
              <div>
                <p className="eyebrow">Medidor #{meter.id.toString()}</p>
                <h2>Consumo entre leituras · total {formatWh(totalConsumptionWh(segments))}</h2>
              </div>
            </div>
            <div className="table-scroll">
              <table>
                <thead>
                  <tr><th>Período</th><th>Leitura inicial</th><th>Leitura final</th><th>Consumo</th></tr>
                </thead>
                <tbody>
                  {segments.map((segment) => (
                    <tr key={segment.toIndex}>
                      <td>{formatDate(segment.from.timestamp)} – {formatDate(segment.to.timestamp)}</td>
                      <td>#{segment.fromIndex} · {formatWh(segment.from.energyWh)}</td>
                      <td>#{segment.toIndex} · {formatWh(segment.to.energyWh)}</td>
                      <td>
                        {segment.consumptionWh === null
                          ? <span className="status-alert">Contador diminuiu</span>
                          : <strong>{formatWh(segment.consumptionWh)}</strong>}
                      </td>
                    </tr>
                  ))}
                  {segments.length === 0 && (
                    <tr><td className="empty-cell" colSpan={4}>
                      {readings.length === 0 ? "Nenhuma leitura registrada." : "São necessárias ao menos duas leituras para calcular consumo."}
                    </td></tr>
                  )}
                </tbody>
              </table>
            </div>
          </section>
        );
      })}
      <p className="small-note">
        Consumo = energyWh da leitura final − energyWh da leitura inicial, em Wh (unidade registrada no contrato,
        sem conversão), calculado a partir das leituras consultadas na blockchain.
      </p>
    </>
  );
}
