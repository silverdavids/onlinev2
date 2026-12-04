import protobuf from "protobufjs";
import { API_CONFIG } from "./api-config";
import { adaptLiveGame, type LiveGameRaw } from "./matches-adapter";
import type { Match } from "./betting-data";

type FeedStatus = "connecting" | "connected" | "disconnected" | "error";
type MatchListener = (matches: Match[]) => void;
type StatusListener = (status: FeedStatus) => void;
type Market = NonNullable<LiveGameRaw["bt"]>[number];
type Score = NonNullable<LiveGameRaw["sc"]>;
type GameDiff = Omit<Partial<LiveGameRaw>, "sc"> & {
  id?: string | number;
  odds?: Market[];
  sc?: Score & { stats?: Score };
  scores?: Score & { stats?: Score };
  seconds?: number | string;
  mn?: number | string;
  period?: number | string;
  matchState?: string | number;
};

const SNAPSHOT_INTERVAL_MS = 10 * 60 * 1000;
const baseUrl = API_CONFIG.liveGamesBaseUrl.trim().replace(/\/+$/, "");
const feedUrl = /^https?:\/\//i.test(baseUrl) ? baseUrl : `https://${baseUrl}`;

let schema: Promise<protobuf.Type> | undefined;

function loadSchema() {
  schema ??= protobuf
    .load("/protos/event.proto")
    .then((root) => root.lookupType("bet720_protocol_buffers.Event"))
    .catch((error: unknown) => {
      schema = undefined;
      throw error;
    });
  return schema;
}

function decodeGames(eventType: protobuf.Type, payload: unknown): LiveGameRaw[] {
  const base64 =
    typeof payload === "object" && payload !== null && "data" in payload ? payload.data : payload;
  if (typeof base64 !== "string") throw new Error("Invalid live feed buffer");

  const bytes = Uint8Array.from(atob(base64), (byte) => byte.charCodeAt(0));
  const { obj, bmId } = eventType.toObject(eventType.decode(bytes)) as {
    obj?: LiveGameRaw[];
    bmId?: number;
  };
  return (obj ?? []).flatMap((game) => {
    if (!isMatchId(game.std) || game.inf?.toLowerCase().includes("esoccer")) return [];
    return [game.bm === undefined && bmId !== undefined ? { ...game, bm: bmId } : game];
  });
}

function isMatchId(value: unknown): value is string | number {
  return /^[1-9]\d*$/.test(String(value)) && Number(value) <= 2147483647;
}

function marketKey(market: Market) {
  return `${market.n?.trim().toUpperCase()}|${market.l ?? market.h ?? ""}`;
}

function mergeGame(previous: LiveGameRaw, diff: GameDiff): LiveGameRaw {
  const {
    b,
    bt,
    odds,
    btRemove,
    sc,
    scores,
    tm,
    seconds,
    minute,
    mn,
    tss,
    p,
    period,
    st,
    matchState,
  } = diff;
  const next = { ...previous };
  if (typeof b === "number") next.b = b;
  const clock = tm ?? seconds;
  if (clock !== undefined) {
    delete next.minute;
    delete next.tss;
    if (typeof clock === "string" && /^\d+:\d{2}$/.test(clock)) {
      next.tss = clock;
      delete next.tm;
    } else if (clock !== "" && Number.isFinite(Number(clock))) {
      next.tm = Number(clock);
    }
  }
  const liveMinute = minute ?? mn;
  if (liveMinute != null && liveMinute !== "" && Number.isFinite(Number(liveMinute))) {
    next.minute = Number(liveMinute);
  }
  if (tss != null) next.tss = tss;
  const livePeriod = p ?? period;
  if (livePeriod != null) next.p = livePeriod;
  const state = st ?? matchState;
  if (state != null) next.st = String(state);

  const score = [
    sc?.goal,
    sc?.GOAL,
    sc?.stats?.GOAL,
    scores?.goal,
    scores?.GOAL,
    scores?.stats?.GOAL,
  ].find(
    (value) =>
      (Array.isArray(value) && value.length >= 2 && value.slice(0, 2).every(Number.isFinite)) ||
      (typeof value === "string" && /^\d+\s*:\s*\d+$/.test(value)),
  );
  if (score !== undefined) next.sc = { goal: score };

  const incoming = bt ?? odds;
  if (incoming || btRemove) {
    const markets = new Map(previous.bt?.map((market) => [marketKey(market), market]));
    for (const market of incoming ?? []) markets.set(marketKey(market), market);
    for (const key of btRemove ?? []) markets.delete(key.trim().toUpperCase());
    next.bt = [...markets.values()];
  }
  return next;
}

