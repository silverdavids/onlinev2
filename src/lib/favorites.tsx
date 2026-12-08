import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useNavigate } from "@tanstack/react-router";
import { toast } from "sonner";
import type { Match } from "@/lib/betting-data";
import { useAuth } from "@/hooks/use-auth";
type FavoriteMatchRecord = Pick<
  Match,
  "home" | "away" | "league" | "country" | "sport" | "startsAt"
> & {
  matchId: string;
  pinnedAt: string;
};

type FavoriteLeagueRecord = Pick<Match, "league" | "country" | "sport"> & {
  key: string;
  pinnedAt: string;
};

type UserFavoritesPayload = {
  matches: FavoriteMatchRecord[];
  leagues: FavoriteLeagueRecord[];
  updatedAt?: string;
};

const emptyFavorites: UserFavoritesPayload = { matches: [], leagues: [] };

export type LeaguePinInput = {
  league: string;
  country?: string;
  sport?: string;
};

type FavoritesContextValue = {
  favoriteMatches: FavoriteMatchRecord[];
  favoriteLeagues: FavoriteLeagueRecord[];
  loading: boolean;
  totalCount: number;
  isMatchFavorited: (matchId: string) => boolean;
  isLeagueFavorited: (league: string, country?: string) => boolean;
  toggleFavoriteMatch: (match: Match) => void;
  toggleFavoriteLeague: (input: LeaguePinInput) => void;
  removeFavoriteMatch: (matchId: string) => void;
  removeFavoriteLeague: (key: string) => void;
  clearFavorites: () => void;
};

const FavoritesContext = createContext<FavoritesContextValue | null>(null);

export function normalizeLeagueKey(league: string, country = "International"): string {
  const cleanCountry = (country || "International").trim().toLowerCase();
  const cleanLeague = (league || "").trim().toLowerCase();
  return `${cleanCountry}:::${cleanLeague}`;
}

function getStorageKey(userId: string): string {
  return `smartbet_favorites_${userId}`;
}

function hasStringFields(value: unknown, fields: string[]): boolean {
  return (
    value !== null &&
    typeof value === "object" &&
    fields.every((field) => typeof (value as Record<string, unknown>)[field] === "string")
  );
}

function readLocalFavorites(userId: string): UserFavoritesPayload {
  try {
    const parsed = JSON.parse(
      localStorage.getItem(getStorageKey(userId)) ?? "null",
    ) as Partial<UserFavoritesPayload> | null;
    return {
      matches: Array.isArray(parsed?.matches)
        ? parsed.matches.filter((match) =>
            hasStringFields(match, [
              "matchId",
              "home",
              "away",
              "league",
              "country",
              "sport",
              "startsAt",
            ]),
          )
        : [],
      leagues: Array.isArray(parsed?.leagues)
        ? parsed.leagues.filter((league) =>
            hasStringFields(league, ["key", "league", "country", "sport"]),
          )
        : [],
    };
  } catch {
    return emptyFavorites;
  }
}

