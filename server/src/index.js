import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { fileURLToPath } from 'node:url';
import express from 'express';
import cors from 'cors';
import { Server as SocketIOServer } from 'socket.io';
import { createDatabaseRepository } from './db/factory.js';
import { RepositoryError, validateSettingsPatch } from './db/validators.js';
import { createStateManager, StateError } from './engine/stateManager.js';
import { AggregatorError } from './aggregators/base.js';
import { Simulator } from './aggregators/simulator.js';
import { createDefaultConnectors } from './aggregators/index.js';
import { verifyHostKey } from './middleware/hostAuth.js';
import { createMediaStorage } from './services/mediaStorage.js';
import { createApiRouter, createApiErrorHandler, API_ERROR_CODES } from './routes/api.js';

/**
 * Entry point MultiBid Live: Express + HTTP server + Socket.io + wiring
 * (ARCHITECTURE §4, §6, §7). Fungsi factory diekspor agar dapat diuji tanpa
 * membuka port default; blok `main()` hanya berjalan saat file ini dieksekusi langsung.
 */

export const DEFAULT_HOST = '127.0.0.1';
export const DEFAULT_PORT = 3000;
/** Folder build frontend (Vite) yang disajikan backend pada mode production. */
export const DEFAULT_STATIC_DIR = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../client/dist',
);
export const DEFAULT_LOCAL_UPLOAD_DIR = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../data/uploads',
);
export const CONNECTOR_PLATFORMS = Object.freeze(['youtube', 'tiktok', 'twitch']);
export const SOCKET_ROOMS = Object.freeze({ DASHBOARD: 'dashboard', OVERLAY: 'overlay' });

export const ACK_ERROR_CODES = Object.freeze({
  INVALID_PAYLOAD: 'INVALID_PAYLOAD',
  INVALID_STATE: 'INVALID_STATE',
  NO_BID_TO_UNDO: 'NO_BID_TO_UNDO',
  UNAUTHORIZED: 'UNAUTHORIZED',
  CONNECTOR_ERROR: 'CONNECTOR_ERROR',
  INTERNAL_ERROR: 'INTERNAL_ERROR',
});

const ACK_ERROR_CODE_SET = new Set(Object.values(ACK_ERROR_CODES));
const CONNECTOR_PLATFORM_SET = new Set(CONNECTOR_PLATFORMS);
const CONNECTOR_STATUS_SET = new Set(['CONNECTED', 'CONNECTING', 'DISCONNECTED', 'ERROR']);

/** State manager → Socket.io room. "semua" = broadcast ke seluruh socket terhubung. */
const ALL_ROOM_EVENTS = Object.freeze([
  'state:update',
  'bid:accepted',
  'timer:tick',
  'timer:extended',
  'auction:sold',
  'auction:cancelled',
]);
const DASHBOARD_ROOM_EVENTS = Object.freeze(['bid:rejected', 'blacklist:update']);

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function currencyEquals(a, b) {
  if (!a || !b) return false;
  return (
    a.type === b.type &&
    a.value === b.value &&
    a.position === b.position &&
    a.thousandSeparator === b.thousandSeparator
  );
}

/**
 * Mengurai `CORS_ORIGIN`: mengembalikan `'*'` bila kosong/unset/`'*'`,
 * atau array origin hasil trim non-kosong bila comma-separated.
 */
export function resolveCorsOrigin(raw) {
  if (typeof raw !== 'string') return '*';
  const trimmed = raw.trim();
  if (!trimmed || trimmed === '*') return '*';

  const origins = trimmed
    .split(',')
    .map((entry) => entry.trim())
    .filter((entry) => entry !== '');

  return origins.length === 0 ? '*' : origins;
}

function createCorsOriginOption(resolvedCorsOrigin) {
  if (resolvedCorsOrigin === '*') return '*';
  const allowedOrigins = new Set(resolvedCorsOrigin);
  return (origin, callback) => {
    if (!origin || allowedOrigins.has(origin)) {
      callback(null, true);
      return;
    }
    callback(null, false);
  };
}