class LiveFeed {
  private stream: EventSource | undefined;
  private session: AbortController | undefined;
  private status: FeedStatus = "disconnected";
  private matches = new Map<string, { raw: LiveGameRaw; match: Match }>();
  private matchListeners = new Set<MatchListener>();
  private statusListeners = new Set<StatusListener>();
  private snapshot: { changes: Map<string, GameDiff[]>; result: Promise<boolean> } | undefined;
  private refreshTimer: ReturnType<typeof setInterval> | undefined;
  private retryTimer: ReturnType<typeof setTimeout> | undefined;
  private retries = 0;

  private setStatus(status: FeedStatus) {
    if (this.status === status) return;
    const wasConnected = this.status === "connected";
    this.status = status;
    for (const listener of this.statusListeners) listener(status);
    if (wasConnected !== (status === "connected")) this.publish();
  }

  private put(raw: LiveGameRaw) {
    this.matches.set(String(raw.std), { raw, match: adaptLiveGame(raw) });
  }

  private publish() {
    const matches = this.getMatches();
    for (const listener of this.matchListeners) listener(matches);
  }

  private async connect(session: AbortController) {
    try {
      const eventType = await loadSchema();
      if (session.signal.aborted) return;
      const stream = new EventSource(feedUrl + "/events");
      this.stream = stream;
      stream.onopen = () => {
        if (this.stream !== stream) return;
        const recovering = this.status === "error";
        this.retries = 0;
        this.setStatus("connected");
        if (recovering) void this.requestRefresh();
      };
      stream.onerror = () => {
        if (this.stream !== stream) return;
        this.setStatus("error");
        // EventSource retries interruptions itself. A terminal close needs a new instance.
        if (stream.readyState === EventSource.CLOSED) {
          this.stream = undefined;
          stream.close();
          this.scheduleReconnect(session);
        }
      };
      const listen = (name: string, handle: (data: string) => void) => {
        stream.addEventListener(name, (event) => {
          if (this.stream !== stream) return;
          try {
            handle((event as MessageEvent<string>).data);
          } catch (error) {
            console.warn(`[Live feed] Ignored invalid ${name} event`, error);
          }
        });
      };
      listen("buffers", (data) => {
        const games = decodeGames(eventType, data);
        for (const game of games) {
          const id = String(game.std);
          this.snapshot?.changes.set(id, []);
          this.put(game);
        }
        if (games.length) this.publish();
      });
      listen("buffer-diffs", (data) => {
        const diff = JSON.parse(data) as GameDiff | null;
        const matchId = diff?.std ?? diff?.id;
        if (!diff || !isMatchId(matchId)) return;
        const id = String(matchId);
        const previous = this.matches.get(id);
        const changes = this.snapshot?.changes;
        if (!previous) {
          // Apply early diffs over the snapshot if it introduces this match.
          const pending = changes?.get(id);
          if (changes && pending === undefined) changes.set(id, [diff]);
          else if (pending?.length) pending.push(diff);
          return;
        }
        this.put(mergeGame(previous.raw, diff));
        changes?.set(id, []);
        this.publish();
      });
      listen("expired-key", (data) => {
        const key = /^(?:live_game_|buffer_)([1-9]\d*)$/.exec(data);
        const id = key?.[1];
        if (!id) return;
        this.snapshot?.changes.set(id, []);
        if (this.matches.delete(id)) this.publish();
      });
    } catch (error) {
      if (session.signal.aborted) return;
      console.warn("[Live feed] Could not start the event stream", error);
      this.setStatus("error");
      this.scheduleReconnect(session);
    }
  }

