import { TwitchAggregator } from './twitch.js';
import { YouTubeAggregator } from './youtube.js';
import { TikTokAggregator } from './tiktok.js';

export { TwitchAggregator, createTwitchAggregator } from './twitch.js';
export { YouTubeAggregator, createYouTubeAggregator } from './youtube.js';
export { TikTokAggregator, createTikTokAggregator } from './tiktok.js';
export {
  DEFAULT_RECONNECT,
  DEFAULT_TIMERS,
  ReconnectBackoff,
  normalizeTikTokTarget,
  normalizeTwitchTarget,
  normalizeYouTubeTarget,
} from './connectorUtils.js';

/**
 * Membuat tiga konektor platform default (Twitch, YouTube, TikTok) untuk runtime.
 * Kredensial Twitch dibaca dari env `TWITCH_USERNAME` / `TWITCH_OAUTH` (opsional).
 */
export function createDefaultConnectors({
  env = process.env,
  now = Date.now,
  timers,
  logger = console,
  reconnect,
} = {}) {
  return {
    youtube: new YouTubeAggregator({ now, timers, logger, reconnect }),
    tiktok: new TikTokAggregator({ now, timers, logger, reconnect }),
    twitch: new TwitchAggregator({ now, timers, logger, reconnect, env }),
  };
}

export default createDefaultConnectors;
