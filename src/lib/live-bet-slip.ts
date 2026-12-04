import type { Match, Outcome } from "./betting-data";
import type { Selection } from "./betslip";

export function selectionFromOutcome(
  match: Match,
  marketId: string,
  marketName: string,
  outcome: Outcome,
): Selection {
  return {
    id: `${match.id}-${marketId}-${outcome.id}`,
    matchId: match.id,
    match: `${match.home} v ${match.away}`,
    market: marketName,
    pick: outcome.label,
    betOption: outcome.betOption ?? outcome.id,
    odds: outcome.odds,
    ...(outcome.line !== undefined ? { line: outcome.line } : {}),
    ...(outcome.betCategory !== undefined ? { betCategory: outcome.betCategory } : {}),
    ...(outcome.matchOddId !== undefined ? { matchOddId: outcome.matchOddId } : {}),
    ...(outcome.bookMakerId !== undefined ? { bookMakerId: outcome.bookMakerId } : {}),
    isLive: Boolean(match.live),
    ...(match.liveDetails ? { liveDetails: match.liveDetails } : {}),
  };
}

function sameCode(left: string | undefined, right: string | undefined) {
  return left?.trim().toUpperCase() === right?.trim().toUpperCase();
}

export function resolveLiveSelections(draft: Selection[], matches: Match[]): Selection[] {
  return draft.map((selection) => {
    if (!selection.isLive) return selection;
    const match = matches.find((game) => game.id === selection.matchId);
    if (!match) return { ...selection, unavailable: true };

    for (const market of match.markets) {
      for (const outcome of market.outcomes) {
        if (
          !sameCode(selection.betCategory, outcome.betCategory) ||
          !sameCode(selection.betOption, outcome.betOption) ||
          (selection.bookMakerId && selection.bookMakerId !== outcome.bookMakerId)
        )
          continue;

        const current = selectionFromOutcome(match, market.id, market.name, outcome);
        // Older drafts have no line. Require a matching button ID to recover it.
        const sameLine = String(selection.line ?? "") === String(current.line ?? "");
        if (!sameLine && !(selection.line === undefined && selection.id === current.id)) continue;
        if (outcome.locked) return { ...selection, unavailable: true };

        const odds =
          selection.liveQuote?.feedOdds === current.odds ? selection.liveQuote.odds : current.odds;
        return {
          ...current,
          id: selection.id,
          odds,
          oddsChanged: selection.odds !== odds || current.odds !== odds,
          liveQuote: { feedOdds: current.odds, odds },
        };
      }
    }

    return { ...selection, unavailable: true };
  });
}

export function applyLiveOddsChanges(
  draft: Selection[],
  submitted: Selection[],
  details: unknown,
): Selection[] {
  const result = details as { Message?: string; ChangedOdds?: Record<string, unknown>[] } | null;
  if (result?.Message !== "OddsChanged" || !Array.isArray(result.ChangedOdds)) return draft;
  const changes = result.ChangedOdds;
  return draft.map((selection) => {
    if (!selection.isLive) return selection;
    const posted = submitted.find((leg) => leg.id === selection.id);
    if (!posted?.liveQuote) return selection;
    const change = changes.find(
      (leg) =>
        leg?.["IsLive"] === true &&
        String(leg["MatchId"]) === posted.matchId &&
        typeof leg["BetCategory"] === "string" &&
        sameCode(leg["BetCategory"], posted.betCategory) &&
        typeof leg["BetOption"] === "string" &&
        sameCode(leg["BetOption"], posted.betOption) &&
        String(leg["Line"] ?? "") === String(posted.line ?? ""),
    );
    const odds = change?.["Odd"];
    if (typeof odds !== "number" || !Number.isFinite(odds) || odds <= 1) return selection;
    return { ...selection, liveQuote: { feedOdds: posted.liveQuote.feedOdds, odds } };
  });
}

export function verifyLiveSelectionPrices(shown: Selection[], current: Selection[]) {
  if (current.some((selection) => selection.unavailable))
    throw new Error("A live selection is unavailable. Remove it or wait for its odds to return.");
  if (current.some((selection, index) => selection.isLive && selection.odds !== shown[index].odds))
    throw new Error("Live odds changed. Review the updated slip before submitting.");
}