function mapSettingsValidationError(error) {
  if (error instanceof RepositoryError && error.code === 'INVALID_INPUT') {
    return new StateError('INVALID_PAYLOAD', error.message);
  }
  return error;
}

/** Error domain konektor; `code` dipetakan ke ack Socket.io. */
export class ConnectorError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'ConnectorError';
    this.code = code;
  }
}

function defaultConnectorStatus(platform) {
  return { platform, enabled: false, status: 'DISCONNECTED', targetId: null, error: null };
}

function normalizeConnectorStatus(platform, raw) {
  const base = defaultConnectorStatus(platform);
  if (!isPlainObject(raw)) return base;
  return {
    platform,
    enabled: typeof raw.enabled === 'boolean' ? raw.enabled : base.enabled,
    status: CONNECTOR_STATUS_SET.has(raw.status) ? raw.status : base.status,
    targetId: typeof raw.targetId === 'string' && raw.targetId !== '' ? raw.targetId : null,
    error: raw.error === null || raw.error === undefined ? null : String(raw.error),
  };
}

function connectorStatusEquals(a, b) {
  return (
    a.enabled === b.enabled &&
    a.status === b.status &&
    a.targetId === b.targetId &&
    a.error === b.error
  );
}

/**
 * Registry konektor platform (youtube/tiktok/twitch). Menyimpan snapshot status
 * untuk health & connect, meneruskan event `status` aggregator, serta menjalankan
 * `connector:toggle` secara asinkron tanpa memblokir ack.
 */
export class ConnectorRegistry extends EventEmitter {
  constructor({ connectors = {}, now = Date.now } = {}) {
    super();
    this.now = now;
    this.connectors = new Map();
    this.statuses = new Map();
    this.statusListeners = new Map();

    for (const platform of CONNECTOR_PLATFORMS) {
      this.statuses.set(platform, defaultConnectorStatus(platform));
    }

    const entries =
      connectors instanceof Map
        ? [...connectors.entries()]
        : isPlainObject(connectors)
          ? Object.entries(connectors)
          : [];
    for (const [rawPlatform, aggregator] of entries) {
      if (!aggregator) continue;
      const platform = String(rawPlatform).trim().toLowerCase();
      if (!CONNECTOR_PLATFORM_SET.has(platform)) continue;
      this.register(platform, aggregator);
    }
  }

  register(platform, aggregator) {
    // Bila platform yang sama didaftarkan ulang, lepas listener aggregator lama.
    const previousAggregator = this.connectors.get(platform);
    const previousListener = this.statusListeners.get(platform);
    if (previousAggregator && previousListener && typeof previousAggregator.off === 'function') {
      previousAggregator.off('status', previousListener);
    }

    this.connectors.set(platform, aggregator);

    let initial = null;
    try {
      if (typeof aggregator.getStatus === 'function') initial = aggregator.getStatus();
    } catch {
      initial = null;
    }
    this.statuses.set(platform, normalizeConnectorStatus(platform, initial));

    const listener = (nextStatus) => {
      this._publishStatus(platform, normalizeConnectorStatus(platform, nextStatus));
    };
    if (typeof aggregator.on === 'function') {
      aggregator.on('status', listener);
    }
    this.statusListeners.set(platform, listener);
  }

  has(platform) {
    return this.connectors.has(platform);
  }

  getAggregator(platform) {
    return this.connectors.get(platform) ?? null;
  }

  /** Status lengkap dengan field `platform` (payload `connector:status`). */
  getStatus(platform) {
    const status = this.statuses.get(platform) ?? defaultConnectorStatus(platform);
    return { ...status };
  }

  /** Snapshot untuk `/api/health`: `{ youtube, tiktok, twitch }` tanpa field `platform`. */
  getSnapshot() {
    const snapshot = {};
    for (const platform of CONNECTOR_PLATFORMS) {
      const { enabled, status, targetId, error } = this.getStatus(platform);
      snapshot[platform] = { enabled, status, targetId, error };
    }
    return snapshot;
  }