export function FavoritesProvider({ children }: { children: ReactNode }) {
  const { user, isAuthenticated, loading: authLoading } = useAuth();
  const navigate = useNavigate();
  const activeUserId = !authLoading && isAuthenticated ? (user?.id ?? null) : null;
  const [snapshot, setSnapshot] = useState<{ userId: string; data: UserFavoritesPayload } | null>(
    null,
  );
  const snapshotRef = useRef(snapshot);
  const { matches: favoriteMatches, leagues: favoriteLeagues } =
    snapshot?.userId === activeUserId ? snapshot.data : emptyFavorites;
  const loading = authLoading || (activeUserId !== null && snapshot?.userId !== activeUserId);

  useEffect(() => {
    if (activeUserId === null) {
      snapshotRef.current = null;
      setSnapshot(null);
      return;
    }

    const userId = activeUserId;
    function reload() {
      const next = { userId, data: readLocalFavorites(userId) };
      snapshotRef.current = next;
      setSnapshot(next);
    }

    reload();
    function handleStorage(event: StorageEvent) {
      if (event.key === null || event.key === getStorageKey(userId)) reload();
    }
    window.addEventListener("storage", handleStorage);
    return () => window.removeEventListener("storage", handleStorage);
  }, [activeUserId]);

  const persist = useCallback(
    (matches: FavoriteMatchRecord[], leagues: FavoriteLeagueRecord[]) => {
      if (!activeUserId) return false;
      const data = { matches, leagues, updatedAt: new Date().toISOString() };
      try {
        localStorage.setItem(getStorageKey(activeUserId), JSON.stringify(data));
      } catch {
        toast.error("Favorites could not be saved in this browser.");
        return false;
      }
      const next = { userId: activeUserId, data };
      snapshotRef.current = next;
      setSnapshot(next);
      return true;
    },
    [activeUserId],
  );

  const requireAuthPrompt = useCallback(() => {
    toast("Sign in to pin favorites", {
      description: "Log in to save matches and leagues to My Favorites.",
      action: {
        label: "Login",
        onClick: () => {
          void navigate({ to: "/auth", search: { tab: "login" } });
        },
      },
    });
  }, [navigate]);

  const matchIdSet = useMemo(
    () => new Set(favoriteMatches.map((m) => m.matchId)),
    [favoriteMatches],
  );

  const leagueKeySet = useMemo(() => new Set(favoriteLeagues.map((l) => l.key)), [favoriteLeagues]);

  const isMatchFavorited = useCallback((matchId: string) => matchIdSet.has(matchId), [matchIdSet]);

  const isLeagueFavorited = useCallback(
    (league: string, country = "International") =>
      leagueKeySet.has(normalizeLeagueKey(league, country)),
    [leagueKeySet],
  );

  const toggleFavoriteMatch = useCallback(
    (match: Match) => {
      if (authLoading) return;
      if (!activeUserId) {
        requireAuthPrompt();
        return;
      }

      const snapshot = snapshotRef.current;
      if (snapshot?.userId !== activeUserId) return;
      const current = snapshot.data;
      const exists = current.matches.some((m) => m.matchId === match.id);
      if (exists) {
        const next = current.matches.filter((m) => m.matchId !== match.id);
        if (!persist(next, current.leagues)) return;
        toast("Removed from My Favorites", {
          description: `${match.home} v ${match.away}`,
        });
      } else {
        const record: FavoriteMatchRecord = {
          matchId: match.id,
          home: match.home,
          away: match.away,
          league: match.league,
          country: match.country,
          sport: match.sport,
          startsAt: match.startsAt,
          pinnedAt: new Date().toISOString(),
        };
        const next = [record, ...current.matches];
        if (!persist(next, current.leagues)) return;
        toast("Pinned to My Favorites", {
          description: `${match.home} v ${match.away}`,
        });
      }
    },
    [authLoading, activeUserId, persist, requireAuthPrompt],
  );

  const toggleFavoriteLeague = useCallback(
    ({ league, country = "International", sport = "Football" }: LeaguePinInput) => {
      if (authLoading) return;
      if (!activeUserId) {
        requireAuthPrompt();
        return;
      }

      const cleanLeague = league.trim();
      const cleanCountry = (country || "International").trim();
      if (!cleanLeague) return;

      const key = normalizeLeagueKey(cleanLeague, cleanCountry);
      const snapshot = snapshotRef.current;
      if (snapshot?.userId !== activeUserId) return;
      const current = snapshot.data;
      const exists = current.leagues.some((l) => l.key === key);

      if (exists) {
        const next = current.leagues.filter((l) => l.key !== key);
        if (!persist(current.matches, next)) return;
        toast("League unpinned", {
          description: `${cleanCountry} · ${cleanLeague}`,
        });
      } else {
        const record: FavoriteLeagueRecord = {
          key,
          league: cleanLeague,
          country: cleanCountry,
          sport,
          pinnedAt: new Date().toISOString(),
        };
        const next = [record, ...current.leagues];
        if (!persist(current.matches, next)) return;
        toast("League pinned to My Favorites", {
          description: `${cleanCountry} · ${cleanLeague}`,
        });
      }
    },
    [authLoading, activeUserId, persist, requireAuthPrompt],
  );

  const removeFavoriteMatch = useCallback(
    (matchId: string) => {
      if (!activeUserId) return;
      const snapshot = snapshotRef.current;
      if (snapshot?.userId !== activeUserId) return;
      const current = snapshot.data;
      persist(
        current.matches.filter((m) => m.matchId !== matchId),
        current.leagues,
      );
    },
    [activeUserId, persist],
  );

  const removeFavoriteLeague = useCallback(
    (key: string) => {
      if (!activeUserId) return;
      const snapshot = snapshotRef.current;
      if (snapshot?.userId !== activeUserId) return;
      const current = snapshot.data;
      persist(
        current.matches,
        current.leagues.filter((l) => l.key !== key),
      );
    },
    [activeUserId, persist],
  );

  const clearFavorites = useCallback(() => {
    if (!activeUserId) return;
    if (persist([], [])) toast("Cleared all favorites");
  }, [activeUserId, persist]);

  const value = useMemo<FavoritesContextValue>(
    () => ({
      favoriteMatches,
      favoriteLeagues,
      loading,
      totalCount: favoriteMatches.length + favoriteLeagues.length,
      isMatchFavorited,
      isLeagueFavorited,
      toggleFavoriteMatch,
      toggleFavoriteLeague,
      removeFavoriteMatch,
      removeFavoriteLeague,
      clearFavorites,
    }),
    [
      favoriteMatches,
      favoriteLeagues,
      loading,
      isMatchFavorited,
      isLeagueFavorited,
      toggleFavoriteMatch,
      toggleFavoriteLeague,
      removeFavoriteMatch,
      removeFavoriteLeague,
      clearFavorites,
    ],
  );

  return <FavoritesContext.Provider value={value}>{children}</FavoritesContext.Provider>;
}

export function useFavorites(): FavoritesContextValue {
  const ctx = useContext(FavoritesContext);
  if (!ctx) {
    throw new Error("useFavorites must be used inside FavoritesProvider");
  }
  return ctx;
}
