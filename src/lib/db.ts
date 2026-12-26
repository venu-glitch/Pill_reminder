import { Pool, PoolClient } from "pg";

declare global {
  // eslint-disable-next-line no-var
  var __pillloopAppPool: Pool | undefined;
}

const APP_DB_URL =
  process.env.DATABASE_URL ||
  "postgresql://pillloop_app:pillloop_app_password@127.0.0.1:5433/pillloop";

export function getAppPool(): Pool {
  if (!global.__pillloopAppPool) {
    global.__pillloopAppPool = new Pool({
      connectionString: APP_DB_URL,
      max: 25,
      idleTimeoutMillis: 30000,
    });
  }
  return global.__pillloopAppPool;
}

/**
 * Executes a callback inside a PostgreSQL transaction with RLS strictly scoped
 * to a single tenant_id via `SET LOCAL app.current_tenant_id`.
 */
export async function withTenant<T>(
  tenantId: string,
  fn: (client: PoolClient) => Promise<T>
): Promise<T> {
  if (!tenantId || !/^[0-9a-f-]{36}$/i.test(tenantId)) {
    throw new Error("Invalid tenantId for RLS context");
  }
  const client = await getAppPool().connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT set_config('app.is_platform_admin', 'false', true)");
    await client.query("SELECT set_config('app.auth_lookup', 'false', true)");
    await client.query("SELECT set_config('app.current_tenant_id', $1, true)", [
      tenantId,
    ]);
    const result = await fn(client);
    await client.query("COMMIT");
    return result;
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}

/**
 * Executes a callback with platform_admin RLS visibility.
 * Only call after verifying role === 'platform_admin' or in trusted background workers.
 */
export async function withPlatformAdmin<T>(
  fn: (client: PoolClient) => Promise<T>
): Promise<T> {
  const client = await getAppPool().connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT set_config('app.is_platform_admin', 'true', true)");
    await client.query("SELECT set_config('app.current_tenant_id', '', true)");
    const result = await fn(client);
    await client.query("COMMIT");
    return result;
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}

/**
 * Scoped helper for OTP login lookup on `users` table before tenant is known.
 */
export async function withAuthLookup<T>(
  fn: (client: PoolClient) => Promise<T>
): Promise<T> {
  const client = await getAppPool().connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT set_config('app.is_platform_admin', 'false', true)");
    await client.query("SELECT set_config('app.auth_lookup', 'true', true)");
    const result = await fn(client);
    await client.query("COMMIT");
    return result;
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}

export async function withActivationToken<T>(
  token: string,
  fn: (client: PoolClient) => Promise<T>
): Promise<T> {
  if (!token || token.length < 16) {
    throw new Error("Invalid activation token");
  }
  const client = await getAppPool().connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT set_config('app.is_platform_admin', 'false', true)");
    await client.query("SELECT set_config('app.auth_lookup', 'false', true)");
    await client.query("SELECT set_config('app.current_tenant_id', '', true)");
    await client.query("SELECT set_config('app.activation_token', $1, true)", [token]);
    const result = await fn(client);
    await client.query("COMMIT");
    return result;
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}

export async function closeAppPool(): Promise<void> {
  if (global.__pillloopAppPool) {
    await global.__pillloopAppPool.end();
    global.__pillloopAppPool = undefined;
  }
}
