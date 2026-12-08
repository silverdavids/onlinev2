/**
 * routes/my-bets.$betId.tsx — BET RECEIPT detail page (/my-bets/:betId).
 * Shows every leg of one placed bet plus stake/odds/payout summary.
 * Uses the identity-scoped /api/Online/MyBets/{id} endpoint and embedded Bets.
 */
import { createFileRoute, Link, useParams } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { ArrowLeft } from "lucide-react";
import type { PlacedBet } from "@/lib/betslip";
import { formatLiveClock, formatUgx } from "@/lib/betting-data";
import { smartBetApi } from "@/lib/api-smartbet";
import { useAuth } from "@/hooks/use-auth";
import { useLiveGames } from "@/hooks/use-live-games";

export const Route = createFileRoute("/my-bets/$betId")({
  head: () => ({
    meta: [
      { title: "Bet receipt · SMARTBET" },
      {
        name: "description",
        content:
          "Full receipt details for your SMARTBET booking: selections, odds, stake and payout in UGX.",
      },
      { property: "og:title", content: "Bet receipt · SMARTBET" },
      {
        property: "og:description",
        content: "Selections, odds, stake and payout for your SMARTBET booking.",
      },
    ],
  }),
  component: BetReceipt,
});

const statusStyles: Record<string, string> = {
  open: "bg-secondary text-secondary-foreground",
  won: "bg-accent text-accent-foreground",
  lost: "bg-muted text-muted-foreground",
  refunded: "bg-secondary text-secondary-foreground",
  cancelled: "bg-muted text-muted-foreground",
};

function BetReceipt() {
  const { user } = useAuth();
  const { matches: liveMatches } = useLiveGames();
  const userId = user?.id;
  const { betId } = useParams({ from: "/my-bets/$betId" });
  const [fetchedBet, setFetchedBet] = useState<{
    userId: string;
    betId: string;
    receipt: PlacedBet;
  } | null>(null);
  const [loading, setLoading] = useState(false);
  const bet =
    fetchedBet?.userId === userId && fetchedBet?.betId === betId ? fetchedBet.receipt : null;

  useEffect(() => {
    setFetchedBet(null);
    setLoading(false);
    if (!userId) return;
    const accountId = userId;
    let mounted = true;
    setLoading(true);

    async function loadReceipt() {
      try {
        const remoteReceipt = await smartBetApi.getReceiptById(betId);
        if (mounted && remoteReceipt)
          setFetchedBet({ userId: accountId, betId, receipt: remoteReceipt });
      } catch {
        if (mounted) setFetchedBet(null);
      } finally {
        if (mounted) setLoading(false);
      }
    }

    void loadReceipt();
    return () => {
      mounted = false;
    };
  }, [betId, userId]);

  return (
    <main className="mx-auto max-w-3xl px-3 py-4">
      <Link
        to="/my-bets"
        className="mb-3 inline-flex items-center gap-1 text-xs font-semibold text-muted-foreground hover:text-foreground"
      >
        <ArrowLeft className="h-4 w-4" /> Back to my bets
      </Link>

      {loading ? (
        <p className="rounded-lg border border-border bg-card px-4 py-10 text-center text-sm text-muted-foreground">
          Loading bet receipt…
        </p>
      ) : !bet ? (
        <p className="rounded-lg border border-border bg-card px-4 py-10 text-center text-sm text-muted-foreground">
          This receipt is no longer available.
        </p>
      ) : (
        <article className="overflow-hidden rounded-lg border border-border bg-card">
          <header className="flex items-center gap-2 border-b border-border px-3 py-2">
            <span className="font-mono text-xs font-bold">{bet.code}</span>
            <span className="text-xs text-muted-foreground">{bet.placedAt}</span>
            <span
              className={`ml-auto rounded px-2 py-0.5 text-[11px] font-bold uppercase ${
                statusStyles[bet.status] || statusStyles["open"]
              }`}
            >
              {bet.status}
            </span>
          </header>

          {bet.selections.length === 0 ? (
            <p className="px-3 py-6 text-center text-xs text-muted-foreground">
              No selection details available for this receipt.
            </p>
          ) : (
            <div className="divide-y divide-border">
              {bet.selections.map((s) => {
                const liveMatch = liveMatches.find((match) => match.id === s.matchId);
                const liveInfo = liveMatch?.live;
                const clockLabel = liveInfo
                  ? formatLiveClock(liveInfo, liveMatch.liveDetails?.period)
                  : null;

                return (
                  <div key={s.id} className="flex items-center gap-3 px-3 py-2.5">
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-sm font-bold">{s.match}</p>
                      {liveInfo && clockLabel && (
                        <div className="mt-1 flex items-center gap-2">
                          <span className="rounded bg-live px-1.5 py-0.5 text-[10px] font-bold text-live-foreground">
                            {clockLabel}
                          </span>
                          <span className="font-mono text-xs font-bold tabular-nums text-live">
                            {liveInfo.homeScore} - {liveInfo.awayScore}
                          </span>
                        </div>
                      )}
                      <p className="mt-0.5 text-xs text-muted-foreground">
                        {s.market} · <span className="font-semibold text-foreground">{s.pick}</span>
                      </p>
                    </div>
                    <span className="shrink-0 text-sm font-bold tabular-nums">
                      {s.odds.toFixed(2)}
                    </span>
                  </div>
                );
              })}
            </div>
          )}

          <footer className="grid grid-cols-3 gap-2 bg-secondary px-3 py-3 text-center">
            <div>
              <p className="text-[11px] uppercase text-muted-foreground">Stake</p>
              <p className="text-sm font-bold tabular-nums">{formatUgx(bet.stake)}</p>
            </div>
            <div>
              <p className="text-[11px] uppercase text-muted-foreground">Odds</p>
              <p className="text-sm font-bold tabular-nums">{bet.totalOdds.toFixed(2)}</p>
            </div>
            <div>
              <p className="text-[11px] uppercase text-muted-foreground">
                {bet.status === "won" ? "Payout" : "Potential"}
              </p>
              <p className="text-sm font-bold tabular-nums text-accent">
                {formatUgx(bet.potential)}
              </p>
            </div>
          </footer>
        </article>
      )}
    </main>
  );
}
