-- PillLoop Row-Level Security (RLS) Policies
-- Guarantees strict multi-tenant isolation at the PostgreSQL engine layer.
-- Tenant A can NEVER read, update, or delete Tenant B rows even if application code omits a WHERE clause.

DO $$
DECLARE
  tbl TEXT;
  tenant_tables TEXT[] := ARRAY[
    'patients',
    'caregivers',
    'consents',
    'medicines',
    'schedules',
    'schedule_changes',
    'templates',
    'reminders',
    'replies',
    'tasks',
    'audit_log',
    'message_costs',
    'invoices',
    'marketing_campaigns'
  ];
BEGIN
  FOREACH tbl IN ARRAY tenant_tables LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY;', tbl);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY;', tbl);
    EXECUTE format('DROP POLICY IF EXISTS tenant_isolation_policy ON %I;', tbl);
    EXECUTE format(
      'CREATE POLICY tenant_isolation_policy ON %I
        USING (
          current_setting(''app.is_platform_admin'', true) = ''true''
          OR tenant_id = NULLIF(current_setting(''app.current_tenant_id'', true), '''')::uuid
        )
        WITH CHECK (
          current_setting(''app.is_platform_admin'', true) = ''true''
          OR tenant_id = NULLIF(current_setting(''app.current_tenant_id'', true), '''')::uuid
        );',
      tbl
    );
  END LOOP;
END
$$;

-- Tenants table RLS: tenants see only themselves; platform_admin sees all
ALTER TABLE tenants ENABLE ROW LEVEL SECURITY;
ALTER TABLE tenants FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenants_isolation_policy ON tenants;
CREATE POLICY tenants_isolation_policy ON tenants
  USING (
    current_setting('app.is_platform_admin', true) = 'true'
    OR id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid
  )
  WITH CHECK (
    current_setting('app.is_platform_admin', true) = 'true'
    OR id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid
  );

-- Users table RLS: scoped to tenant, plus auth lookup bypass for login only
ALTER TABLE users ENABLE ROW LEVEL SECURITY;
ALTER TABLE users FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS users_isolation_policy ON users;
CREATE POLICY users_isolation_policy ON users
  USING (
    current_setting('app.is_platform_admin', true) = 'true'
    OR current_setting('app.auth_lookup', true) = 'true'
    OR tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid
  )
  WITH CHECK (
    current_setting('app.is_platform_admin', true) = 'true'
    OR tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid
  );
