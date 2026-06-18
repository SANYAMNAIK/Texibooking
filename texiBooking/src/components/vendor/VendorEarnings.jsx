import React, { useEffect, useMemo, useState } from "react";
import axios from "axios";
import { FiArrowDownLeft, FiArrowUpRight, FiClock, FiRefreshCw, FiRepeat, FiShoppingBag } from "react-icons/fi";

const API_BASE_URL = import.meta.env.VITE_API_BASE_URL || "http://localhost:3003";

const number = (value) => (Number.isFinite(Number(value)) ? Number(value) : 0);
const formatCurrency = (value) => `INR ${number(value).toFixed(2)}`;

const formatDateTime = (value) => {
  if (!value) return "-";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "-" : date.toLocaleString();
};

const normalizeTransactionType = (value) => String(value || "").trim().toLowerCase();

const getTransactionTone = (value) => {
  const type = normalizeTransactionType(value);
  if (["credit", "earned", "earning", "income", "topup", "refund", "bonus", "commission_credit"].includes(type)) return "credit";
  if (["debit", "withdrawal", "payout", "deduction", "fee", "charge"].includes(type)) return "debit";
  return "neutral";
};

const getTransactionIcon = (value) => {
  const type = normalizeTransactionType(value);
  if (["payout", "withdrawal"].includes(type)) return FiArrowUpRight;
  if (["bonus", "refund", "topup"].includes(type)) return FiArrowDownLeft;
  if (["ride", "fare", "commission", "commission_credit"].includes(type)) return FiShoppingBag;
  return FiRepeat;
};