  _publishStatus(platform, nextStatus) {
    const previous = this.statuses.get(platform) ?? defaultConnectorStatus(platform);
    this.statuses.set(platform, nextStatus);
    if (!connectorStatusEquals(previous, nextStatus)) {
      this.emit('status', { ...nextStatus });
    }
  }

  /**
   * Validasi payload `connector:toggle` lalu mulai connect/disconnect tanpa menunggu selesai.
   * Melempar ConnectorError untuk payload invalid atau konektor yang belum tersedia.
   */
  toggle(payload) {
    if (!isPlainObject(payload)) {
      throw new ConnectorError('INVALID_PAYLOAD', 'Payload connector:toggle harus berupa objek');
    }

    const platform = typeof payload.platform === 'string'
      ? payload.platform.trim().toLowerCase()
      : '';
    if (!CONNECTOR_PLATFORM_SET.has(platform)) {
      throw new ConnectorError(
        'INVALID_PAYLOAD',
        `platform harus salah satu dari: ${CONNECTOR_PLATFORMS.join(', ')}`,
      );
    }
    if (typeof payload.enabled !== 'boolean') {
      throw new ConnectorError('INVALID_PAYLOAD', 'enabled harus boolean');
    }

    let targetId = null;
    if (payload.enabled) {
      if (typeof payload.targetId !== 'string' || payload.targetId.trim() === '') {
        throw new ConnectorError('INVALID_PAYLOAD', 'targetId wajib diisi saat enabled: true');
      }
      targetId = payload.targetId.trim();
    }

    const aggregator = this.connectors.get(platform);
    if (!aggregator) {
      throw new ConnectorError('CONNECTOR_ERROR', `Konektor ${platform} belum tersedia`);
    }

    if (payload.enabled) this._startConnect(platform, aggregator, targetId);
    else this._startDisconnect(platform, aggregator);

    return { ok: true };
  }

  _startConnect(platform, aggregator, targetId) {
    const fail = (error) => {
      const message =
        error instanceof Error && error.message
          ? error.message
          : typeof error === 'string' && error.trim() !== ''
            ? error.trim()
            : 'Gagal menghubungkan konektor';
      this._publishStatus(platform, {
        platform,
        enabled: true,
        status: 'ERROR',
        targetId,
        error: message,
      });
    };

    try {
      const result = aggregator.connect(targetId);
      if (result && typeof result.then === 'function') result.catch(fail);
    } catch (error) {
      fail(error);
    }
  }

  _startDisconnect(platform, aggregator) {
    const ensureDisconnected = () => {
      const current = this.statuses.get(platform);
      const target = defaultConnectorStatus(platform);
      if (!current || !connectorStatusEquals(current, target)) {
        this._publishStatus(platform, target);
      }
    };

    try {
      const result = aggregator.disconnect();
      if (result && typeof result.then === 'function') {
        result.then(ensureDisconnected, ensureDisconnected);
      } else {
        ensureDisconnected();
      }
    } catch {
      ensureDisconnected();
    }
  }

  /** Lepas listener & putuskan semua konektor; aman dipanggil berulang. */
  async shutdown() {
    const pending = [];
    for (const [platform, aggregator] of this.connectors) {
      const listener = this.statusListeners.get(platform);
      if (listener && typeof aggregator.off === 'function') {
        aggregator.off('status', listener);
      }
      try {
        if (typeof aggregator.disconnect === 'function') {
          pending.push(Promise.resolve(aggregator.disconnect()).catch(() => {}));
        }
      } catch {
        // Konektor tidak boleh menggagalkan shutdown server.
      }
    }
    await Promise.allSettled(pending);
    this.statusListeners.clear();
    this.connectors.clear();
    this.removeAllListeners();
    for (const platform of CONNECTOR_PLATFORMS) {
      this.statuses.set(platform, defaultConnectorStatus(platform));
    }
  }
}