  private scheduleReconnect(session: AbortController) {
    if (this.retryTimer !== undefined) return;
    const delay = Math.min(1000 * 2 ** this.retries, 15000);
    this.retries = Math.min(this.retries + 1, 4);
    this.retryTimer = setTimeout(() => {
      this.retryTimer = undefined;
      void this.connect(session);
    }, delay);
  }

  private start() {
    if (this.session || typeof window === "undefined") return;
    const session = new AbortController();
    this.session = session;
    this.setStatus("connecting");
    void this.connect(session);
    void this.requestRefresh();
    this.refreshTimer = setInterval(() => void this.requestRefresh(), SNAPSHOT_INTERVAL_MS);
  }

  private stop() {
    this.session?.abort();
    this.session = undefined;
    this.snapshot = undefined;
    const stream = this.stream;
    this.stream = undefined;
    stream?.close();
    clearInterval(this.refreshTimer);
    clearTimeout(this.retryTimer);
    this.refreshTimer = undefined;
    this.retryTimer = undefined;
    this.retries = 0;
    this.matches.clear();
    this.setStatus("disconnected");
  }

  public requestRefresh(): Promise<boolean> {
    const session = this.session;
    if (!session) return Promise.resolve(false);
    if (this.snapshot) return this.snapshot.result;

    const changes = new Map<string, GameDiff[]>();
    const result = this.loadSnapshot(session.signal, changes).finally(() => {
      if (this.snapshot?.changes === changes) this.snapshot = undefined;
    });
    this.snapshot = { changes, result };
    return result;
  }

  private async loadSnapshot(signal: AbortSignal, changes: Map<string, GameDiff[]>) {
    try {
      const [eventType, response] = await Promise.all([
        loadSchema(),
        fetch(feedUrl + "/snapshot", {
          cache: "no-store",
          credentials: "omit",
          signal: AbortSignal.any([signal, AbortSignal.timeout(10000)]),
        }),
      ]);
      if (!response.ok) throw new Error(`Snapshot returned HTTP ${response.status}`);
      const buffers: unknown = await response.json();
      if (signal.aborted || !Array.isArray(buffers)) return false;
      const games = buffers.flatMap((buffer: unknown) => decodeGames(eventType, buffer));
      // The publisher may return an empty snapshot during refresh. Expiry events still apply.
      if (!games.length) return true;

      // Stream events received during the request take precedence over its older snapshot.
      const ids = new Set(games.map((game) => String(game.std)));
      for (const id of this.matches.keys()) {
        if (!ids.has(id) && !changes.has(id)) this.matches.delete(id);
      }
      for (const game of games) {
        const pending = changes.get(String(game.std));
        if (!pending) this.put(game);
        else if (pending.length) this.put(pending.reduce(mergeGame, game));
      }
      this.publish();
      return true;
    } catch (error) {
      if (!signal.aborted) console.warn("[Live feed] Snapshot unavailable", error);
      return false;
    }
  }

  public subscribe(listener: MatchListener) {
    this.matchListeners.add(listener);
    listener(this.getMatches());
    this.start();
    return () => {
      this.matchListeners.delete(listener);
      if (!this.matchListeners.size) this.stop();
    };
  }

  public subscribeStatus(listener: StatusListener) {
    this.statusListeners.add(listener);
    listener(this.status);
    return () => this.statusListeners.delete(listener);
  }

  public getStatus() {
    return this.status;
  }

  public getMatches(): Match[] {
    return Array.from(this.matches.values(), ({ match }) =>
      this.status === "connected"
        ? match
        : {
            ...match,
            markets: match.markets.map((market) => ({
              ...market,
              outcomes: market.outcomes.map((outcome) => ({ ...outcome, locked: true })),
            })),
          },
    );
  }
}

export const liveFeed = new LiveFeed();
