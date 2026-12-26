import { useCallback, useEffect, useRef, useState } from 'react';
import { io as defaultIo } from 'socket.io-client';
import { SERVER_URL } from '../config/server';
import { DEFAULT_SETTINGS, EMPTY_AUCTION_STATE } from '../utils/constants';

/**
 * Hook koneksi Socket.io + state lelang real-time (ARCHITECTURE §4.B).
 *
 * - Koneksi memakai `auth: { role }` (`dashboard` | `overlay`).
 * - `state:update` menjadi sumber kebenaran snapshot; `timer:tick` hanya
 *   memperbarui sisa detik selama lelang LIVE.
 * - Event khusus dashboard (`bid:rejected`, `connector:status`,
 *   `blacklist:update`) tidak didaftarkan pada role overlay.
 * - Semua listener dilepas dan koneksi diputus saat unmount.
 */

export const SOCKET_EVENTS = Object.freeze({
  STATE_UPDATE: 'state:update',
  SETTINGS_UPDATE: 'settings:update',
  TIMER_TICK: 'timer:tick',
  TIMER_EXTENDED: 'timer:extended',
  BID_ACCEPTED: 'bid:accepted',
  BID_REJECTED: 'bid:rejected',
  AUCTION_SOLD: 'auction:sold',
  AUCTION_CANCELLED: 'auction:cancelled',
  CONNECTOR_STATUS: 'connector:status',
  BLACKLIST_UPDATE: 'blacklist:update',
});

export const ACK_TIMEOUT_MS = 10000;

/** Menyeragamkan ack server menjadi `{ ok: true, ... }` atau `{ ok: false, error }`. */
export function normalizeAck(response) {
  if (response && response.ok === true) return response;
  if (
    response &&
    response.ok === false &&
    response.error &&
    typeof response.error === 'object'
  ) {
    const code =
      typeof response.error.code === 'string' && response.error.code !== ''
        ? response.error.code
        : 'INTERNAL_ERROR';
    const message =
      typeof response.error.message === 'string' && response.error.message !== ''
        ? response.error.message
        : 'Permintaan gagal diproses server';
    return { ok: false, error: { code, message } };
  }
  return {
    ok: false,
    error: { code: 'INTERNAL_ERROR', message: 'Respons server tidak valid' },
  };
}