/** Memetakan error domain ke ack `{ ok: false, error: { code, message } }`. */
export function toAckError(error, logger = console) {
  const code = error && typeof error.code === 'string' && ACK_ERROR_CODE_SET.has(error.code)
    ? error.code
    : null;

  if (code) {
    if (code === 'INTERNAL_ERROR') logger?.error?.('[socket] kesalahan internal:', error);
    const message =
      typeof error.message === 'string' && error.message.trim() !== ''
        ? error.message
        : 'Permintaan tidak dapat diproses';
    return { ok: false, error: { code, message } };
  }

  logger?.error?.('[socket] kesalahan internal:', error);
  return {
    ok: false,
    error: { code: 'INTERNAL_ERROR', message: 'Terjadi kesalahan internal pada server' },
  };
}

function resolveSocketRole(socket) {
  const rawRole = socket.handshake?.auth?.role;
  if (typeof rawRole === 'string' && rawRole.trim().toLowerCase() === SOCKET_ROOMS.OVERLAY) {
    return SOCKET_ROOMS.OVERLAY;
  }
  return SOCKET_ROOMS.DASHBOARD;
}

/**
 * Membangun Express app + HTTP server + Socket.io server tanpa langsung listen.
 * Dapat menerima repository/stateManager/konektor yang diinjeksi untuk test.
 */
