-- ============================================================
--  003_sales_material.sql
--
--  Sales Material module (Sales and Admin):
--   - Tracks material arriving for sales by purchase order,
--     supplier, work order, and owner.
--   - Tracks idle time (`last_used_at`) to spot unused stock.
--   - Peer transfer requests between sales team members.
--  Idempotent.
-- ============================================================

BEGIN;

CREATE TABLE IF NOT EXISTS public.sales_materials (
    id                 integer       GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    description        text          NOT NULL CHECK (btrim(description) <> ''),
    product_id         integer       REFERENCES public.products(id),
    initial_quantity   numeric(12,3) NOT NULL CHECK (initial_quantity > 0),
    available_quantity numeric(12,3) NOT NULL CHECK (available_quantity >= 0),
    unit               text          NOT NULL DEFAULT 'piece' CHECK (btrim(unit) <> ''),
    purchase_order     text,
    supplier_id        integer       REFERENCES public.suppliers(id),
    supplier_text      text,
    work_order         text,
    location           text,
    owner_id           integer       NOT NULL REFERENCES public.users(id),
    arrival_date       date          NOT NULL DEFAULT CURRENT_DATE,
    last_used_at       timestamptz   NOT NULL DEFAULT now(),
    status             text          NOT NULL DEFAULT 'available'
                                     CHECK (status IN ('available', 'in_use', 'depleted', 'transferred')),
    shareable          boolean       NOT NULL DEFAULT false,
    notes              text,
    created_by         integer       NOT NULL REFERENCES public.users(id),
    created_at         timestamptz   NOT NULL DEFAULT now(),
    updated_at         timestamptz   NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS sales_materials_owner_idx ON public.sales_materials (owner_id, status);
CREATE INDEX IF NOT EXISTS sales_materials_wo_idx    ON public.sales_materials (work_order) WHERE work_order IS NOT NULL;
CREATE INDEX IF NOT EXISTS sales_materials_po_idx    ON public.sales_materials (purchase_order) WHERE purchase_order IS NOT NULL;
CREATE INDEX IF NOT EXISTS sales_materials_used_idx  ON public.sales_materials (last_used_at);

CREATE TABLE IF NOT EXISTS public.sales_material_requests (
    id                 integer       GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    material_id        integer       NOT NULL REFERENCES public.sales_materials(id) ON DELETE CASCADE,
    requester_id       integer       NOT NULL REFERENCES public.users(id),
    owner_id           integer       NOT NULL REFERENCES public.users(id),
    requested_quantity numeric(12,3) NOT NULL CHECK (requested_quantity > 0),
    target_work_order  text,
    message            text,
    status             text          NOT NULL DEFAULT 'pending'
                                     CHECK (status IN ('pending', 'approved', 'rejected', 'cancelled')),
    resolved_by        integer       REFERENCES public.users(id),
    created_at         timestamptz   NOT NULL DEFAULT now(),
    resolved_at        timestamptz
);

CREATE INDEX IF NOT EXISTS sales_material_req_status_idx    ON public.sales_material_requests (status, created_at DESC);
CREATE INDEX IF NOT EXISTS sales_material_req_owner_idx     ON public.sales_material_requests (owner_id, status);
CREATE INDEX IF NOT EXISTS sales_material_req_requester_idx ON public.sales_material_requests (requester_id, created_at DESC);

COMMENT ON TABLE public.sales_materials IS 'Tracked material for Sales: PO, supplier, WO, owner, and idle time.';
COMMENT ON TABLE public.sales_material_requests IS 'Peer transfer requests between sales team members for idle or shareable material.';

COMMIT;
