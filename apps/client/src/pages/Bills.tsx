import type { Bill } from "@tcc/types/src/index";
import type { ConnectedWallet } from "../blockchain/wallet";
import { canOfferPayment } from "../blockchain/customer";
import { formatDate, formatEth, formatWei } from "../utils/format";

interface BillsProps {
  bills: Bill[];
  wallet: ConnectedWallet | null;
  chainId: number;
  paying: boolean;
  onPay: (bill: Bill) => void;
}

export function Bills({ bills, wallet, chainId, paying, onPay }: BillsProps) {
  return (
    <>
      <div className="page-heading">
        <div><p className="eyebrow">Registro on-chain</p><h1>Cobranças</h1></div>
      </div>
      <section className="panel table-panel">
        <div className="table-scroll">
          <table>
            <thead>
              <tr><th>ID</th><th>Medidor</th><th>Período</th><th>Consumo</th><th>Tarifa da cobrança</th><th>Valor</th><th>Vencimento</th><th>Status</th><th></th></tr>
            </thead>
            <tbody>
              {bills.map((bill) => (
                <tr key={bill.id.toString()}>
                  <td>#{bill.id.toString()}</td>
                  <td>#{bill.meterId.toString()}</td>
                  <td>{formatDate(bill.periodStart)} – {formatDate(bill.periodEnd)}</td>
                  <td>{bill.consumptionWh.toString()} Wh</td>
                  <td>{bill.tariffWeiPerWh.toString()} wei/Wh</td>
                  <td>{formatWei(bill.amountWei)}<br /><small className="muted">{formatEth(bill.amountWei)}</small></td>
                  <td>{formatDate(bill.dueDate)}</td>
                  <td>
                    <span className={`status-pill ${bill.paid ? "status-good" : "status-pending"}`}>{bill.paid ? "Paga" : "Pendente"}</span>
                    {bill.paid && <><br /><small className="muted">{formatWei(bill.amountWei)} em {formatDate(bill.paidAt)}</small></>}
                  </td>
                  <td>
                    {!bill.paid && (
                      <button
                        className="button button-primary button-small"
                        disabled={paying || !canOfferPayment(bill, wallet, chainId)}
                        onClick={() => onPay(bill)}
                      >
                        Pagar
                      </button>
                    )}
                  </td>
                </tr>
              ))}
              {bills.length === 0 && <tr><td className="empty-cell" colSpan={9}>Nenhuma cobrança encontrada.</td></tr>}
            </tbody>
          </table>
        </div>
      </section>
      <p className="small-note">
        Pagamento em ETH nativo (fictício, rede Anvil local) com o valor exato da cobrança. O contrato valida
        cliente, valor e estado; a cobrança só aparece como paga após confirmação on-chain.
      </p>
    </>
  );
}
