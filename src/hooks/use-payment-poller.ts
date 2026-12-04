/**
 * hooks/use-payment-poller.ts
 * ─────────────────────────────────────────────────────────────────────────────
 * Real-time Mobile Money USSD prompt poller for MTN MoMo & Airtel Money.
 *
 * Automatically monitors payment verification status via:
 *   GET /api/Online/DepositStatus/{code}
 * Tracks telecom USSD timeout countdown (90s window), live balance updates,
 * from SmartBet.
 * ─────────────────────────────────────────────────────────────────────────────
 */
import { useState, useEffect, useRef, useCallback } from "react";
import { smartBetApi, type DepositStatusResponse } from "@/lib/api-smartbet";

export type PollerStatus = "idle" | "prompt_sent" | "polling" | "success" | "failed";

export interface PollerState {
  status: PollerStatus;
  code: string | null;
  amount: number;
  phone: string;
  countdown: number;
  confirmationWindowClosed: boolean;
  newBalance: number | null;
  errorMessage: string | null;
}

const POLLING_INTERVAL_MS = 3000;
const INITIAL_COUNTDOWN_SECONDS = 90;

export function usePaymentPoller(onSuccess?: (amount: number, balance?: number) => void) {
  const [state, setState] = useState<PollerState>({
    status: "idle",
    code: null,
    amount: 0,
    phone: "",
    countdown: INITIAL_COUNTDOWN_SECONDS,
    confirmationWindowClosed: false,
    newBalance: null,
    errorMessage: null,
  });

  const pollTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const countdownTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const activeCodeRef = useRef<string | null>(null);
  const inFlightCodeRef = useRef<string | null>(null);
  const onSuccessRef = useRef(onSuccess);

  useEffect(() => {
    onSuccessRef.current = onSuccess;
  }, [onSuccess]);

  const cleanup = useCallback(() => {
    if (pollTimerRef.current) {
      clearTimeout(pollTimerRef.current);
      pollTimerRef.current = null;
    }
    if (countdownTimerRef.current) {
      clearInterval(countdownTimerRef.current);
      countdownTimerRef.current = null;
    }
    activeCodeRef.current = null;
  }, []);

  const checkStatus = useCallback(
    async (code: string, currentAmount: number) => {
      if (activeCodeRef.current !== code || inFlightCodeRef.current === code) return;
      if (pollTimerRef.current) clearTimeout(pollTimerRef.current);
      inFlightCodeRef.current = code;
      let nextPollDelay = POLLING_INTERVAL_MS;

      try {
        const res: DepositStatusResponse = await smartBetApi.getDepositStatus(code);
        if (activeCodeRef.current !== code || res.code !== code) return;

        if (res.status === "SUCCESSFUL") {
          cleanup();
          setState((prev) => ({
            ...prev,
            amount: res.amount || currentAmount,
            status: "success",
            newBalance: res.balance ?? null,
          }));
          onSuccessRef.current?.(res.amount || currentAmount, res.balance);
        } else if (res.status === "FAILED") {
          cleanup();
          setState((prev) => ({
            ...prev,
            status: "failed",
            errorMessage: "The mobile money provider reported that the payment failed.",
          }));
        } else if (res.confirmationWindowClosed) {
          setState((prev) => ({ ...prev, confirmationWindowClosed: true }));
          nextPollDelay = 15000;
        }
      } catch {
        // Keep checking the same reference after a temporary status error.
      } finally {
        if (inFlightCodeRef.current === code) inFlightCodeRef.current = null;
        if (activeCodeRef.current === code) {
          pollTimerRef.current = setTimeout(() => checkStatus(code, currentAmount), nextPollDelay);
        }
      }
    },
    [cleanup],
  );

  const startPolling = useCallback(
    (code: string, amount: number, phone: string, confirmationWindowClosed = false) => {
      cleanup();
      activeCodeRef.current = code;

      setState({
        status: "prompt_sent",
        code,
        amount,
        phone,
        countdown: INITIAL_COUNTDOWN_SECONDS,
        confirmationWindowClosed,
        newBalance: null,
        errorMessage: null,
      });

      // The display timer does not decide whether the payment has finished.
      countdownTimerRef.current = setInterval(() => {
        setState((prev) =>
          prev.countdown > 0 ? { ...prev, countdown: prev.countdown - 1 } : prev,
        );
      }, 1000);

      // Start initial status poll after 2 seconds
      pollTimerRef.current = setTimeout(() => {
        setState((prev) => (prev.status === "prompt_sent" ? { ...prev, status: "polling" } : prev));
        checkStatus(code, amount);
      }, 2000);
    },
    [cleanup, checkStatus],
  );

  const checkNow = useCallback(() => {
    if (state.code) void checkStatus(state.code, state.amount);
  }, [state.code, state.amount, checkStatus]);

  const reset = useCallback(() => {
    cleanup();
    setState({
      status: "idle",
      code: null,
      amount: 0,
      phone: "",
      countdown: INITIAL_COUNTDOWN_SECONDS,
      confirmationWindowClosed: false,
      newBalance: null,
      errorMessage: null,
    });
  }, [cleanup]);

  useEffect(() => {
    return () => {
      cleanup();
    };
  }, [cleanup]);

  return {
    ...state,
    startPolling,
    checkNow,
    reset,
    isWaitingApproval: state.status === "prompt_sent" || state.status === "polling",
  };
}
