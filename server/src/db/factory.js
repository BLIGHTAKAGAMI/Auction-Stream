import { createDatabase } from './index.js';
import { createPgPool, createPgRepository } from './pgRepository.js';
import { createRepository } from './repository.js';

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '[::1]']);

function isLocalDatabaseUrl(databaseUrl) {
  try {
    const parsed = new URL(databaseUrl);
    return LOCAL_HOSTS.has(parsed.hostname.toLowerCase());
  } catch {
    return false;
  }
}

/**
 * Memilih adapter database otomatis: PostgreSQL (Supabase) jika DATABASE_URL atau
 * pool diberikan, fallback ke SQLite lokal jika tidak.
 */
export function createDatabaseRepository({ env = process.env, dbPath, database, pool } = {}) {
  const databaseUrl = typeof env.DATABASE_URL === 'string' ? env.DATABASE_URL.trim() : '';

  if (pool || databaseUrl) {
    const ssl =
      env.PG_SSL === 'false'
        ? false
        : isLocalDatabaseUrl(databaseUrl)
          ? false
          : { rejectUnauthorized: false };
    const resolvedPool = pool ?? createPgPool({ databaseUrl, ssl });
    const repository = createPgRepository(resolvedPool);
    return {
      repository,
      close: () => repository.close(),
      kind: 'postgres',
    };
  }

  const db = database ?? createDatabase({ dbPath });
  const repository = createRepository(db);
  return {
    repository,
    close: async () => {
      db.close();
    },
    kind: 'sqlite',
    db,
  };
}

export default createDatabaseRepository;
