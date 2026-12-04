import { useEffect, useState } from "react";
import type { Match } from "@/lib/betting-data";
import { liveFeed } from "@/lib/live-feed";

export function useLiveGames() {
  // A shared subscriber can start the feed before a lazy route hydrates.
  const [matches, setMatches] = useState<Match[]>([]);
  const [status, setStatus] = useState<ReturnType<typeof liveFeed.getStatus>>("connecting");

  useEffect(() => {
    const unsubscribeStatus = liveFeed.subscribeStatus(setStatus);
    const unsubscribeMatches = liveFeed.subscribe(setMatches);
    return () => {
      unsubscribeStatus();
      unsubscribeMatches();
    };
  }, []);

  return {
    matches,
    status,
    loading: status === "connecting" && matches.length === 0,
    refresh: () => liveFeed.requestRefresh(),
    isRealTime: status === "connected" && matches.length > 0,
  };
}
