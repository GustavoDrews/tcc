import { useState, type FormEvent } from "react";
import type { EnergyReading } from "@tcc/types/src/index";
import type { MeterView } from "../blockchain/registry";
import { formatAddress, formatBytes32, formatDate } from "../utils/format";

interface MetersProps {
  meters: MeterView[];
  disabled: boolean;
  onRegister: (deviceId: string, deviceIdentity: string) => void;
  onAssociate: (meterId: bigint, customer: string) => void;
  onSetActive: (meterId: bigint, active: boolean) => void;
}

function ReadingDetails({ reading }: { reading: EnergyReading }) {
  return (
    <div className="reading-details">
      <div><span>Horário</span><strong>{formatDate(reading.timestamp)}</strong></div>
      <div><span>Energia</span><strong>{reading.energyWh.toString()} Wh</strong></div>
      <div><span>Potência ativa</span><strong>{reading.activePowerMw.toString()} mW</strong></div>
      <div><span>Tensão</span><strong>{reading.voltageMv.toString()} mV</strong></div>
      <div><span>Corrente</span><strong>{reading.currentMa.toString()} mA</strong></div>
      <div><span>Fator de potência</span><strong>{reading.powerFactor.toString()} / 1000</strong></div>
      <div><span>Tamper</span><strong>{reading.tamperDetected ? "Detectado" : "Normal"}</strong></div>
    </div>
  );
}

function CustomerAssociation({
  meter,
  disabled,
  onAssociate
}: {
  meter: MeterView;
  disabled: boolean;
  onAssociate: (meterId: bigint, customer: string) => void;
}) {
  const [customer, setCustomer] = useState(meter.customer ?? "");

  return (
    <form
      className="inline-form"
      onSubmit={(event: FormEvent<HTMLFormElement>) => {
        event.preventDefault();
        onAssociate(meter.meter.id, customer);
      }}
    >
      <input
        aria-label={`Carteira do cliente do medidor ${meter.meter.id.toString()}`}
        autoComplete="off"
        placeholder="0x… carteira do cliente"
        value={customer}
        onChange={(event) => setCustomer(event.target.value)}
      />
      <button className="button button-small button-secondary" disabled={disabled || !customer.trim()}>
        Associar
      </button>
    </form>
  );
}

export function Meters({
  meters,
  disabled,
  onRegister,
  onAssociate,
  onSetActive
}: MetersProps) {
  const [deviceId, setDeviceId] = useState("");
  const [deviceIdentity, setDeviceIdentity] = useState("");
  const [selectedMeterId, setSelectedMeterId] = useState("");
  const selected = meters.find(({ meter }) => meter.id.toString() === selectedMeterId);

  return (
    <>
      <div className="page-heading">
        <div>
          <p className="eyebrow">Cadastro e gestão</p>
          <h1>Medidores</h1>
        </div>
      </div>
      <section className="panel">
        <div className="section-heading">
          <div><p className="eyebrow">Ação administrativa</p><h2>Registrar medidor</h2></div>
        </div>
        <form
          className="form-grid form-grid-register"
          onSubmit={(event: FormEvent<HTMLFormElement>) => {
            event.preventDefault();
            onRegister(deviceId.trim(), deviceIdentity.trim());
          }}
        >
          <label>
            Device ID
            <input maxLength={32} required value={deviceId} onChange={(event) => setDeviceId(event.target.value)} />
          </label>
          <label>
            Identidade do dispositivo
            <input maxLength={32} required value={deviceIdentity} onChange={(event) => setDeviceIdentity(event.target.value)} />
          </label>
          <button className="button button-primary" disabled={disabled}>Registrar</button>
        </form>
        <p className="small-note">Identificadores são gravados como bytes32 UTF-8, limitados a 32 bytes.</p>
      </section>

      <section className="panel table-panel">
        <div className="section-heading"><div><p className="eyebrow">Estado do contrato</p><h2>Medidores registrados</h2></div></div>
        <div className="table-scroll">
          <table>
            <thead>
              <tr><th>ID</th><th>Device ID</th><th>Cliente</th><th>Status</th><th>Tamper</th><th>Firmware</th><th>Última leitura</th><th>Ações</th></tr>
            </thead>
            <tbody>
              {meters.map((entry) => {
                const { meter, readings, firmware } = entry;
                const latest = readings.at(-1);
                return (
                  <tr key={meter.id.toString()}>
                    <td><button className="text-button" onClick={() => setSelectedMeterId(meter.id.toString())}>#{meter.id.toString()}</button></td>
                    <td><code>{formatBytes32(meter.deviceId)}</code></td>
                    <td>{entry.customer ? formatAddress(entry.customer) : "Não associado"}</td>
                    <td><span className={`status-pill ${meter.active ? "status-good" : "status-muted"}`}>{meter.active ? "Ativo" : "Inativo"}</span></td>
                    <td>{meter.tamperDetected ? <span className="status-alert">Detectado</span> : "Normal"}</td>
                    <td>{firmware?.version.toString() ?? "—"}</td>
                    <td>{latest ? formatDate(latest.timestamp) : "Sem leitura"}</td>
                    <td className="action-cell">
                      <button
                        className="button button-small button-quiet"
                        disabled={disabled}
                        onClick={() => onSetActive(meter.id, !meter.active)}
                      >
                        {meter.active ? "Desativar" : "Ativar"}
                      </button>
                      <CustomerAssociation meter={entry} disabled={disabled} onAssociate={onAssociate} />
                    </td>
                  </tr>
                );
              })}
              {meters.length === 0 && <tr><td className="empty-cell" colSpan={8}>Nenhum medidor registrado.</td></tr>}
            </tbody>
          </table>
        </div>
      </section>

      {selected && (
        <section className="panel">
          <div className="section-heading">
            <div><p className="eyebrow">Detalhes</p><h2>Medidor #{selected.meter.id.toString()}</h2></div>
            <button className="button button-quiet button-small" onClick={() => setSelectedMeterId("")}>Fechar</button>
          </div>
          <div className="identity-grid">
            <div><span>Device ID</span><code>{formatBytes32(selected.meter.deviceId)}</code></div>
            <div><span>Identidade</span><code>{formatBytes32(selected.meter.deviceIdentity)}</code></div>
            <div><span>Cliente</span><strong>{selected.customer ?? "Não associado"}</strong></div>
            <div><span>Registrado em</span><strong>{formatDate(selected.meter.registeredAt)}</strong></div>
            <div><span>Status</span><strong>{selected.meter.active ? "Ativo" : "Inativo"}</strong></div>
            <div><span>Tamper</span><strong>{selected.meter.tamperDetected ? "Detectado" : "Normal"}</strong></div>
            <div><span>Firmware</span><strong>{selected.firmware?.version.toString() ?? "Sem firmware"}</strong></div>
            <div><span>Versão autorizada</span><strong>{selected.firmware?.authorized ? "Sim" : "Não"}</strong></div>
          </div>
          <h3 className="subheading">Histórico de leituras · lido da blockchain</h3>
          {selected.readings.length > 0 ? (
            <div className="reading-list">
              {selected.readings.slice().reverse().map((reading) => (
                <ReadingDetails key={reading.sequence.toString()} reading={reading} />
              ))}
            </div>
          ) : <p className="muted">Este medidor ainda não tem leituras.</p>}
        </section>
      )}
    </>
  );
}
