import * as mysql from 'mysql2/promise';

// Maintain a separate pool for each database
const pools = new Map<string, mysql.Pool>();

export async function getDbConnection(dbName?: string) {
  const database = dbName?.trim();

  if (!database || !/^[a-zA-Z0-9_]+$/.test(database)) {
    throw new Error('A valid database name is required');
  }
  const allowedDatabases = (Bun.env.DB_DATABASES ?? '')
    .split(',')
    .map((name) => name.trim())
    .filter(Boolean);

  if (!allowedDatabases.includes(database)) {
    throw new Error('Database is not allowed');
  }

  const { DB_HOST, DB_USER, DB_PASSWORD, DB_PORT } = Bun.env;
  const port = Number(DB_PORT ?? '3306');

  if (!DB_HOST || !DB_USER || DB_PASSWORD === undefined) {
    throw new Error('Database connection settings are missing');
  }

  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error('DB_PORT is invalid');
  }

  let pool = pools.get(database);

  if (!pool) {
    pool = mysql.createPool({
      host: DB_HOST,
      port,
      user: DB_USER,
      password: DB_PASSWORD,
      database,

      // Connection pool settings
      waitForConnections: true,
      connectionLimit: 3,
      maxIdle: 1,
      idleTimeout: 30000,
      queueLimit: 0,

      // Connection settings
      connectTimeout: 10000,
      enableKeepAlive: true,
      keepAliveInitialDelay: 0,
    });

    pools.set(database, pool);
  }

  return pool;
}
