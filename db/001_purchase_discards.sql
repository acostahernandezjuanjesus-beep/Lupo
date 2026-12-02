-- ============================================================
--  001_purchase_discards.sql
--
--  Bring-to-catalog discard decisions: what someone chose NOT to
--  bring into the catalog or NOT to link to a suggested product.
--  Idempotent.
-- ============================================================

BEGIN;

CREATE TABLE IF NOT EXISTS public.purchase_discards (
    id               integer     GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    description_norm text        NOT NULL,
    product_id       integer     REFERENCES public.products(id) ON DELETE CASCADE,
    discarded_by     integer     REFERENCES public.users(id) ON DELETE SET NULL,
    discarded_at     timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS purchase_discards_description_unique
    ON public.purchase_discards (description_norm) WHERE product_id IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS purchase_discards_pair_unique
    ON public.purchase_discards (description_norm, product_id) WHERE product_id IS NOT NULL;

COMMENT ON TABLE public.purchase_discards IS
    'Bring-to-catalog decisions: product_id NULL = description is not brought into the catalog; non-null = that suggestion was rejected. Never modifies purchases.';

COMMIT;