export function createMultiBidServer({
  repository,
  stateManager,
  connectors = {},
  env = process.env,
  hostKey,
  corsOrigin,
  mediaStorage,
  localUploadDir,
  now = Date.now,
  startedAt = now(),
  logger = console,
  onClose = null,
  staticDir = null,
} = {}) {
  if (!repository) throw new Error('createMultiBidServer membutuhkan repository');
  if (!stateManager) throw new Error('createMultiBidServer membutuhkan stateManager');

  const resolvedHostKey =
    hostKey !== undefined
      ? typeof hostKey === 'string'
        ? hostKey.trim()
        : ''
      : typeof env?.HOST_KEY === 'string'
        ? env.HOST_KEY.trim()
        : '';
  const resolvedCorsOrigin = resolveCorsOrigin(
    corsOrigin !== undefined ? corsOrigin : env?.CORS_ORIGIN,
  );
  const corsOriginOption = createCorsOriginOption(resolvedCorsOrigin);
  const resolvedUploadDir =
    typeof localUploadDir === 'string' && localUploadDir.trim() !== ''
      ? path.resolve(localUploadDir)
      : DEFAULT_LOCAL_UPLOAD_DIR;
  const resolvedMediaStorage =
    mediaStorage === undefined
      ? createMediaStorage({ env, localUploadDir: resolvedUploadDir })
      : mediaStorage;

  const app = express();
  app.disable('x-powered-by');
  app.use(cors({ origin: corsOriginOption }));
  app.use(express.json({ limit: '1mb' }));

  // Frontend build production (opsional): aktif hanya bila folder static berisi index.html.
  const resolvedStaticDir =
    typeof staticDir === 'string' && staticDir.trim() !== '' ? path.resolve(staticDir) : null;
  const staticIndexFile = resolvedStaticDir ? path.join(resolvedStaticDir, 'index.html') : null;
  const hasStaticFrontend = Boolean(staticIndexFile && fs.existsSync(staticIndexFile));

  const httpServer = http.createServer(app);
  const io = new SocketIOServer(httpServer, {
    cors: { origin: corsOriginOption, methods: ['GET', 'POST'] },
  });
  const registry = new ConnectorRegistry({ connectors, now });
  const simulator = new Simulator({ now });
  const broadcastToDashboard = (event, payload) =>
    io.to(SOCKET_ROOMS.DASHBOARD).emit(event, payload);
  const broadcastAll = (event, payload) => io.emit(event, payload);

  // -------------------------------------------------------------------------
  // REST API & local /uploads static
  // -------------------------------------------------------------------------
  app.use(
    '/api',
    createApiRouter({
      repository,
      now,
      startedAt,
      getConnectorsSnapshot: () => registry.getSnapshot(),
      broadcast: broadcastToDashboard,
      broadcastAll,
      onCurrencyChanged: (currency) => stateManager.syncActiveCurrency(currency),
      hostKey: resolvedHostKey,
      mediaStorage: resolvedMediaStorage,
    }),
  );
  app.use('/api', (req, res) => {
    res.status(404).json({
      error: {
        code: API_ERROR_CODES.NOT_FOUND,
        message: `Endpoint tidak ditemukan: ${req.method} ${req.originalUrl}`,
      },
    });
  });

  app.use(
    '/uploads',
    express.static(resolvedUploadDir, {
      index: false,
      dotfiles: 'deny',
      fallthrough: true,
      setHeaders(res) {
        res.setHeader('X-Content-Type-Options', 'nosniff');
      },
    }),
  );
  app.use('/uploads', (req, res) => {
    res.status(404).json({
      error: {
        code: API_ERROR_CODES.NOT_FOUND,
        message: `File tidak ditemukan: ${req.method} ${req.originalUrl}`,
      },
    });
  });

  // Static frontend + SPA fallback (ARCHITECTURE §7). Route `/api/*` sudah ditangani di atas;
  // file aset yang hilang (punya ekstensi) tidak di-fallback agar tidak mengembalikan HTML.
  if (hasStaticFrontend) {
    app.get('/', (req, res) => {
      res.redirect(302, '/dashboard');
    });
    app.use(express.static(resolvedStaticDir, { index: false }));
    app.use((req, res, next) => {
      if (req.method !== 'GET' && req.method !== 'HEAD') return next();
      const lastSegment = req.path.split('/').pop() ?? '';
      if (lastSegment.includes('.')) return next();
      res.set('Cache-Control', 'no-cache');
      return res.sendFile(staticIndexFile, (error) => {
        if (error) next(error);
      });
    });
  } else {
    app.get('/', (req, res) => {
      res.status(200).json({
        service: 'multibid-live-server',
        status: 'ok',
        health: '/api/health',
      });
    });
  }

  app.use((req, res) => {
    res.status(404).json({
      error: {
        code: API_ERROR_CODES.NOT_FOUND,
        message: `Endpoint tidak ditemukan: ${req.method} ${req.originalUrl}`,
      },
    });
  });
  app.use(createApiErrorHandler({ logger }));

  // -------------------------------------------------------------------------
  // Teruskan event stateManager ke room yang tepat
  // -------------------------------------------------------------------------
  const stateListeners = [];
  for (const event of ALL_ROOM_EVENTS) {
    const handler = (payload) => io.emit(event, payload);
    stateManager.on(event, handler);
    stateListeners.push([event, handler]);
  }
  for (const event of DASHBOARD_ROOM_EVENTS) {
    const handler = (payload) => broadcastToDashboard(event, payload);
    stateManager.on(event, handler);
    stateListeners.push([event, handler]);
  }

  const onConnectorStatus = (status) => broadcastToDashboard('connector:status', status);
  registry.on('status', onConnectorStatus);

  // -------------------------------------------------------------------------
  // Pipeline chat: konektor platform + simulator → stateManager
  // -------------------------------------------------------------------------
  const aggregatorMessageListeners = [];
  for (const platform of CONNECTOR_PLATFORMS) {
    const aggregator = registry.getAggregator(platform);
    if (!aggregator || typeof aggregator.on !== 'function') continue;
    const onMessage = (chatMessage) => {
      Promise.resolve()
        .then(() => stateManager.processChatMessage(chatMessage))
        .catch((error) => {
          // Error konektor/pesan tidak boleh menjatuhkan server atau konektor lain.
          logger?.error?.(`[aggregator:${platform}] gagal memproses pesan chat:`, error);
        });
    };
    aggregator.on('message', onMessage);
    aggregatorMessageListeners.push([aggregator, onMessage]);
  }

  // Pesan simulator dari socket meneruskan error pipeline ke ack;
  // pemanggilan simulator.send() langsung tetap mencatat error tanpa unhandled rejection.
  let capturingSimulator = false;
  let activeSimulatorResult;
  const onSimulatorMessage = (chatMessage) => {
    if (capturingSimulator) {
      activeSimulatorResult = stateManager.processChatMessage(chatMessage);
      return;
    }
    Promise.resolve()
      .then(() => stateManager.processChatMessage(chatMessage))
      .catch((error) => {
        logger?.error?.('[simulator] gagal memproses pesan chat:', error);
      });
  };
  simulator.on('message', onSimulatorMessage);

  // -------------------------------------------------------------------------
  // Socket.io auth & handlers
  // -------------------------------------------------------------------------
  io.use((socket, next) => {
    const role = resolveSocketRole(socket);
    socket.data.role = role;
    if (role === SOCKET_ROOMS.OVERLAY) {
      next();
      return;
    }
    if (resolvedHostKey) {
      const providedKey = socket.handshake?.auth?.hostKey;
      if (!verifyHostKey(providedKey, resolvedHostKey)) {
        next(new Error(ACK_ERROR_CODES.UNAUTHORIZED));
        return;
      }
    }
    next();
  });

  function registerSocketActions(socket) {
    const onAction = (event, handler, mapResult = () => ({ ok: true })) => {
      socket.on(event, (payload, ack) => {
        if (typeof payload === 'function') {
          ack = payload;
          payload = undefined;
        }
        const respond = typeof ack === 'function' ? ack : () => {};
        let replied = false;
        const reply = (response) => {
          if (replied) return;
          replied = true;
          respond(response);
        };

        if (socket.data.role === SOCKET_ROOMS.OVERLAY) {
          reply({
            ok: false,
            error: {
              code: ACK_ERROR_CODES.UNAUTHORIZED,
              message: 'Socket overlay hanya memiliki akses baca',
            },
          });
          return;
        }

        try {
          const result = handler(payload);
          if (result && typeof result.then === 'function') {
            result.then(
              (value) => reply(mapResult(value)),
              (error) => reply(toAckError(error, logger)),
            );
          } else {
            reply(mapResult(result));
          }
        } catch (error) {
          reply(toAckError(error, logger));
        }
      });
    };

    onAction('auction:start', (payload) => stateManager.startAuction(payload));
    onAction('auction:pause', () => stateManager.pause());
    onAction('auction:resume', () => stateManager.resume());
    onAction('auction:stop', () => stateManager.stop());
    onAction('auction:reset_timer', (payload) => stateManager.resetTimer(payload));
    onAction('auction:undo_bid', () => stateManager.undoHighestBid());
    onAction('auction:kick_bidder', (payload) => stateManager.kickBidder(payload));
    onAction('auction:manual_bid', (payload) => stateManager.manualBid(payload));
    onAction('connector:toggle', (payload) => {
      registry.toggle(payload);
    });
    onAction('simulator:send', (payload) => {
      activeSimulatorResult = undefined;
      capturingSimulator = true;
      try {
        simulator.send(payload);
      } catch (error) {
        activeSimulatorResult = undefined;
        throw error;
      } finally {
        capturingSimulator = false;
      }
      const pending = activeSimulatorResult;
      activeSimulatorResult = undefined;
      return pending;
    });
    onAction(
      'settings:update',
      async (payload) => {
        let patch;
        try {
          patch = validateSettingsPatch(payload);
        } catch (error) {
          throw mapSettingsValidationError(error);
        }

        const current = await repository.getSettings();
        let updated;
        try {
          updated = await repository.updateSettings(patch, now());
        } catch (error) {
          throw mapSettingsValidationError(error);
        }

        if (!currencyEquals(current.currency, updated.currency)) {
          await stateManager.syncActiveCurrency(updated.currency);
        }
        broadcastAll('settings:update', updated);
        return updated;
      },
      (settings) => ({ ok: true, settings }),
    );
  }

  io.on('connection', (socket) => {
    const role = socket.data.role ?? resolveSocketRole(socket);
    socket.data.role = role;
    socket.join(role);

    let disconnected = false;
    socket.on('disconnect', () => {
      disconnected = true;
    });

    // Daftarkan handler aksi SEBELUM operasi async agar emit langsung setelah connect tidak hilang.
    registerSocketActions(socket);

    // Snapshot awal: semua client menerima state + settings; dashboard juga menerima connector & blacklist.
    socket.emit('state:update', stateManager.getState());

    void (async () => {
      try {
        const settings = await repository.getSettings();
        if (!disconnected && !socket.disconnected) {
          socket.emit('settings:update', settings);
        }
      } catch (error) {
        logger?.error?.('[socket] gagal mengirim settings awal:', error);
      }

      if (role === SOCKET_ROOMS.DASHBOARD && !disconnected && !socket.disconnected) {
        for (const platform of CONNECTOR_PLATFORMS) {
          socket.emit('connector:status', registry.getStatus(platform));
        }
        try {
          const blacklist = await repository.listBlacklist();
          if (!disconnected && !socket.disconnected) {
            socket.emit('blacklist:update', { blacklist });
          }
        } catch (error) {
          logger?.error?.('[socket] gagal mengirim blacklist awal:', error);
        }
      }
    })();
  });

  // -------------------------------------------------------------------------
  // Lifecycle
  // -------------------------------------------------------------------------
  function listen(port = DEFAULT_PORT, host = DEFAULT_HOST) {
    return new Promise((resolve, reject) => {
      const onError = (error) => {
        httpServer.off('listening', onListening);
        reject(error);
      };
      const onListening = () => {
        httpServer.off('error', onError);
        resolve(httpServer.address());
      };
      httpServer.once('error', onError);
      httpServer.once('listening', onListening);
      httpServer.listen(port, host);
    });
  }

  let closingPromise = null;

  /** Membersihkan timer, listener, konektor, socket, dan resource lain; idempoten. */
  function close() {
    if (closingPromise) return closingPromise;
    closingPromise = (async () => {
      for (const [event, handler] of stateListeners) {
        stateManager.off(event, handler);
      }
      registry.off('status', onConnectorStatus);
      for (const [aggregator, handler] of aggregatorMessageListeners) {
        if (typeof aggregator.off === 'function') aggregator.off('message', handler);
      }
      simulator.off('message', onSimulatorMessage);

      try {
        stateManager.shutdown();
      } catch (error) {
        logger?.error?.('[shutdown] gagal membersihkan state manager:', error);
      }

      await registry.shutdown();

      try {
        await io.close();
      } catch (error) {
        logger?.error?.('[shutdown] gagal menutup Socket.io:', error);
      }

      if (typeof onClose === 'function') {
        try {
          await onClose();
        } catch (error) {
          logger?.error?.('[shutdown] gagal menutup resource:', error);
        }
      }
    })();
    return closingPromise;
  }

  return {
    app,
    httpServer,
    io,
    registry,
    connectors: registry,
    simulator,
    repository,
    stateManager,
    listen,
    close,
  };
}

