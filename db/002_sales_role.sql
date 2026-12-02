-- ============================================================
--  002_sales_role.sql
--
--  Adds the fifth role `sales`: shares storekeeper/operator
--  access plus the Sales Material module (PO/supplier/WO
--  traceability and peer transfers). No access to People/System.
--  Idempotent.
-- ============================================================

BEGIN;

ALTER TABLE public.users DROP CONSTRAINT IF EXISTS users_role_check;
ALTER TABLE public.users ADD CONSTRAINT users_role_check
    CHECK ((role)::text = ANY ((ARRAY['operator'::character varying, 'storekeeper'::character varying, 'sales'::character varying, 'admin'::character varying, 'technician'::character varying])::text[]));

COMMIT;
