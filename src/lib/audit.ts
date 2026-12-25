import { PoolClient } from "pg";

export interface AuditEventInput {
  tenantId: string | null;
  actorUserId?: string | null;
  action: string;
  entityType: string;
  entityId?: string | null;
  details?: Record<string, unknown>;
}

/**
 * Appends an immutable event to `audit_log`.
 * Database trigger prevents any UPDATE or DELETE on `audit_log`.
 */
export async function recordAuditEvent(
  client: PoolClient,
  event: AuditEventInput
): Promise<void> {
  await client.query(
    `INSERT INTO audit_log (tenant_id, actor_user_id, action, entity_type, entity_id, details)
     VALUES ($1, $2, $3, $4, $5, $6::jsonb)`,
    [
      event.tenantId,
      event.actorUserId ?? null,
      event.action,
      event.entityType,
      event.entityId ?? null,
      JSON.stringify(event.details ?? {}),
    ]
  );
}