/**
 * Runtime lengkap: buka DB (SQLite lokal atau PostgreSQL via DATABASE_URL/pool),
 * pulihkan lelang stale (`LIVE`/`PAUSED` → `CANCELLED` + `SERVER_RESTART`),
 * buat state manager, mediaStorage, & server. `close()` ikut menutup koneksi DB.
 */
export async function createRuntime({
  dbPath,
  database,
  pool,
  connectors,
  env = process.env,
  now = Date.now,
  timers,
  logger = console,
  staticDir = DEFAULT_STATIC_DIR,
  localUploadDir,
} = {}) {
  const dbHandle = await createDatabaseRepository({ env, dbPath, database, pool });
  try {
    const { repository } = dbHandle;
    const recovered = await repository.recoverStaleAuctions(now());
    const stateManager = createStateManager({ repository, now, timers });
    // Tanpa injeksi eksplisit, daftarkan tiga konektor platform asli (Fase 5).
    // Objek `{}` yang dikirim pemanggil tetap dihormati sebagai "tanpa konektor".
    const resolvedConnectors =
      connectors ?? createDefaultConnectors({ env, now, timers, logger });
    const hostKey = typeof env?.HOST_KEY === 'string' ? env.HOST_KEY.trim() : '';
    const corsOrigin = env?.CORS_ORIGIN;
    const resolvedUploadDir =
      typeof localUploadDir === 'string' && localUploadDir.trim() !== ''
        ? path.resolve(localUploadDir)
        : DEFAULT_LOCAL_UPLOAD_DIR;
    const mediaStorage = createMediaStorage({ env, localUploadDir: resolvedUploadDir });

    const server = createMultiBidServer({
      repository,
      stateManager,
      connectors: resolvedConnectors,
      env,
      hostKey,
      corsOrigin,
      mediaStorage,
      localUploadDir: resolvedUploadDir,
      now,
      logger,
      staticDir,
      onClose: async () => {
        try {
          await dbHandle.close();
        } catch {
          // DB mungkin sudah ditutup pemanggil.
        }
      },
    });

    return {
      ...server,
      db: dbHandle.db ?? null,
      dbKind: dbHandle.kind,
      repository,
      stateManager,
      recovered,
    };
  } catch (error) {
    try {
      await dbHandle.close();
    } catch {
      // Abaikan bila DB belum/tidak dapat ditutup.
    }
    throw error;
  }
}

