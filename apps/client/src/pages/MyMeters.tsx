import type { CustomerMeterView } from "../blockchain/registry";
import { formatBytes32, formatDate, formatWh } from "../utils/format";

export function MyMeters({ meters }: { meters: CustomerMeterView[] }) {
  return (
    <>
      <div className="page-heading">
        <div><p className="eyebrow">Associado à carteira</p><h1>Meu Medidor</h1></div>
      </div>
      {meters.length === 0 && <section className="panel"><p className="muted">Nenhum medidor associado a esta carteira.</p></section>}
      {meters.map(({ meter, readings }) => {
        const latest = readings.at(-1);
        return (
          <section className="panel" key={meter.id.toString()}>
            <div className="section-heading">
              <div><p className="eyebrow">Medidor</p><h2>#{meter.id.toString()}</h2></div>
              <span className={`status-pill ${meter.active ? "status-good" : "status-muted"}`}>{meter.active ? "Ativo" : "Inativo"}</span>
            </div>
            <div className="identity-grid">
              <div><span>Device ID</span><code>{formatBytes32(meter.deviceId)}</code></div>
              <div><span>Tamper</span><strong>{meter.tamperDetected ? "Detectado" : "Normal"}</strong></div>
              <div><span>Última leitura</span><strong>{latest ? formatDate(latest.timestamp) : "Sem leitura"}</strong></div>
              <div><span>Energia acumulada</span><strong>{latest ? formatWh(latest.energyWh) : "—"}</strong></div>
              <div><span>Sequência</span><strong>{meter.lastSequence.toString()}</strong></div>
            </div>
            <h3 className="subheading">Histórico de leituras · lido da blockchain</h3>
            {readings.length > 0 ? (
              <div className="reading-list">
                {readings.slice().reverse().map((reading) => (
                  <div className="reading-details" key={reading.sequence.toString()}>
                    <div><span>Timestamp</span><strong>{formatDate(reading.timestamp)}</strong></div>
                    <div><span>Energia</span><strong>{formatWh(reading.energyWh)}</strong></div>
                    <div><span>Tensão</span><strong>{reading.voltageMv.toString()} mV</strong></div>
                    <div><span>Corrente</span><strong>{reading.currentMa.toString()} mA</strong></div>
                    <div><span>Potência ativa</span><strong>{reading.activePowerMw.toString()} mW</strong></div>
                    <div><span>Fator de potência</span><strong>{reading.powerFactor} /1000</strong></div>
                    <div><span>Sequência</span><strong>{reading.sequence.toString()}</strong></div>
                    <div><span>Tamper</span><strong>{reading.tamperDetected ? "Sim" : "Não"}</strong></div>
                    <div><span>Data hash</span><code>{formatBytes32(reading.dataHash)}</code></div>
                  </div>
                ))}
              </div>
            ) : <p className="muted">Este medidor ainda não tem leituras.</p>}
          </section>
        );
      })}
    </>
  );
}
