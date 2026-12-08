/**
 * routes/deposit.tsx — DEPOSIT page.
 *
 * Integrates directly with:
 * - SmartBet Mobile Money Deposit API (POST /api/Online/MobileMoneyDepositRequest)
 * - Real-time USSD Payment Status Polling (GET /api/Online/DepositStatus/{code})
 * - Wallet status and financial confirmation from SmartBet
 */
import { useEffect, useRef, useState } from "react";
import { createFileRoute, Link, useRouter } from "@tanstack/react-router";
import { toast } from "sonner";
import {
  Smartphone,
  CheckCircle2,
  AlertCircle,
  Copy,
  RotateCw,
  ArrowRight,
  ShieldCheck,
  Lock,
} from "lucide-react";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Button } from "@/components/ui/button";
import { formatUgx } from "@/lib/betting-data";
import { useAuth } from "@/hooks/use-auth";
import { useWallet } from "@/hooks/use-wallet";
import { ApiError, smartBetApi } from "@/lib/api-smartbet";
import { usePaymentPoller } from "@/hooks/use-payment-poller";

export const Route = createFileRoute("/deposit")({
  validateSearch: (search: Record<string, unknown>): { reference?: string } => {
    const reference = search["reference"];
    return typeof reference === "string" && reference.trim() ? { reference: reference.trim() } : {};
  },
  head: () => ({
    meta: [
      { title: "Deposit · SMARTBET" },
      {
        name: "description",
        content:
          "Top up your SMARTBET wallet instantly with MTN MoMo, Airtel Money or shop voucher in UGX.",
      },
      { property: "og:title", content: "Deposit · SMARTBET" },
      {
        property: "og:description",
        content: "Instant deposits with mobile money or voucher in UGX.",
      },
    ],
  }),
  component: DepositPage,
});

const methods = [
  {
    id: "mtn",
    name: "MTN MoMo",
    note: "Instant · USSD prompt · no fees",
    badge: "MTN",
    badgeClass: "bg-amber-400 text-slate-950 font-black",
  },
  {
    id: "airtel",
    name: "Airtel Money",
    note: "Instant · USSD prompt · no fees",
    badge: "Airtel",
    badgeClass: "bg-red-600 text-white font-black",
  },
  {
    id: "voucher",
    name: "Shop Deposit",
    note: "Redeem deposit code from shop cashier",
    badge: "Shop",
    badgeClass: "bg-emerald-500 text-white font-black",
  },
];

const quickAmounts = [2000, 5000, 10000, 20000, 50000, 100000];

function DepositPage() {
  const { user, isAuthenticated, loading } = useAuth();
  const { reference } = Route.useSearch();
  if (loading || !isAuthenticated || !user) {
    return (
      <main className="mx-auto max-w-md px-3 py-6">
        <h1 className="mb-4 font-display text-2xl font-bold uppercase tracking-wide">Deposit</h1>
        <section className="space-y-3 rounded-xl border border-border bg-card p-5 text-center">
          {loading ? (
            <p role="status" className="text-sm text-muted-foreground">
              Loading your account?
            </p>
          ) : (
            <>
              <Lock className="mx-auto h-5 w-5 text-accent" />
              <p className="text-sm font-semibold">Sign in to deposit</p>
              <Button asChild>
                <Link to="/auth" search={{ tab: "login" }}>
                  Sign in
                </Link>
              </Button>
            </>
          )}
        </section>
      </main>
    );
  }
  return <DepositPageContent key={user.id} reference={reference} />;
}

