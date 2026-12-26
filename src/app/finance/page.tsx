import Link from "next/link";
import { AppShell } from "@/components/AppShell";
import { Detail } from "@/components/Detail";
import { Notice } from "@/components/Notice";
import { Badge, EmptyState, Section } from "@/components/ui";
import { requirePageActor } from "@/lib/session";
import { hasCapability } from "@/lib/permissions";
import { listDivisions } from "@/lib/services/organisation";
import { listAccounts, listCategories, listTransactions } from "@/lib/services/finance";
import { prisma } from "@/lib/db";
import { addTransactionAction, reverseTransactionAction, reviewTransactionAction } from "@/app/actions";
import { label, money, shortDate, today } from "@/lib/format";
import { statusTone } from "@/lib/status";

export const dynamic = "force-dynamic";

type FinanceSearch = {
  ok?: string;
  error?: string;
  type?: string;
  review?: string;
};

export default async function FinancePage({ searchParams }: { searchParams: Promise<FinanceSearch> }) {
  const actor = await requirePageActor("finance:read");
  const params = await searchParams;
  const { ok, error } = params;
  const canWrite = hasCapability(actor, "finance:write");
  const canReview = hasCapability(actor, "asset:verify");

  const type = params.type === "INCOME" || params.type === "EXPENSE" ? params.type : undefined;
  const review =
    params.review === "RECORDED" || params.review === "VERIFIED" || params.review === "DISPUTED" ? params.review : undefined;

  const [divisions, categories, accounts, transactions, reversed] = await Promise.all([
    listDivisions(actor),
    listCategories(actor),
    listAccounts(actor),
    listTransactions(actor, { limit: 200, ...(type ? { type } : {}), ...(review ? { reviewStatus: review } : {}) }),
    prisma.transaction.findMany({
      where: { reversesTransactionId: { not: null } },
      select: { reversesTransactionId: true }
    })
  ]);
  const reversedIds = new Set(reversed.map((row) => row.reversesTransactionId));

  const income = transactions.filter((row) => row.type === "INCOME").reduce((total, row) => total + Number(row.amount), 0);
  const expense = transactions.filter((row) => row.type === "EXPENSE").reduce((total, row) => total + Number(row.amount), 0);
  const unverified = transactions.filter((row) => row.reviewStatus === "RECORDED").length;
  const businessAccounts = accounts.filter((account) => account.kind === "BUSINESS");
  const personalAccounts = accounts.filter((account) => account.kind !== "BUSINESS");

  const byCategory = new Map<string, { type: string; total: number }>();
  for (const row of transactions) {
    if (row.reversesTransactionId) continue;
    const key = `${row.type}:${row.category?.name ?? "Uncategorised"}`;
    const current = byCategory.get(key) ?? { type: row.type, total: 0 };
    current.total += Number(row.amount);
    byCategory.set(key, current);
  }
  const categoryRows = [...byCategory.entries()].sort((a, b) => b[1].total - a[1].total).slice(0, 8);

  const filterHref = (next: Partial<FinanceSearch>) => {
    const query = new URLSearchParams();
    const values = { type, review, ...next };
    if (values.type) query.set("type", values.type);
    if (values.review) query.set("review", values.review);
    const text = query.toString();
    return text ? `/finance?${text}` : "/finance";
  };

  return (
    <AppShell
      actor={actor}
      eyebrow="Stewardship"
      title="Finance"
      subtitle="Recorded income and expenses, with verification and reversals. These are records, not an audited account."
      crumbs={[{ label: "Finance" }]}
    >
      <Notice ok={ok} error={error} />

      <div className="notice-band">
        <span className="ico" aria-hidden="true">◈</span>
        <div>
          <strong>Recorded totals are not audited financial statements.</strong> This register does not compute profit.
          Business and personal accounts are kept separate; personal accounts are visible only to accounts with
          financial access.
        </div>
      </div>

      <div className="kpi-strip">
        <div className="kpi">
          <span className="label">Recorded income</span>
          <span className="value" style={{ fontSize: 21 }}>{money(income)}</span>
          <span className="hint">On this view</span>
        </div>
        <div className="kpi">
          <span className="label">Recorded expenses</span>
          <span className="value" style={{ fontSize: 21 }}>{money(expense)}</span>
          <span className="hint">On this view</span>
        </div>
        <div className="kpi">
          <span className="label">Awaiting verification</span>
          <span className="value">{unverified}</span>
          <span className="hint">Still marked as recorded</span>
        </div>
        <div className="kpi">
          <span className="label">Accounts</span>
          <span className="value">{accounts.length}</span>
          <span className="hint">
            {businessAccounts.length} business · {personalAccounts.length} personal
          </span>
        </div>
      </div>

      <Section title="Accounts" hint="A transaction belongs to exactly one account.">
        <div className="grid two">
          <div className="card">
            <h3 className="mt-0">Business accounts</h3>
            {businessAccounts.length === 0 ? <p className="empty">No business account recorded.</p> : null}
            <ul className="list tight">
              {businessAccounts.map((account) => (
                <li key={account.id}>
                  <div>
                    <span className="title">{account.name}</span>
                    <div className="muted">
                      {account.currency}
                      {account.notes ? ` · ${account.notes}` : ""}
                    </div>
                  </div>
                  <Badge tone="ok">business</Badge>
                </li>
              ))}
            </ul>
          </div>
          <div className="card">
            <h3 className="mt-0">Personal accounts</h3>
            {personalAccounts.length === 0 ? <p className="empty">No personal account recorded.</p> : null}
            <ul className="list tight">
              {personalAccounts.map((account) => (
                <li key={account.id}>
                  <div>
                    <span className="title">{account.name}</span>
                    <div className="muted">
                      {account.currency}
                      {account.notes ? ` · ${account.notes}` : ""}
                    </div>
                  </div>
                  <Badge tone="outline">personal · restricted</Badge>
                </li>
              ))}
            </ul>
          </div>
        </div>
      </Section>

      <Section
        title="Transaction register"
        id="transactions"
        action={
          <div className="segmented">
            <Link className={!type ? "active" : ""} href={filterHref({ type: undefined })}>
              All
            </Link>
            <Link className={type === "INCOME" ? "active" : ""} href={filterHref({ type: "INCOME" })}>
              Income
            </Link>
            <Link className={type === "EXPENSE" ? "active" : ""} href={filterHref({ type: "EXPENSE" })}>
              Expenses
            </Link>
          </div>
        }
      >
        <div className="segmented mb-1">
          <Link className={!review ? "active" : ""} href={filterHref({ review: undefined })}>
            All statuses
          </Link>
          <Link className={review === "RECORDED" ? "active" : ""} href={filterHref({ review: "RECORDED" })}>
            Recorded
          </Link>
          <Link className={review === "VERIFIED" ? "active" : ""} href={filterHref({ review: "VERIFIED" })}>
            Verified
          </Link>
          <Link className={review === "DISPUTED" ? "active" : ""} href={filterHref({ review: "DISPUTED" })}>
            Disputed
          </Link>
        </div>

        <div className="card">
          {transactions.length === 0 ? (
            <EmptyState title="No transaction on this view">Adjust the filters or record the first transaction.</EmptyState>
          ) : (
            <div className="stack">
              {transactions.map((transaction) => {
                const isReversal = Boolean(transaction.reversesTransactionId);
                const isReversed = reversedIds.has(transaction.id);
                return (
                  <div key={transaction.id} style={{ paddingBottom: 12, borderBottom: "1px solid var(--line)" }}>
                    <div className="spread">
                      <div>
                        <strong className="numeric" style={{ fontSize: 17 }}>
                          {money(transaction.amount.toString())}
                        </strong>{" "}
                        <Badge tone={transaction.type === "INCOME" ? "ok" : "danger"}>{label(transaction.type)}</Badge>{" "}
                        {isReversal ? <Badge tone="info">reversal</Badge> : null}
                        {isReversed ? <Badge tone="outline">reversed</Badge> : null}
                        <div className="muted">
                          {transaction.description} · {shortDate(transaction.occurredAt)}
                          {transaction.division ? ` · ${transaction.division.name}` : ""}
                        </div>
                        <div className="muted">
                          {transaction.account.name} ({label(transaction.account.kind)}) · {label(transaction.method)} ·{" "}
                          {transaction.category?.name ?? "Uncategorised"} · recorded by {transaction.recordedBy.name}
                        </div>
                      </div>
                      <Badge tone={statusTone(transaction.reviewStatus)}>{label(transaction.reviewStatus)}</Badge>
                    </div>

                    {canReview && transaction.reviewStatus === "RECORDED" ? (
                      <Detail id={`review-${transaction.id}`} summary="Verify or dispute">
                        <form action={reviewTransactionAction}>
                          <input type="hidden" name="id" value={transaction.id} />
                          <div className="form-grid two">
                            <div>
                              <label htmlFor={`reviewStatus-${transaction.id}`}>Decision</label>
                              <select id={`reviewStatus-${transaction.id}`} name="reviewStatus" defaultValue="VERIFIED">
                                <option value="VERIFIED">Verified</option>
                                <option value="DISPUTED">Disputed</option>
                              </select>
                            </div>
                            <div>
                              <label htmlFor={`reviewNote-${transaction.id}`}>Evidence</label>
                              <input id={`reviewNote-${transaction.id}`} name="note" maxLength={500} />
                            </div>
                          </div>
                          <button className="btn small" type="submit" style={{ marginTop: 8 }}>
                            Save decision
                          </button>
                        </form>
                      </Detail>
                    ) : null}

                    {canWrite && !isReversed && !isReversal ? (
                      <Detail id={`reverse-${transaction.id}`} summary="Reverse this transaction">
                        <form action={reverseTransactionAction}>
                          <input type="hidden" name="id" value={transaction.id} />
                          <label htmlFor={`reverseReason-${transaction.id}`}>Reason</label>
                          <input id={`reverseReason-${transaction.id}`} name="reason" required minLength={3} maxLength={500} />
                          <p className="muted">A reversal adds an opposite entry. The original is never edited or deleted.</p>
                          <button className="btn small danger" type="submit">
                            Record reversal
                          </button>
                        </form>
                      </Detail>
                    ) : null}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </Section>

      <Section title="Recorded totals by category" hint="Derived from the rows on this view. Not an audited statement.">
        <div className="card">
          {categoryRows.length === 0 ? (
            <p className="empty">No categorised transaction on this view.</p>
          ) : (
            <ul className="list tight">
              {categoryRows.map(([key, row]) => (
                <li key={key}>
                  <div>
                    <span className="title">{key.split(":")[1]}</span>
                    <div className="muted">{label(row.type)}</div>
                  </div>
                  <span className="numeric">{money(row.total)}</span>
                </li>
              ))}
            </ul>
          )}
        </div>
      </Section>

      {canWrite ? (
        <Section title="Record a transaction" id="record-transaction">
          <div className="card">
            <Detail id="new-transaction" summary="Income or expense" defaultOpen>
              <form action={addTransactionAction}>
                <div className="form-grid two">
                  <div>
                    <label htmlFor="txType">Type</label>
                    <select id="txType" name="type" defaultValue="INCOME">
                      <option value="INCOME">Income</option>
                      <option value="EXPENSE">Expense</option>
                    </select>
                  </div>
                  <div>
                    <label htmlFor="txAmount">Amount (₦)</label>
                    <input id="txAmount" name="amount" type="number" min={0.01} step="0.01" required inputMode="decimal" />
                  </div>
                  <div>
                    <label htmlFor="txDate">Date</label>
                    <input id="txDate" name="occurredAt" type="date" defaultValue={today()} required />
                  </div>
                  <div>
                    <label htmlFor="txMethod">Method</label>
                    <select id="txMethod" name="method" defaultValue="CASH">
                      <option value="CASH">Cash</option>
                      <option value="TRANSFER">Transfer</option>
                      <option value="POS">POS</option>
                      <option value="CHEQUE">Cheque</option>
                      <option value="OTHER">Other</option>
                    </select>
                  </div>
                  <div>
                    <label htmlFor="txDivision">Division (optional)</label>
                    <select id="txDivision" name="divisionId" defaultValue="">
                      <option value="">Organisation-wide</option>
                      {divisions.map((division) => (
                        <option key={division.id} value={division.id}>
                          {division.name}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label htmlFor="txCategory">Category (optional)</label>
                    <select id="txCategory" name="categoryId" defaultValue="">
                      <option value="">Uncategorised</option>
                      {categories.map((category) => (
                        <option key={category.id} value={category.id}>
                          {category.name} ({label(category.type)})
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label htmlFor="txAccount">Account</label>
                    <select id="txAccount" name="accountId" defaultValue={accounts[0]?.id ?? ""}>
                      {accounts.map((account) => (
                        <option key={account.id} value={account.id}>
                          {account.name} ({label(account.kind)})
                        </option>
                      ))}
                    </select>
                  </div>
                </div>
                <label htmlFor="txDescription">Description</label>
                <input id="txDescription" name="description" required maxLength={500} />
                <button className="btn wide" type="submit" style={{ marginTop: 12 }}>
                  Save transaction
                </button>
              </form>
            </Detail>
          </div>
        </Section>
      ) : null}
    </AppShell>
  );
}