export function useSocket(
  role = 'dashboard',
  {
    handlers = {},
    socketFactory,
    url = SERVER_URL || undefined,
    hostKey = '',
    ackTimeoutMs = ACK_TIMEOUT_MS,
  } = {},
) {
  const normalizedRole = role === 'overlay' ? 'overlay' : 'dashboard';
  const isDashboard = normalizedRole === 'dashboard';
  const trimmedHostKey = typeof hostKey === 'string' ? hostKey.trim() : '';

  const [connected, setConnected] = useState(false);
  const [connectionError, setConnectionError] = useState(null);
  const [authError, setAuthError] = useState(false);
  const [state, setState] = useState(EMPTY_AUCTION_STATE);
  const [settings, setSettings] = useState(DEFAULT_SETTINGS);
  const [remainingSeconds, setRemainingSeconds] = useState(0);
  const [connectors, setConnectors] = useState({});
  const [blacklist, setBlacklist] = useState([]);

  const handlersRef = useRef(handlers);
  const stateRef = useRef(EMPTY_AUCTION_STATE);
  const socketRef = useRef(null);
  const pendingRef = useRef(new Map());
  const requestSeqRef = useRef(0);

  useEffect(() => {
    handlersRef.current = handlers;
  });

  const rejectPending = useCallback((error) => {
    for (const pending of pendingRef.current.values()) {
      clearTimeout(pending.timeoutId);
      pending.finish({ ok: false, error });
    }
    pendingRef.current.clear();
  }, []);

  useEffect(() => {
    setAuthError(false);
    const auth = {
      role: normalizedRole,
      ...(isDashboard && trimmedHostKey ? { hostKey: trimmedHostKey } : {}),
    };
    const socket =
      typeof socketFactory === 'function'
        ? socketFactory({ auth })
        : url
          ? defaultIo(url, { auth })
          : defaultIo({ auth });

    socketRef.current = socket;
    const bound = [];
    const bind = (event, handler) => {
      socket.on(event, handler);
      bound.push([event, handler]);
    };

    const emitHandler = (name, ...args) => {
      const callback = handlersRef.current?.[name];
      if (typeof callback === 'function') callback(...args);
    };

    bind('connect', () => {
      setConnected(true);
      setConnectionError(null);
      setAuthError(false);
    });

    bind('disconnect', () => {
      setConnected(false);
    });

    bind('connect_error', (error) => {
      setConnected(false);
      const message =
        error && typeof error.message === 'string' && error.message !== ''
          ? error.message
          : 'Tidak dapat terhubung ke server';
      setConnectionError(message);
      if (message === 'UNAUTHORIZED') {
        setAuthError(true);
      }
    });

    bind(SOCKET_EVENTS.STATE_UPDATE, (payload) => {
      const next =
        payload && typeof payload === 'object' ? payload : EMPTY_AUCTION_STATE;
      stateRef.current = next;
      setState(next);
      setRemainingSeconds(
        typeof next.remainingSeconds === 'number' && Number.isFinite(next.remainingSeconds)
          ? next.remainingSeconds
          : 0,
      );
      emitHandler('onStateUpdate', next);
    });

    bind(SOCKET_EVENTS.SETTINGS_UPDATE, (payload) => {
      const next =
        payload && typeof payload === 'object' ? payload : DEFAULT_SETTINGS;
      setSettings(next);
      emitHandler('onSettingsUpdate', next);
    });

    bind(SOCKET_EVENTS.TIMER_TICK, (payload) => {
      if (!payload || typeof payload !== 'object') return;
      if (stateRef.current.status !== 'LIVE') return;
      if (payload.auctionId !== stateRef.current.auctionId) return;
      if (typeof payload.remainingSeconds === 'number' && Number.isFinite(payload.remainingSeconds)) {
        setRemainingSeconds(payload.remainingSeconds);
      }
      emitHandler('onTimerTick', payload);
    });

    bind(SOCKET_EVENTS.TIMER_EXTENDED, (payload) => {
      if (!payload || typeof payload !== 'object') return;
      if (payload.auctionId !== stateRef.current.auctionId) return;
      if (typeof payload.remainingSeconds === 'number' && Number.isFinite(payload.remainingSeconds)) {
        setRemainingSeconds(payload.remainingSeconds);
      }
      emitHandler('onTimerExtended', payload);
    });

    bind(SOCKET_EVENTS.BID_ACCEPTED, (payload) => {
      emitHandler('onBidAccepted', payload);
    });

    bind(SOCKET_EVENTS.AUCTION_SOLD, (payload) => {
      emitHandler('onAuctionSold', payload);
    });

    bind(SOCKET_EVENTS.AUCTION_CANCELLED, (payload) => {
      emitHandler('onAuctionCancelled', payload);
    });

    if (isDashboard) {
      bind(SOCKET_EVENTS.BID_REJECTED, (payload) => {
        emitHandler('onBidRejected', payload);
      });

      bind(SOCKET_EVENTS.CONNECTOR_STATUS, (payload) => {
        if (!payload || typeof payload !== 'object' || typeof payload.platform !== 'string') {
          return;
        }
        setConnectors((previous) => ({
          ...previous,
          [payload.platform]: {
            ...(previous[payload.platform] ?? {}),
            ...payload,
          },
        }));
        emitHandler('onConnectorStatus', payload);
      });

      bind(SOCKET_EVENTS.BLACKLIST_UPDATE, (payload) => {
        const next = Array.isArray(payload?.blacklist) ? payload.blacklist : [];
        setBlacklist(next);
        emitHandler('onBlacklistUpdate', next);
      });
    }

    if (socket.connected) setConnected(true);

    return () => {
      for (const [event, handler] of bound) {
        socket.off(event, handler);
      }
      if (socketRef.current === socket) {
        socketRef.current = null;
      }
      rejectPending({
        code: 'SOCKET_DISCONNECTED',
        message: 'Koneksi ke server terputus',
      });
      try {
        socket.disconnect();
      } catch {
        // Abaikan error saat pembersihan koneksi.
      }
    };
  }, [normalizedRole, isDashboard, trimmedHostKey, socketFactory, url, rejectPending]);

  /**
   * Mengirim event Client → Server dan menunggu ack.
   * Selalu resolve ke `{ ok: true, ... }` / `{ ok: false, error: { code, message } }`.
   */
  const emitAction = useCallback(
    (event, payload) =>
      new Promise((resolve) => {
        const socket = socketRef.current;
        if (!socket || !socket.connected) {
          resolve({
            ok: false,
            error: { code: 'SOCKET_DISCONNECTED', message: 'Tidak terhubung ke server' },
          });
          return;
        }
        if (typeof event !== 'string' || event === '') {
          resolve({
            ok: false,
            error: { code: 'INVALID_PAYLOAD', message: 'Event socket tidak valid' },
          });
          return;
        }

        const id = ++requestSeqRef.current;
        let settled = false;

        const finish = (response) => {
          if (settled) return;
          settled = true;
          const pending = pendingRef.current.get(id);
          if (pending) {
            clearTimeout(pending.timeoutId);
            pendingRef.current.delete(id);
          }
          resolve(normalizeAck(response));
        };

        const timeoutId = setTimeout(() => {
          finish({
            ok: false,
            error: { code: 'ACK_TIMEOUT', message: 'Server tidak merespons permintaan' },
          });
        }, ackTimeoutMs);

        pendingRef.current.set(id, { finish, timeoutId });

        try {
          if (payload === undefined) {
            socket.emit(event, (response) => finish(response));
          } else {
            socket.emit(event, payload, (response) => finish(response));
          }
        } catch (error) {
          finish({
            ok: false,
            error: {
              code: 'SOCKET_ERROR',
              message:
                error && typeof error.message === 'string' && error.message !== ''
                  ? error.message
                  : 'Gagal mengirim permintaan ke server',
            },
          });
        }
      }),
    [ackTimeoutMs],
  );

  const clearConnectionError = useCallback(() => setConnectionError(null), []);

  return {
    connected,
    connectionError,
    authError,
    state,
    settings,
    remainingSeconds,
    connectors,
    blacklist,
    emitAction,
    clearConnectionError,
  };
}

export default useSocket;