const VendorEarnings = () => {
  const [summary, setSummary] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [payoutAmount, setPayoutAmount] = useState("");
  const [payoutBusy, setPayoutBusy] = useState(false);
  const token = localStorage.getItem("token");

  const fetchSummary = async () => {
    if (!token) return;
    setLoading(true);
    setError("");
    try {
      const res = await axios.get(`${API_BASE_URL}/api/v1/vendor/earnings/summary`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      setSummary(res.data || {});
    } catch (err) {
      setError(err?.response?.data?.message || "Unable to load earnings");
    } finally {
      setLoading(false);
    }
  };

  const requestPayout = async () => {
    if (!payoutAmount) return;
    setPayoutBusy(true);
    setError("");
    try {
      await axios.post(
        `${API_BASE_URL}/api/v1/vendor/payouts/request`,
        { amount: Number(payoutAmount), method: "manual" },
        { headers: { Authorization: `Bearer ${token}` } }
      );
      setPayoutAmount("");
      fetchSummary();
    } catch (err) {
      setError(err?.response?.data?.message || "Unable to request payout");
    } finally {
      setPayoutBusy(false);
    }
  };

  useEffect(() => {
    fetchSummary();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const earnings = summary?.earnings || {};
  const incentives = summary?.incentives || {};
  const walletTx = summary?.walletTransactions || [];
  const payoutHistory = summary?.payoutHistory || [];
  const rideBreakdown = summary?.rides || [];
  const daily = summary?.daily || [];
  const weekly = summary?.weekly || [];

  const walletStats = useMemo(() => {
    return walletTx.reduce(
      (acc, tx) => {
        const amount = number(tx?.amount);
        const tone = getTransactionTone(tx?.type);
        if (tone === "credit") acc.credits += amount;
        else if (tone === "debit") acc.debits += amount;
        acc.count += 1;
        return acc;
      },
      { credits: 0, debits: 0, count: 0 }
    );
  }, [walletTx]);

  return (
    <div className="vendor-panel-split vendor-earnings-shell">
      <div className="vendor-card vendor-earnings">
        <div className="vendor-earnings-head">
          <div>
            <h3>Earnings and Wallet</h3>
            <p className="vendor-muted" style={{ margin: "6px 0 0" }}>
              Review ride income, payout readiness, and your wallet activity in one place.
            </p>
          </div>
          <button className="vendor-button secondary" type="button" onClick={fetchSummary} disabled={loading}>
            {loading ? "Refreshing..." : "Refresh"}
          </button>
        </div>

        {error && <div className="vendor-muted vendor-earnings-error">{error}</div>}

        <div className="vendor-grid vendor-earnings-kpi-grid">
          <div className="vendor-card vendor-earnings-kpi">
            <small className="vendor-muted">Today</small>
            <h3>{formatCurrency(earnings.today)}</h3>
            <small className="vendor-muted">This week {formatCurrency(earnings.week)}</small>
          </div>
          <div className="vendor-card vendor-earnings-kpi">
            <small className="vendor-muted">Total earnings</small>
            <h3>{formatCurrency(earnings.total)}</h3>
            <small className="vendor-muted">
              Trips this week: {incentives.ridesThisWeek || 0}/{incentives.target || 0}
            </small>
          </div>
          <div className="vendor-card vendor-earnings-kpi">
            <small className="vendor-muted">Tips earned</small>
            <h3>{formatCurrency(earnings.tipsTotal)}</h3>
            <small className="vendor-muted">This week {formatCurrency(earnings.tipsWeek)}</small>
          </div>
          <div className="vendor-card vendor-earnings-kpi">
            <small className="vendor-muted">Wallet balance</small>
            <h3>{formatCurrency(earnings.walletBalance)}</h3>
            <small className="vendor-muted">Payout balance {formatCurrency(earnings.payoutBalance)}</small>
          </div>
        </div>

        <div className="vendor-grid vendor-earnings-kpi-grid">
          <div className="vendor-card vendor-earnings-kpi">
            <small className="vendor-muted">Incentive bonus</small>
            <h3>{formatCurrency(incentives.incentiveBonus)}</h3>
            <small className="vendor-muted">Target {incentives.target || 0} rides/week</small>
          </div>
          <div className="vendor-card vendor-earnings-kpi">
            <small className="vendor-muted">Peak bonus</small>
            <h3>{formatCurrency(incentives.peakBonusEarned)}</h3>
            <small className="vendor-muted">Per peak ride: {formatCurrency(incentives.peakBonusAmount)}</small>
          </div>
          <div className="vendor-card vendor-earnings-kpi">
            <small className="vendor-muted">Request payout</small>
            <div className="vendor-earnings-payout-row">
              <input
                type="number"
                min="1"
                value={payoutAmount}
                onChange={(e) => setPayoutAmount(e.target.value)}
                placeholder="Amount"
                style={{ width: "100%" }}
              />
              <button className="vendor-button" disabled={payoutBusy || !payoutAmount} onClick={requestPayout}>
                {payoutBusy ? "Requesting..." : "Request"}
              </button>
            </div>
            <small className="vendor-muted">Debits wallet and adds payout request.</small>
          </div>
        </div>

        <div className="vendor-grid vendor-earnings-table-grid">
          <div className="vendor-card vendor-earnings-table-card">
            <h4 style={{ margin: 0 }}>Per-ride breakdown</h4>
            <div className="table">
              <div className="table-head earnings-cols-ride">
                <span>Ride</span>
                <span>Fare</span>
                <span>Commission</span>
                <span>Tip</span>
                <span>Your share</span>
              </div>
              {loading ? (
                <p className="vendor-muted" style={{ padding: 12 }}>Loading...</p>
              ) : rideBreakdown.length === 0 ? (
                <p className="vendor-muted" style={{ padding: 12 }}>No rides yet</p>
              ) : (
                rideBreakdown.slice(0, 6).map((r) => (
                  <div key={r.bookingId} className="table-row earnings-cols-ride">
                    <span>{r.bookingId || "-"}</span>
                    <span>{formatCurrency(r.fare)}</span>
                    <span>{formatCurrency(r.commission)}</span>
                    <span>{formatCurrency(r.tip)}</span>
                    <span>{formatCurrency(r.payout)}</span>
                  </div>
                ))
              )}
            </div>
          </div>

          <div className="vendor-card vendor-earnings-table-card">
            <h4 style={{ margin: 0 }}>Daily and weekly</h4>
            <div className="vendor-pill-row">
              {(daily || []).slice(0, 4).map((d) => (
                <span key={d.date} className="vendor-chip">
                  {d.date}: {formatCurrency(d.total)}
                </span>
              ))}
            </div>
            <div className="vendor-pill-row">
              {(weekly || []).slice(0, 3).map((w) => (
                <span key={w.label} className="vendor-chip">
                  {w.label}: {formatCurrency(w.total)}
                </span>
              ))}
            </div>
          </div>
        </div>

        <div className="vendor-list vendor-earnings-stack">
          <div className="vendor-card vendor-earnings-table-card">
            <div className="vendor-earnings-wallet-head">
              <div>
                <h4 style={{ margin: 0 }}>Wallet transactions</h4>
                <p className="vendor-muted" style={{ margin: "6px 0 0" }}>
                  Latest credits, debits, and payout movements.
                </p>
              </div>

              <div className="vendor-wallet-summary">
                <span className="vendor-wallet-chip success">
                  <FiArrowDownLeft />
                  Credits {formatCurrency(walletStats.credits)}
                </span>
                <span className="vendor-wallet-chip danger">
                  <FiArrowUpRight />
                  Debits {formatCurrency(walletStats.debits)}
                </span>
                <span className="vendor-wallet-chip">
                  <FiClock />
                  {walletStats.count} entries
                </span>
              </div>
            </div>

            <div className="wallet-ledger">
              {loading ? (
                <div className="wallet-ledger-empty">
                  <FiRefreshCw />
                  <p>Loading wallet activity...</p>
                </div>
              ) : walletTx.length === 0 ? (
                <div className="wallet-ledger-empty">
                  <FiShoppingBag />
                  <p>No wallet transactions yet</p>
                  <small className="vendor-muted">Ride earnings, payouts, and adjustments will appear here.</small>
                </div>
              ) : (
                walletTx.map((tx) => {
                  const tone = getTransactionTone(tx?.type);
                  const Icon = getTransactionIcon(tx?.type);
                  const amount = number(tx?.amount);
                  const signedAmount = tone === "debit" ? `- ${formatCurrency(amount)}` : `+ ${formatCurrency(amount)}`;

                  return (
                    <article key={tx.id} className={`wallet-tx-card ${tone}`}>
                      <div className="wallet-tx-main">
                        <div className="wallet-tx-icon">
                          <Icon />
                        </div>
                        <div className="wallet-tx-copy">
                          <div className="wallet-tx-topline">
                            <strong>{tx.note || tx.ref || "Wallet update"}</strong>
                            <span className={`wallet-type-badge ${tone}`}>{tx.type || "transaction"}</span>
                          </div>
                          <p className="wallet-tx-meta">
                            <span>{tx.ref || "No reference"}</span>
                            <span>{formatDateTime(tx.createdAt)}</span>
                          </p>
                        </div>
                      </div>

                      <div className="wallet-tx-values">
                        <div>
                          <small>Amount</small>
                          <strong className={tone}>{signedAmount}</strong>
                        </div>
                        <div>
                          <small>Balance after</small>
                          <strong>{formatCurrency(tx.balanceAfter)}</strong>
                        </div>
                      </div>
                    </article>
                  );
                })
              )}
            </div>
          </div>

          <div className="vendor-card vendor-earnings-table-card">
            <div className="vendor-earnings-subhead">
              <h4 style={{ margin: 0 }}>Payout history</h4>
              <small className="vendor-muted">Latest 20</small>
            </div>
            <div className="table">
              <div className="table-head earnings-cols-payout">
                <span>Reference</span>
                <span>Amount</span>
                <span>Status</span>
                <span>Requested</span>
              </div>
              {loading ? (
                <p className="vendor-muted" style={{ padding: 12 }}>Loading...</p>
              ) : payoutHistory.length === 0 ? (
                <p className="vendor-muted" style={{ padding: 12 }}>No payouts yet</p>
              ) : (
                payoutHistory.map((p) => (
                  <div key={p.id} className="table-row earnings-cols-payout">
                    <span>{p.id}</span>
                    <span>{formatCurrency(p.amount)}</span>
                    <span className="vendor-muted">{p.status}</span>
                    <span>{formatDateTime(p.requestedAt)}</span>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};

export default VendorEarnings;