export function resolveServerConfig(env = process.env) {
  const host =
    typeof env.HOST === 'string' && env.HOST.trim() !== '' ? env.HOST.trim() : DEFAULT_HOST;

  let port = DEFAULT_PORT;
  if (env.PORT !== undefined && env.PORT !== null && String(env.PORT).trim() !== '') {
    const raw = String(env.PORT).trim();
    if (!/^\d+$/.test(raw)) {
      throw new Error(`PORT tidak valid: "${env.PORT}" (harus integer 0..65535)`);
    }
    port = Number(raw);
    if (!Number.isSafeInteger(port) || port < 0 || port > 65535) {
      throw new Error(`PORT tidak valid: "${env.PORT}" (harus integer 0..65535)`);
    }
  }

  return { host, port };
}

/** Membuat runtime dari environment lalu mulai listen. */
export async function startServer({ env = process.env, ...runtimeOptions } = {}) {
  const { host, port } = resolveServerConfig(env);
  const runtime = await createRuntime({ ...runtimeOptions, env });
  try {
    const address = await runtime.listen(port, host);
    const boundPort =
      address && typeof address === 'object' && typeof address.port === 'number'
        ? address.port
        : port;
    return { runtime, host, port: boundPort, address };
  } catch (error) {
    await runtime.close().catch(() => {});
    throw error;
  }
}

async function main() {
  const { runtime, host, port } = await startServer({ env: process.env });
  console.log(`MultiBid Live server berjalan di http://${host}:${port}`);

  let shuttingDown = false;
  const shutdown = async (signal) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`\nMenerima ${signal}, mematikan server...`);
    try {
      await runtime.close();
    } catch (error) {
      console.error('Gagal mematikan server dengan bersih:', error);
    }
    process.exit(0);
  };

  process.once('SIGINT', () => {
    void shutdown('SIGINT');
  });
  process.once('SIGTERM', () => {
    void shutdown('SIGTERM');
  });

  return runtime;
}

function isDirectRun() {
  try {
    if (!process.argv[1]) return false;
    return (
      path.resolve(process.argv[1]).toLowerCase() ===
      fileURLToPath(import.meta.url).toLowerCase()
    );
  } catch {
    return false;
  }
}

if (isDirectRun()) {
  main().catch((error) => {
    console.error('Gagal menjalankan server:', error);
    process.exit(1);
  });
}

export { StateError, AggregatorError };
export default createMultiBidServer;
