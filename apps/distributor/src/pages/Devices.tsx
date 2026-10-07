import type { MeterView } from "../blockchain/registry";
import { formatBytes32, formatDate } from "../utils/format";

interface DevicesProps {
  meters: MeterView[];
}

export function Devices({ meters }: DevicesProps) {
  return (
    <>
      <div className="page-heading">
        <div>
          <p className="eyebrow">Inventário on-chain</p>
          <h1>Dispositivos</h1>
        </div>
      </div>
      <section className="panel table-panel">
        <div className="table-scroll">
          <table>
            <thead>
              <tr>
                <th>Device ID</th>
                <th>Identidade</th>
                <th>Firmware</th>
                <th>Hash</th>
                <th>Status</th>
                <th>Tamper</th>
                <th>Última leitura</th>
              </tr>
            </thead>
            <tbody>
              {meters.map(({ meter, firmware, readings }) => {
                const latest = readings.at(-1);
                return (
                  <tr key={meter.id.toString()}>
                    <td>{formatBytes32(meter.deviceId)}</td>
                    <td>{formatBytes32(meter.deviceIdentity)}</td>
                    <td>{firmware ? firmware.version.toString() : "Sem firmware"}</td>
                    <td>{firmware ? formatBytes32(firmware.firmwareHash) : "—"}</td>
                    <td><span className={`status-pill ${meter.active ? "status-good" : "status-muted"}`}>
                      {meter.active ? "Ativo" : "Inativo"}
                    </span></td>
                    <td>{meter.tamperDetected ? "Detectado" : "Normal"}</td>
                    <td>{latest ? formatDate(latest.timestamp) : "Sem leitura"}</td>
                  </tr>
                );
              })}
              {meters.length === 0 && (
                <tr><td className="empty-cell" colSpan={7}>Nenhum medidor registrado.</td></tr>
              )}
            </tbody>
          </table>
        </div>
      </section>
    </>
  );
}
