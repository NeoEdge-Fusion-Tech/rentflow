import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { PayablesService } from "@/src/api";
import { apiError } from "../components/payables/FundingPicker";
import {
  BalanceCards,
  DebtList,
  RepaymentList,
} from "../components/payables/Ledger";
import type { CreditorLedger } from "../types";

/** What the company owes the signed-in member: open to everyone. */
export function OwedToMe() {
  const sym = localStorage.getItem("currencySymbol") || "$";
  const [data, setData] = useState<CreditorLedger | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    PayablesService.me()
      .then((r) => setData(r.data))
      .catch((err) => setError(apiError(err)));
  }, []);

  return (
    <div className="space-y-6 max-w-3xl">
      <div>
        <h1 className="text-2xl font-bold text-[var(--text-main)]">
          Owed to me
        </h1>
        <p className="text-sm text-[var(--text-muted)]">
          Company expenses you paid for with your own money, what has been paid
          back, and what is still owed. To claim a new one, add the expense and
          choose “Someone else paid”, then pick yourself.
        </p>
      </div>
      {error && <p className="text-sm font-bold text-rose-500">{error}</p>}
      {data && (
        <>
          <BalanceCards
            sym={sym}
            owed={data.owed}
            repaid={data.repaid}
            outstanding={data.outstanding}
            pending={data.pending}
          />
          {data.settled && (
            <p className="p-3 rounded-xl bg-emerald-500/10 text-sm font-bold text-emerald-700">
              Settled: the company has paid back everything it owed you.
            </p>
          )}
          <section className="space-y-2">
            <div className="flex items-center justify-between">
              <h2 className="text-xs font-black uppercase tracking-widest text-[var(--text-muted)]">
                What the company owes you for
              </h2>
              <Link
                to="/general-expenses"
                className="text-xs font-bold text-brand-primary"
              >
                Add a claim
              </Link>
            </div>
            <DebtList sym={sym} debts={data.debts} />
          </section>
          <section className="space-y-2">
            <h2 className="text-xs font-black uppercase tracking-widest text-[var(--text-muted)]">
              Repayments to you
            </h2>
            <RepaymentList sym={sym} repayments={data.repayments} />
          </section>
        </>
      )}
    </div>
  );
}
