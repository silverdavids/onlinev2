"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import protobuf from "protobufjs";
import type { LiveMatch } from "@/src/domain/live";
import { applyLiveCodes, applyLiveDiff, mapLiveFeedGame, mergeLiveMatches } from "@/src/live/liveFeedMapper";

const DEFAULT_EVENTS_URL = "https://live.smbet.net/events";
const RETRY_DELAY_MS = 5000;
const PROTO_FILES = [
  "/protos/event.proto",
  "/protos/game.proto",
  "/protos/market.proto",
  "/protos/odd.proto",
  "/protos/scores.proto",
  "/protos/team.proto",
];

type LiveFeedState = {
  matches: LiveMatch[];
  isConnecting: boolean;
  error: string | null;
  lastUpdatedAt: string | null;
};

const liveEventsUrl = (): string =>
  process.env.NEXT_PUBLIC_LIVE_EVENTS_URL?.trim() || DEFAULT_EVENTS_URL;

const decodePayload = (payload: string): Uint8Array => {
  const binary = window.atob(payload);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  return bytes;
};

const gameListFromEnvelope = (value: unknown): unknown[] => {
  if (!value || typeof value !== "object") return [];
  const obj = (value as { obj?: unknown }).obj;
  return Array.isArray(obj) ? obj : [];
};

export const useLiveFeed = (): LiveFeedState & { refresh: () => void } => {
  const rootRef = useRef<protobuf.Root | null>(null);
  const [reconnectSeq, setReconnectSeq] = useState(0);
  const [state, setState] = useState<LiveFeedState>({
    matches: [],
    isConnecting: true,
    error: null,
    lastUpdatedAt: null,
  });

  const refresh = useCallback(() => {
    setReconnectSeq((current) => current + 1);
    setState((current) => ({ ...current, isConnecting: true, error: null }));
  }, []);

  useEffect(() => {
    let cancelled = false;
    let events: EventSource | null = null;
    let retryTimer: ReturnType<typeof setTimeout> | undefined;

    const update = (change: (matches: LiveMatch[]) => LiveMatch[]) => {
      setState((current) => ({
        matches: change(current.matches),
        isConnecting: false,
        error: null,
        lastUpdatedAt: new Date().toISOString(),
      }));
    };

    const fail = (error: string) => {
      setState((current) => ({ ...current, isConnecting: false, error }));
    };

    const connect = async () => {
      try {
        const root = rootRef.current ?? (await protobuf.load(PROTO_FILES));
        if (cancelled) return;
        rootRef.current = root;
        const eventType = root.lookupType("bet720_protocol_buffers.Event");
        const stream = new EventSource(liveEventsUrl());
        events = stream;

        // every connection starts with a full snapshot, so matches that ended
        // while disconnected go
        stream.onopen = () => update(() => []);

        stream.onerror = () => {
          fail("Live feed connection failed.");
          // the browser retries a dropped stream itself, but gives up after an
          // HTTP error
          if (stream.readyState === EventSource.CLOSED && !cancelled) {
            retryTimer = setTimeout(refresh, RETRY_DELAY_MS);
          }
        };

        const listen = (name: string, handle: (data: string) => void) => {
          stream.addEventListener(name, (message) => {
            try {
              handle(message.data);
            } catch {
              fail("A live feed update could not be decoded.");
            }
          });
        };

        listen("buffers", (data) => {
          const decoded = eventType.toObject(eventType.decode(decodePayload(data)), {
            arrays: true,
            objects: true,
          });
          const incoming = gameListFromEnvelope(decoded)
            .map(mapLiveFeedGame)
            .filter((match): match is LiveMatch => match !== null)
            .filter((match) => !match.league.includes("Esoccer"));
          if (incoming.length === 0) return;
          update((matches) => mergeLiveMatches(matches, incoming));
        });

        listen("buffer-diffs", (data) => {
          const diff: unknown = JSON.parse(data);
          update((matches) => applyLiveDiff(matches, diff));
        });

        listen("codes", (data) => {
          const codes = JSON.parse(data) as Record<string, number>;
          update((matches) => applyLiveCodes(matches, codes));
        });

        listen("expired-key", (data) => {
          const matchId = data.replace(/^live_game_/, "").replace(/^buffer_/, "");
          update((matches) => matches.filter((match) => match.matchId !== matchId));
        });
      } catch (error) {
        fail(error instanceof Error ? error.message : "Live feed connection failed.");
      }
    };

    void connect();

    return () => {
      cancelled = true;
      clearTimeout(retryTimer);
      events?.close();
    };
  }, [reconnectSeq, refresh]);

  return useMemo(() => ({ ...state, refresh }), [refresh, state]);
};