function DepositPageContent({ reference }: { reference: string | undefined }) {
  const router = useRouter();
  const { balance, bonusBalance, phoneNumber, loading, refresh, syncBalance } = useWallet();
  const [method, setMethod] = useState("mtn");
  const [phone, setPhone] = useState("");
  const [phoneEdited, setPhoneEdited] = useState(false);
  const [promoCode, setPromoCode] = useState("");
  const [amount, setAmount] = useState(10000);
  const [submitting, setSubmitting] = useState(false);
  const submittingRef = useRef(false);
  const [depositCheck, setDepositCheck] = useState<"checking" | "ready" | "unavailable">(
    "checking",
  );
  const [voucherCode, setVoucherCode] = useState("");
  const [redeemingVoucher, setRedeemingVoucher] = useState(false);
  const [voucherResult, setVoucherResult] = useState<{
    code: string;
    amount: number;
    balance: number;
  } | null>(null);

  useEffect(() => {
    if (!phoneEdited && phoneNumber) {
      setPhone(phoneNumber);
    }
  }, [phoneEdited, phoneNumber]);

  // Poller hook for real-time USSD tracking
  const poller = usePaymentPoller((creditedAmount, newBal) => {
    if (typeof newBal === "number") {
      syncBalance(newBal);
    }
    void refresh();
    toast.success(`Deposit confirmed! ${formatUgx(creditedAmount)} credited to your wallet.`);
  });

  const { startPolling } = poller;
  useEffect(() => {
    if (depositCheck !== "checking") return;
    let cancelled = false;
    const status = reference
      ? smartBetApi.getDepositStatus(reference)
      : smartBetApi.getActiveMobileMoneyDeposit();
    void status.then(
      (active) => {
        if (cancelled) return;
        if (active?.code)
          startPolling(active.code, active.amount, "", active.confirmationWindowClosed);
        setDepositCheck("ready");
      },
      () => {
        if (!cancelled) setDepositCheck("unavailable");
      },
    );
    return () => {
      cancelled = true;
    };
  }, [depositCheck, reference, startPolling]);

  async function resetDeposit() {
    await router.navigate({ to: "/deposit", search: {}, replace: true });
    poller.reset();
    setVoucherResult(null);
    setDepositCheck("checking");
  }

  async function onRedeemVoucher(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const cleanCode = voucherCode.trim().toUpperCase();
    if (!cleanCode) {
      toast.error("Please enter a deposit voucher code");
      return;
    }

    setRedeemingVoucher(true);
    try {
      const res = await smartBetApi.redeemDeposit(cleanCode);
      const credited = res?.amount;
      const updatedBal = typeof res?.balance === "number" ? res.balance : res?.Balance;
      if (res?.success !== true || typeof credited !== "number" || typeof updatedBal !== "number")
        throw new Error(res?.message || "SmartBet did not confirm the voucher redemption.");
      syncBalance(updatedBal);
      void refresh();

      toast.success(
        res?.message ||
          `Voucher redeemed successfully! ${formatUgx(credited)} added to your wallet.`,
      );
      setVoucherResult({ code: cleanCode, amount: credited, balance: updatedBal });
      setVoucherCode("");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Voucher redemption failed");
    } finally {
      setRedeemingVoucher(false);
    }
  }

  async function onSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (submittingRef.current || depositCheck !== "ready" || poller.isWaitingApproval) return;
    if (amount < 1000) {
      toast.error("Minimum deposit is UGX 1,000");
      return;
    }
    if (phone.replace(/\D/g, "").length < 9) {
      toast.error("Please enter a valid mobile money phone number");
      return;
    }

    submittingRef.current = true;
    setSubmitting(true);

    try {
      // 1. Request deposit via SmartBet Mobile Money API (POST /api/Online/MobileMoneyDepositRequest)
      const res = await smartBetApi.requestMobileMoneyDeposit(amount, phone, promoCode || null);
      const code = res.code || res.transactionCode;
      if (!code || String(res.status).toUpperCase() !== "PENDING")
        throw new Error(res.message || "SmartBet did not confirm the deposit request.");

      // Poll the transaction status reported by SmartBet.
      startPolling(code, res.amount || amount, res.existing ? "" : phone);
      void router.navigate({ to: "/deposit", search: { reference: code }, replace: true });
    } catch (err) {
      if (err instanceof ApiError && err.status && err.status >= 400 && err.status < 500) {
        toast.error(err.message);
      } else {
        toast.error("Submission is unconfirmed. Checking for an active deposit.");
        setDepositCheck("checking");
      }
    } finally {
      submittingRef.current = false;
      setSubmitting(false);
    }
  }

  return (
    <main className="mx-auto max-w-md px-3 py-6">
      <div className="mb-4 flex items-center justify-between gap-3">
        <div>
          <h1 className="font-display text-2xl font-bold uppercase tracking-wide">Deposit</h1>
          <p className="text-xs text-muted-foreground">
            Current balance:{" "}
            <span className="font-bold text-foreground">
              {loading || balance === null ? "—" : formatUgx(balance)}
            </span>
            {bonusBalance !== null && bonusBalance > 0 && (
              <span className="ml-2 font-semibold text-accent">
                · Bonus {formatUgx(bonusBalance)}
              </span>
            )}
          </p>
        </div>
        <Link
          to="/transactions"
          className="inline-flex h-8 items-center rounded-md border border-border bg-card px-3 text-xs font-semibold text-muted-foreground transition-colors hover:text-foreground"
        >
          History
        </Link>
      </div>

      {/* ─────────────────────────────────────────────────────────────────────────────
          STATE 1: WAITING FOR USSD PIN APPROVAL ON PHONE (POLLING)
          ───────────────────────────────────────────────────────────────────────────── */}
      {poller.isWaitingApproval ? (
        <section className="space-y-4 rounded-xl border border-border bg-card p-5 text-center shadow-lg">
          {/* Animated telecom prompt pulse */}
          <div className="relative mx-auto flex h-16 w-16 items-center justify-center rounded-full bg-accent/15">
            <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-accent/20 opacity-75" />
            <Smartphone className="relative h-8 w-8 text-accent animate-bounce" />
          </div>

          <div>
            <h2 className="mt-2 font-display text-lg font-bold">
              {poller.confirmationWindowClosed
                ? "Deposit Awaiting Reconciliation"
                : poller.countdown
                  ? "Await Payment Confirmation"
                  : "Deposit Pending"}
            </h2>
            <p className="mt-1 text-xs text-muted-foreground">
              {poller.confirmationWindowClosed
                ? "The confirmation window ended. A confirmed payment will still be credited."
                : poller.phone && poller.countdown > 0
                  ? `Approve the USSD prompt on ${poller.phone} when it arrives.`
                  : "We’ll keep checking this deposit for confirmation."}
            </p>
          </div>

          <div className="rounded-lg border border-border bg-secondary/50 p-3 text-left space-y-2.5">
            <div className="flex items-center justify-between text-xs">
              <span className="text-muted-foreground">Amount</span>
              <span className="font-bold tabular-nums text-foreground">
                {formatUgx(poller.amount)}
              </span>
            </div>
            <div className="flex items-center justify-between text-xs">
              <span className="text-muted-foreground">Reference</span>
              <span className="flex items-center gap-1 font-mono font-bold text-foreground">
                {poller.code}
                <button
                  type="button"
                  aria-label="Copy code"
                  onClick={() => {
                    if (poller.code) {
                      navigator.clipboard?.writeText(poller.code);
                      toast.success("Reference copied");
                    }
                  }}
                  className="text-muted-foreground hover:text-foreground"
                >
                  <Copy className="h-3 w-3" />
                </button>
              </span>
            </div>
          </div>

          <Button
            type="button"
            variant="outline"
            className="w-full text-xs"
            onClick={poller.checkNow}
          >
            <RotateCw className="mr-1 h-3.5 w-3.5" /> Check Status
          </Button>
          {poller.confirmationWindowClosed && (
            <Button type="button" className="w-full text-xs" onClick={resetDeposit}>
              Start a New Deposit
            </Button>
          )}
        </section>
      ) : poller.status === "success" ? (
        /* ─────────────────────────────────────────────────────────────────────────────
           STATE 2: DEPOSIT CONFIRMED & CREDITED
           ───────────────────────────────────────────────────────────────────────────── */
        <section className="space-y-4 rounded-xl border border-emerald-500/30 bg-emerald-500/10 p-6 text-center">
          <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-full bg-emerald-500/20 text-emerald-500">
            <CheckCircle2 className="h-8 w-8" />
          </div>

          <div>
            <h2 className="font-display text-xl font-bold text-foreground">Deposit Successful!</h2>
            <p className="mt-1 text-xs text-muted-foreground">
              Your wallet has been credited with{" "}
              <strong className="text-foreground">{formatUgx(poller.amount)}</strong>.
            </p>
          </div>

          <div className="rounded-lg border border-border bg-card p-3 space-y-1 text-xs">
            <div className="flex justify-between">
              <span className="text-muted-foreground">Transaction Code</span>
              <span className="font-mono font-bold text-foreground">{poller.code}</span>
            </div>
            <div className="flex justify-between">
              <span className="text-muted-foreground">New Balance</span>
              <span className="font-bold text-accent">
                {poller.newBalance == null && balance === null
                  ? "—"
                  : formatUgx(poller.newBalance ?? balance ?? 0)}
              </span>
            </div>
          </div>

          <div className="flex gap-2 pt-2">
            <Button
              type="button"
              variant="outline"
              onClick={resetDeposit}
              className="flex-1 text-xs"
            >
              Deposit Again
            </Button>
            <Button
              type="button"
              onClick={() => router.navigate({ to: "/" })}
              className="flex-1 text-xs bg-accent text-accent-foreground hover:opacity-90"
            >
              Place Bets <ArrowRight className="ml-1 h-3.5 w-3.5" />
            </Button>
          </div>
        </section>
      ) : voucherResult ? (
        <section className="space-y-4 rounded-xl border border-accent/40 bg-card p-5 text-center shadow-[var(--shadow-card)]">
          <CheckCircle2 className="mx-auto h-10 w-10 text-accent" />
          <h2 className="font-display text-lg font-bold">Voucher redeemed</h2>
          <dl className="space-y-2 rounded-lg bg-secondary/50 p-3 text-left text-xs">
            <div className="flex justify-between gap-2">
              <dt>Voucher</dt>
              <dd className="font-mono font-semibold">{voucherResult.code}</dd>
            </div>
            <div className="flex justify-between gap-2">
              <dt>Credited</dt>
              <dd className="font-semibold">{formatUgx(voucherResult.amount)}</dd>
            </div>
            <div className="flex justify-between gap-2">
              <dt>New balance</dt>
              <dd className="font-semibold">{formatUgx(voucherResult.balance)}</dd>
            </div>
          </dl>
          <Button type="button" variant="outline" onClick={resetDeposit} className="w-full">
            Make another deposit
          </Button>
        </section>
      ) : poller.status === "failed" ? (
        /* ─────────────────────────────────────────────────────────────────────────────
           STATE 3: PROVIDER FAILURE
           ───────────────────────────────────────────────────────────────────────────── */
        <section className="space-y-4 rounded-xl border border-destructive/30 bg-destructive/10 p-5 text-center">
          <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-full bg-destructive/20 text-destructive">
            <AlertCircle className="h-6 w-6" />
          </div>

          <div>
            <h2 className="font-display text-lg font-bold">Deposit Declined</h2>
            <p className="mt-1 text-xs text-muted-foreground">{poller.errorMessage}</p>
          </div>

          <Button type="button" variant="outline" onClick={resetDeposit} className="w-full text-xs">
            Try Again
          </Button>
        </section>
      ) : (
        /* ─────────────────────────────────────────────────────────────────────────────
           STATE 4: DEPOSIT INPUT FORM
           ───────────────────────────────────────────────────────────────────────────── */
        <>
          <div className="space-y-2">
            {methods.map((m) => (
              <button
                key={m.id}
                type="button"
                onClick={() => setMethod(m.id)}
                aria-pressed={method === m.id}
                className={`flex w-full items-center justify-between rounded-lg border px-4 py-3 text-left transition-colors ${
                  method === m.id
                    ? "border-accent bg-accent/10"
                    : "border-border bg-card hover:bg-muted/50"
                }`}
              >
                <div className="flex items-center gap-3">
                  <span
                    className={`rounded px-2 py-0.5 text-[10px] tracking-wider uppercase ${m.badgeClass}`}
                  >
                    {m.badge}
                  </span>
                  <span>
                    <span className="block text-sm font-semibold">{m.name}</span>
                    <span className="block text-xs text-muted-foreground">{m.note}</span>
                  </span>
                </div>
                <span
                  className={`h-4 w-4 rounded-full border-2 ${
                    method === m.id ? "border-accent bg-accent" : "border-muted-foreground"
                  }`}
                />
              </button>
            ))}
          </div>

          {method === "voucher" ? (
            <form
              className="mt-4 space-y-4 rounded-lg border border-border bg-card p-4"
              onSubmit={onRedeemVoucher}
            >
              <div className="space-y-1.5">
                <Label htmlFor="dep-voucher">Deposit code</Label>
                <Input
                  id="dep-voucher"
                  value={voucherCode}
                  onChange={(e) => setVoucherCode(e.target.value.toUpperCase())}
                  placeholder="e.g. VCH-8821-9921"
                  className="font-mono uppercase text-sm tracking-wider"
                  required
                />
                <p className="text-[11px] text-muted-foreground">
                  Enter the code from SMARTBET shop cashier
                </p>
              </div>

              <Button
                type="submit"
                className="w-full bg-emerald-600 hover:bg-emerald-700 text-white font-bold"
                disabled={redeemingVoucher || !voucherCode.trim()}
              >
                {redeemingVoucher ? "Verifying & Crediting..." : "Redeem code"}
              </Button>
            </form>
          ) : (
            <form
              className="mt-4 space-y-4 rounded-lg border border-border bg-card p-4"
              onSubmit={onSubmit}
            >
              <div className="space-y-1.5">
                <Label htmlFor="dep-phone">Mobile money phone number</Label>
                <Input
                  id="dep-phone"
                  inputMode="tel"
                  value={phone}
                  onChange={(e) => {
                    setPhoneEdited(true);
                    setPhone(e.target.value);
                  }}
                  placeholder="0772 000 000"
                  required
                />
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="dep-amount">Amount (UGX)</Label>
                <Input
                  id="dep-amount"
                  inputMode="numeric"
                  value={amount}
                  onChange={(e) => setAmount(Number(e.target.value.replace(/\D/g, "")) || 0)}
                />
              </div>

              <div className="flex flex-wrap gap-2">
                {quickAmounts.map((q) => (
                  <button
                    key={q}
                    type="button"
                    onClick={() => setAmount(q)}
                    className={`rounded-full px-3 py-1.5 text-xs font-bold transition-colors ${
                      amount === q
                        ? "bg-accent text-accent-foreground"
                        : "bg-secondary text-secondary-foreground hover:bg-secondary/80"
                    }`}
                  >
                    +{q.toLocaleString()}
                  </button>
                ))}
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="dep-promo" className="text-xs text-muted-foreground">
                  Promo Code (Optional)
                </Label>
                <Input
                  id="dep-promo"
                  value={promoCode}
                  onChange={(e) => setPromoCode(e.target.value)}
                  placeholder="Enter promo code"
                  className="uppercase font-mono"
                />
              </div>

              {depositCheck === "unavailable" && (
                <Button
                  type="button"
                  variant="outline"
                  className="w-full"
                  onClick={() => setDepositCheck("checking")}
                >
                  Retry Deposit Status Check
                </Button>
              )}
              <Button
                type="submit"
                className="w-full"
                disabled={submitting || depositCheck !== "ready" || amount < 1000}
              >
                {submitting ? "Initiating USSD Prompt..." : `Deposit ${formatUgx(amount)}`}
              </Button>

              <p className="text-[11px] text-muted-foreground text-center">
                Minimum deposit UGX 1,000. You will receive an instant USSD prompt on your phone.
              </p>
            </form>
          )}
        </>
      )}
    </main>
  );
}
