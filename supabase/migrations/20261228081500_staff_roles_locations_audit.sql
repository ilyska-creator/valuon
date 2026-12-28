-- ============================================================================
-- Phase 1: Staff Roles (Owner / Manager / Cashier), Multi-Locations,
-- Receipt Attribution, Audit Log, and Location/Staff Analytics
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1. NEW TABLES
-- ----------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.shop_locations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  shop_id uuid NOT NULL REFERENCES public.shops(id) ON DELETE CASCADE,
  name text NOT NULL CHECK (char_length(btrim(name)) BETWEEN 1 AND 120),
  address text NOT NULL CHECK (char_length(btrim(address)) BETWEEN 1 AND 300),
  contact_phone text,
  contact_email text,
  receipt_prefix text CHECK (receipt_prefix IS NULL OR receipt_prefix ~ '^[A-Z0-9]{2,8}$'),
  next_receipt_seq bigint NOT NULL DEFAULT 1 CHECK (next_receipt_seq >= 1),
  is_default boolean NOT NULL DEFAULT false,
  archived_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_shop_locations_shop_id
  ON public.shop_locations (shop_id, archived_at, created_at);

CREATE UNIQUE INDEX IF NOT EXISTS idx_shop_locations_one_default
  ON public.shop_locations (shop_id)
  WHERE is_default IS TRUE AND archived_at IS NULL;

CREATE UNIQUE INDEX IF NOT EXISTS idx_shop_locations_unique_prefix
  ON public.shop_locations (shop_id, receipt_prefix)
  WHERE receipt_prefix IS NOT NULL;

DROP TRIGGER IF EXISTS trg_shop_locations_updated_at ON public.shop_locations;
CREATE TRIGGER trg_shop_locations_updated_at
  BEFORE UPDATE ON public.shop_locations
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();


CREATE TABLE IF NOT EXISTS public.shop_members (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  shop_id uuid NOT NULL REFERENCES public.shops(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  role text NOT NULL CHECK (role IN ('owner', 'manager', 'cashier')),
  display_name text NOT NULL CHECK (char_length(btrim(display_name)) BETWEEN 1 AND 120),
  all_locations boolean NOT NULL DEFAULT false,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'suspended', 'revoked')),
  invited_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (shop_id, user_id)
);

CREATE INDEX IF NOT EXISTS idx_shop_members_user_status
  ON public.shop_members (user_id, status);

CREATE INDEX IF NOT EXISTS idx_shop_members_shop_status
  ON public.shop_members (shop_id, status, role);

DROP TRIGGER IF EXISTS trg_shop_members_updated_at ON public.shop_members;
CREATE TRIGGER trg_shop_members_updated_at
  BEFORE UPDATE ON public.shop_members
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();


CREATE TABLE IF NOT EXISTS public.shop_member_locations (
  member_id uuid NOT NULL REFERENCES public.shop_members(id) ON DELETE CASCADE,
  location_id uuid NOT NULL REFERENCES public.shop_locations(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (member_id, location_id)
);

CREATE INDEX IF NOT EXISTS idx_shop_member_locations_location_id
  ON public.shop_member_locations (location_id);


CREATE TABLE IF NOT EXISTS public.shop_invites (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  shop_id uuid NOT NULL REFERENCES public.shops(id) ON DELETE CASCADE,
  token_hash text NOT NULL UNIQUE,
  role text NOT NULL CHECK (role IN ('manager', 'cashier')),
  display_name text NOT NULL CHECK (char_length(btrim(display_name)) BETWEEN 1 AND 120),
  email text,
  location_ids uuid[] NOT NULL DEFAULT ARRAY[]::uuid[],
  all_locations boolean NOT NULL DEFAULT false,
  invited_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  expires_at timestamptz NOT NULL,
  accepted_at timestamptz,
  accepted_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  revoked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_shop_invites_shop_id
  ON public.shop_invites (shop_id, created_at DESC);


CREATE TABLE IF NOT EXISTS public.shop_audit_log (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  shop_id uuid NOT NULL REFERENCES public.shops(id) ON DELETE CASCADE,
  actor_id uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  actor_name text NOT NULL,
  actor_role text NOT NULL,
  action text NOT NULL,
  target_type text,
  target_id text,
  details jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_shop_audit_log_shop_created
  ON public.shop_audit_log (shop_id, created_at DESC);

CREATE OR REPLACE FUNCTION public.prevent_shop_audit_log_mutation()
RETURNS trigger
LANGUAGE plpgsql
SET search_path TO ''
AS $$
BEGIN
  RAISE EXCEPTION 'SHOP_AUDIT_LOG_IMMUTABLE';
END;
$$;

DROP TRIGGER IF EXISTS trg_prevent_shop_audit_log_mutation ON public.shop_audit_log;
CREATE TRIGGER trg_prevent_shop_audit_log_mutation
  BEFORE UPDATE OR DELETE ON public.shop_audit_log
  FOR EACH ROW EXECUTE FUNCTION public.prevent_shop_audit_log_mutation();


-- ----------------------------------------------------------------------------
-- 2. ADDITIVE COLUMNS ON EXISTING TABLES + GRANTS
-- ----------------------------------------------------------------------------

ALTER TABLE public.business_receipts
  ADD COLUMN IF NOT EXISTS location_id uuid REFERENCES public.shop_locations(id) ON DELETE RESTRICT,
  ADD COLUMN IF NOT EXISTS location_name text,
  ADD COLUMN IF NOT EXISTS location_receipt_code text,
  ADD COLUMN IF NOT EXISTS issued_by_user_id uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS issued_by_name text,
  ADD COLUMN IF NOT EXISTS issued_by_role text;

CREATE INDEX IF NOT EXISTS idx_business_receipts_shop_loc_date
  ON public.business_receipts (shop_id, location_id, purchase_date DESC);

CREATE INDEX IF NOT EXISTS idx_business_receipts_shop_issuer_date
  ON public.business_receipts (shop_id, issued_by_user_id, purchase_date DESC);

CREATE UNIQUE INDEX IF NOT EXISTS idx_business_receipts_shop_loc_code
  ON public.business_receipts (shop_id, location_receipt_code)
  WHERE location_receipt_code IS NOT NULL;

ALTER TABLE public.receipt_events
  ADD COLUMN IF NOT EXISTS actor_name text,
  ADD COLUMN IF NOT EXISTS actor_role text;

ALTER TABLE public.pos_terminals
  ADD COLUMN IF NOT EXISTS location_id uuid REFERENCES public.shop_locations(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_pos_terminals_shop_loc
  ON public.pos_terminals (shop_id, location_id);

-- Preserve explicit column-level privileges
GRANT SELECT (location_id, location_name, location_receipt_code, issued_by_user_id, issued_by_name, issued_by_role)
  ON public.business_receipts TO authenticated;

GRANT SELECT (actor_name, actor_role)
  ON public.receipt_events TO authenticated;

GRANT SELECT (location_id), INSERT (location_id), UPDATE (location_id)
  ON public.pos_terminals TO authenticated;

-- New tables: revoke anon, allow authenticated SELECT (RLS enforced), writes via RPCs
REVOKE ALL ON public.shop_locations FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.shop_locations TO authenticated;
GRANT ALL ON public.shop_locations TO service_role;

REVOKE ALL ON public.shop_members FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.shop_members TO authenticated;
GRANT ALL ON public.shop_members TO service_role;

REVOKE ALL ON public.shop_member_locations FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.shop_member_locations TO authenticated;
GRANT ALL ON public.shop_member_locations TO service_role;

REVOKE ALL ON public.shop_invites FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.shop_invites TO authenticated;
GRANT ALL ON public.shop_invites TO service_role;

REVOKE ALL ON public.shop_audit_log FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.shop_audit_log TO authenticated;
GRANT ALL ON public.shop_audit_log TO service_role;


-- ----------------------------------------------------------------------------
-- 3. ZERO-LOSS DATA BACKFILL (runs BEFORE adding new fields to immutability triggers)
-- ----------------------------------------------------------------------------

-- 3a. Create default location for every existing shop that does not have one
INSERT INTO public.shop_locations (shop_id, name, address, contact_phone, contact_email, is_default)
SELECT
  s.id,
  left(COALESCE(NULLIF(btrim(s.shop_name), ''), 'Main'), 120),
  left(COALESCE(NULLIF(btrim(s.address), ''), '—'), 300),
  s.contact_phone,
  s.contact_email,
  true
FROM public.shops s
WHERE NOT EXISTS (
  SELECT 1 FROM public.shop_locations l WHERE l.shop_id = s.id
);

-- 3b. Ensure every shop owner is registered in shop_members as active owner
INSERT INTO public.shop_members (shop_id, user_id, role, display_name, all_locations, status)
SELECT
  s.id,
  s.owner_id,
  'owner',
  left(COALESCE(
    NULLIF(btrim(concat_ws(' ', p.first_name, p.last_name)), ''),
    NULLIF(split_part(COALESCE(p.email, ''), '@', 1), ''),
    'Owner'
  ), 120),
  true,
  'active'
FROM public.shops s
LEFT JOIN public.profiles p ON p.id = s.owner_id
WHERE s.owner_id IS NOT NULL
ON CONFLICT (shop_id, user_id) DO NOTHING;

-- 3c. Backfill pos_terminals.location_id to shop's default location
UPDATE public.pos_terminals pt
SET location_id = l.id
FROM public.shop_locations l
WHERE l.shop_id = pt.shop_id
  AND l.is_default IS TRUE
  AND l.archived_at IS NULL
  AND pt.location_id IS NULL;

-- 3d. Backfill business_receipts.location_id / location_name / issued_by_*
UPDATE public.business_receipts br
SET
  location_id = l.id,
  location_name = l.name,
  issued_by_user_id = COALESCE(br.issued_by_user_id, s.owner_id),
  issued_by_name = COALESCE(
    br.issued_by_name,
    CASE
      WHEN br.external_order_id IS NOT NULL THEN 'API / E-commerce'
      ELSE COALESCE(m.display_name, 'Owner')
    END
  ),
  issued_by_role = COALESCE(
    br.issued_by_role,
    CASE
      WHEN br.external_order_id IS NOT NULL THEN 'api'
      ELSE 'owner'
    END
  )
FROM public.shops s
JOIN public.shop_locations l ON l.shop_id = s.id AND l.is_default IS TRUE AND l.archived_at IS NULL
LEFT JOIN public.shop_members m ON m.shop_id = s.id AND m.user_id = s.owner_id
WHERE br.shop_id = s.id
  AND br.location_id IS NULL;

-- 3e. Backfill receipt_events actor_name / actor_role for existing events
ALTER TABLE public.receipt_events DISABLE TRIGGER trg_prevent_receipt_events_mutation;

UPDATE public.receipt_events re
SET
  actor_name = COALESCE(
    re.actor_name,
    (SELECT m.display_name FROM public.shop_members m WHERE m.shop_id = br.shop_id AND m.user_id = re.actor_id LIMIT 1),
    CASE WHEN re.actor_id IS NULL THEN 'System' ELSE 'Owner' END
  ),
  actor_role = COALESCE(
    re.actor_role,
    (SELECT m.role FROM public.shop_members m WHERE m.shop_id = br.shop_id AND m.user_id = re.actor_id LIMIT 1),
    CASE WHEN re.actor_id IS NULL THEN 'system' ELSE 'owner' END
  )
FROM public.business_receipts br
WHERE br.id = re.receipt_id
  AND (re.actor_name IS NULL OR re.actor_role IS NULL);

ALTER TABLE public.receipt_events ENABLE TRIGGER trg_prevent_receipt_events_mutation;


-- ----------------------------------------------------------------------------
-- 4. UPDATE IMMUTABILITY TRIGGERS (protect new fields, allow GDPR NULLing)
-- ----------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.business_receipts_protect_issued_fields()
RETURNS trigger
LANGUAGE plpgsql
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  v_gdpr_erasure boolean := (current_setting('valuon.gdpr_erasure', true) = 'on');
  v_email_backfill boolean := (
    nullif(btrim(coalesce(old.customer_email, '')), '') is null
    and new.customer_email is not null
    and new.customer_user_id is not null
  );
  v_setting_channel boolean := (
    current_setting('valuon.setting_delivery_channel', true) = 'on'
    and old.delivery_channel is null
    and new.delivery_channel = 'buyer_pass'
  );
BEGIN
  IF new.shop_id IS DISTINCT FROM old.shop_id
     OR (new.customer_email IS DISTINCT FROM old.customer_email
         AND NOT (v_gdpr_erasure AND new.customer_email IS NULL)
         AND NOT v_email_backfill)
     OR (new.delivery_channel IS DISTINCT FROM old.delivery_channel
         AND NOT v_setting_channel)
     OR new.net_total IS DISTINCT FROM old.net_total
     OR new.vat_amount IS DISTINCT FROM old.vat_amount
     OR new.gross_total IS DISTINCT FROM old.gross_total
     OR new.purchase_date IS DISTINCT FROM old.purchase_date
     OR new.payment_method IS DISTINCT FROM old.payment_method
     OR new.fiscal_hash IS DISTINCT FROM old.fiscal_hash
     OR new.shop_name IS DISTINCT FROM old.shop_name
     OR new.tax_id IS DISTINCT FROM old.tax_id
     OR new.address IS DISTINCT FROM old.address
     OR new.receipt_number IS DISTINCT FROM old.receipt_number
     OR new.logo_path IS DISTINCT FROM old.logo_path
     OR new.country IS DISTINCT FROM old.country
     OR new.pos_terminal_id IS DISTINCT FROM old.pos_terminal_id
     OR new.pos_serial IS DISTINCT FROM old.pos_serial
     OR new.currency IS DISTINCT FROM old.currency
     OR new.warranty_terms IS DISTINCT FROM old.warranty_terms
     OR new.location_id IS DISTINCT FROM old.location_id
     OR new.location_name IS DISTINCT FROM old.location_name
     OR new.location_receipt_code IS DISTINCT FROM old.location_receipt_code
     OR new.issued_by_role IS DISTINCT FROM old.issued_by_role
     OR (new.issued_by_user_id IS DISTINCT FROM old.issued_by_user_id
         AND new.issued_by_user_id IS NOT NULL)
     OR (new.issued_by_name IS DISTINCT FROM old.issued_by_name
         AND NOT v_gdpr_erasure)
  THEN
    RAISE EXCEPTION 'business_receipts: issued receipts are immutable except for status';
  END IF;
  RETURN new;
END;
$$;

CREATE OR REPLACE FUNCTION public.enforce_business_receipt_immutability()
RETURNS trigger
LANGUAGE plpgsql
SET search_path TO 'public'
AS $$
DECLARE
  v_gdpr_erasure boolean := (current_setting('valuon.gdpr_erasure', true) = 'on');
  v_email_backfill boolean := (
    nullif(btrim(coalesce(old.customer_email, '')), '') is null
    and new.customer_email is not null
    and new.customer_user_id is not null
  );
  v_setting_channel boolean := (
    current_setting('valuon.setting_delivery_channel', true) = 'on'
    and old.delivery_channel is null
    and new.delivery_channel = 'buyer_pass'
  );
BEGIN
  IF new.id IS DISTINCT FROM old.id
     OR new.shop_id IS DISTINCT FROM old.shop_id
     OR new.receipt_number IS DISTINCT FROM old.receipt_number
     OR (new.customer_email IS DISTINCT FROM old.customer_email
         AND NOT (v_gdpr_erasure AND new.customer_email IS NULL)
         AND NOT v_email_backfill)
     OR (new.delivery_channel IS DISTINCT FROM old.delivery_channel
         AND NOT v_setting_channel)
     OR new.purchase_date IS DISTINCT FROM old.purchase_date
     OR new.payment_method IS DISTINCT FROM old.payment_method
     OR new.net_total IS DISTINCT FROM old.net_total
     OR new.vat_amount IS DISTINCT FROM old.vat_amount
     OR new.gross_total IS DISTINCT FROM old.gross_total
     OR new.currency IS DISTINCT FROM old.currency
     OR new.fiscal_hash IS DISTINCT FROM old.fiscal_hash
     OR new.shop_name IS DISTINCT FROM old.shop_name
     OR new.pos_terminal_id IS DISTINCT FROM old.pos_terminal_id
     OR new.pos_serial IS DISTINCT FROM old.pos_serial
     OR new.warranty_terms IS DISTINCT FROM old.warranty_terms
     OR new.location_id IS DISTINCT FROM old.location_id
     OR new.location_name IS DISTINCT FROM old.location_name
     OR new.location_receipt_code IS DISTINCT FROM old.location_receipt_code
     OR new.issued_by_role IS DISTINCT FROM old.issued_by_role
     OR (new.issued_by_user_id IS DISTINCT FROM old.issued_by_user_id
         AND new.issued_by_user_id IS NOT NULL)
     OR (new.issued_by_name IS DISTINCT FROM old.issued_by_name
         AND NOT v_gdpr_erasure)
     OR new.created_at IS DISTINCT FROM old.created_at
  THEN
    RAISE EXCEPTION 'RECEIPT_IMMUTABLE: financial and identity fields of an issued receipt cannot be modified';
  END IF;

  IF old.lifecycle_status IN ('voided', 'refunded')
     AND new.lifecycle_status IS DISTINCT FROM old.lifecycle_status THEN
    RAISE EXCEPTION 'RECEIPT_ALREADY_CLOSED: terminal receipt status cannot be reverted';
  END IF;

  RETURN new;
END;
$$;


-- ----------------------------------------------------------------------------
-- 5. NON-RECURSIVE RBAC HELPER FUNCTIONS
-- ----------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.is_shop_owner(p_shop_id uuid, p_user_id uuid DEFAULT auth.uid())
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.shops s
    WHERE s.id = p_shop_id
      AND s.owner_id = p_user_id
  );
$$;

REVOKE ALL ON FUNCTION public.is_shop_owner(uuid, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.is_shop_owner(uuid, uuid) TO authenticated, service_role;


CREATE OR REPLACE FUNCTION public.get_shop_member_role(p_shop_id uuid, p_user_id uuid DEFAULT auth.uid())
RETURNS text
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $$
  SELECT CASE
    WHEN EXISTS (
      SELECT 1 FROM public.shops s WHERE s.id = p_shop_id AND s.owner_id = p_user_id
    ) THEN 'owner'
    ELSE (
      SELECT m.role
      FROM public.shop_members m
      WHERE m.shop_id = p_shop_id
        AND m.user_id = p_user_id
        AND m.status = 'active'
      LIMIT 1
    )
  END;
$$;

REVOKE ALL ON FUNCTION public.get_shop_member_role(uuid, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_shop_member_role(uuid, uuid) TO authenticated, service_role;


CREATE OR REPLACE FUNCTION public.user_can_access_shop(
  p_shop_id uuid,
  p_user_id uuid DEFAULT auth.uid(),
  p_roles text[] DEFAULT ARRAY['owner', 'manager', 'cashier']
)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $$
  SELECT COALESCE(public.get_shop_member_role(p_shop_id, p_user_id) = ANY(p_roles), false);
$$;

REVOKE ALL ON FUNCTION public.user_can_access_shop(uuid, uuid, text[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.user_can_access_shop(uuid, uuid, text[]) TO authenticated, service_role;


CREATE OR REPLACE FUNCTION public.user_can_access_location(
  p_shop_id uuid,
  p_location_id uuid,
  p_user_id uuid DEFAULT auth.uid(),
  p_roles text[] DEFAULT ARRAY['owner', 'manager', 'cashier']
)
RETURNS boolean
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
  v_member record;
BEGIN
  IF p_user_id IS NULL OR p_shop_id IS NULL THEN
    RETURN false;
  END IF;

  IF 'owner' = ANY(p_roles) AND EXISTS (
    SELECT 1 FROM public.shops s WHERE s.id = p_shop_id AND s.owner_id = p_user_id
  ) THEN
    IF p_location_id IS NULL THEN
      RETURN true;
    END IF;
    RETURN EXISTS (
      SELECT 1 FROM public.shop_locations l WHERE l.id = p_location_id AND l.shop_id = p_shop_id
    );
  END IF;

  SELECT m.id, m.role, m.all_locations
  INTO v_member
  FROM public.shop_members m
  WHERE m.shop_id = p_shop_id
    AND m.user_id = p_user_id
    AND m.status = 'active'
    AND m.role = ANY(p_roles)
  LIMIT 1;

  IF NOT FOUND THEN
    RETURN false;
  END IF;

  IF p_location_id IS NULL THEN
    RETURN v_member.all_locations IS TRUE;
  END IF;

  IF v_member.all_locations IS TRUE THEN
    RETURN EXISTS (
      SELECT 1 FROM public.shop_locations l WHERE l.id = p_location_id AND l.shop_id = p_shop_id
    );
  END IF;

  RETURN EXISTS (
    SELECT 1
    FROM public.shop_member_locations sml
    JOIN public.shop_locations l ON l.id = sml.location_id
    WHERE sml.member_id = v_member.id
      AND sml.location_id = p_location_id
      AND l.shop_id = p_shop_id
  );
END;
$$;

REVOKE ALL ON FUNCTION public.user_can_access_location(uuid, uuid, uuid, text[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.user_can_access_location(uuid, uuid, uuid, text[]) TO authenticated, service_role;


CREATE OR REPLACE FUNCTION public.get_user_shop_location_ids(
  p_shop_id uuid,
  p_user_id uuid DEFAULT auth.uid()
)
RETURNS uuid[]
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
  v_member record;
  v_ids uuid[];
BEGIN
  IF p_user_id IS NULL OR p_shop_id IS NULL THEN
    RETURN ARRAY[]::uuid[];
  END IF;

  IF EXISTS (SELECT 1 FROM public.shops s WHERE s.id = p_shop_id AND s.owner_id = p_user_id) THEN
    RETURN NULL; -- NULL means all locations of shop
  END IF;

  SELECT m.id, m.all_locations
  INTO v_member
  FROM public.shop_members m
  WHERE m.shop_id = p_shop_id
    AND m.user_id = p_user_id
    AND m.status = 'active'
  LIMIT 1;

  IF NOT FOUND THEN
    RETURN ARRAY[]::uuid[];
  END IF;

  IF v_member.all_locations IS TRUE THEN
    RETURN NULL;
  END IF;

  SELECT COALESCE(array_agg(sml.location_id), ARRAY[]::uuid[])
  INTO v_ids
  FROM public.shop_member_locations sml
  JOIN public.shop_locations l ON l.id = sml.location_id
  WHERE sml.member_id = v_member.id
    AND l.shop_id = p_shop_id;

  RETURN v_ids;
END;
$$;

REVOKE ALL ON FUNCTION public.get_user_shop_location_ids(uuid, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_user_shop_location_ids(uuid, uuid) TO authenticated, service_role;


CREATE OR REPLACE FUNCTION public.resolve_shop_actor_info(
  p_shop_id uuid,
  p_user_id uuid
)
RETURNS TABLE(actor_role text, actor_name text)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
  v_role text;
  v_name text;
BEGIN
  SELECT m.role, m.display_name
  INTO v_role, v_name
  FROM public.shop_members m
  WHERE m.shop_id = p_shop_id
    AND m.user_id = p_user_id
    AND m.status = 'active'
  LIMIT 1;

  IF v_role IS NOT NULL THEN
    RETURN QUERY SELECT v_role, v_name;
    RETURN;
  END IF;

  IF EXISTS (SELECT 1 FROM public.shops s WHERE s.id = p_shop_id AND s.owner_id = p_user_id) THEN
    SELECT left(COALESCE(
      NULLIF(btrim(concat_ws(' ', p.first_name, p.last_name)), ''),
      NULLIF(split_part(COALESCE(p.email, ''), '@', 1), ''),
      'Owner'
    ), 120)
    INTO v_name
    FROM public.profiles p
    WHERE p.id = p_user_id;

    RETURN QUERY SELECT 'owner'::text, COALESCE(v_name, 'Owner');
    RETURN;
  END IF;

  RETURN;
END;
$$;

REVOKE ALL ON FUNCTION public.resolve_shop_actor_info(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.resolve_shop_actor_info(uuid, uuid) TO service_role;


CREATE OR REPLACE FUNCTION public.allocate_location_receipt_code(p_location_id uuid)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
  v_code text;
BEGIN
  IF p_location_id IS NULL THEN
    RETURN NULL;
  END IF;

  UPDATE public.shop_locations
  SET next_receipt_seq = next_receipt_seq + 1
  WHERE id = p_location_id
    AND receipt_prefix IS NOT NULL
    AND archived_at IS NULL
  RETURNING receipt_prefix || '-' || lpad((next_receipt_seq - 1)::text, 4, '0')
  INTO v_code;

  RETURN v_code;
END;
$$;

REVOKE ALL ON FUNCTION public.allocate_location_receipt_code(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.allocate_location_receipt_code(uuid) TO service_role;


-- ----------------------------------------------------------------------------
-- 6. ROW-LEVEL SECURITY (RLS) POLICIES
-- ----------------------------------------------------------------------------

-- 6a. Enable RLS on new tables
ALTER TABLE public.shop_locations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.shop_members ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.shop_member_locations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.shop_invites ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.shop_audit_log ENABLE ROW LEVEL SECURITY;

-- shop_locations: owners see all locations (incl. archived); active staff see their assigned active locations
DROP POLICY IF EXISTS shop_locations_select ON public.shop_locations;
CREATE POLICY shop_locations_select ON public.shop_locations
  FOR SELECT TO authenticated
  USING (
    public.is_shop_owner(shop_id, (SELECT auth.uid()))
    OR (
      archived_at IS NULL
      AND public.user_can_access_location(shop_id, id, (SELECT auth.uid()), ARRAY['manager', 'cashier'])
    )
  );

-- shop_members: own row, or owner sees all members, or manager sees members of same shop
DROP POLICY IF EXISTS shop_members_select ON public.shop_members;
CREATE POLICY shop_members_select ON public.shop_members
  FOR SELECT TO authenticated
  USING (
    user_id = (SELECT auth.uid())
    OR public.user_can_access_shop(shop_id, (SELECT auth.uid()), ARRAY['owner', 'manager'])
  );

-- shop_member_locations: own assignments or owner/manager of shop
DROP POLICY IF EXISTS shop_member_locations_select ON public.shop_member_locations;
CREATE POLICY shop_member_locations_select ON public.shop_member_locations
  FOR SELECT TO authenticated
  USING (
    EXISTS (
      SELECT 1
      FROM public.shop_members m
      WHERE m.id = shop_member_locations.member_id
        AND (
          m.user_id = (SELECT auth.uid())
          OR public.user_can_access_shop(m.shop_id, (SELECT auth.uid()), ARRAY['owner', 'manager'])
        )
    )
  );

-- shop_invites: owner and manager of shop only
DROP POLICY IF EXISTS shop_invites_select ON public.shop_invites;
CREATE POLICY shop_invites_select ON public.shop_invites
  FOR SELECT TO authenticated
  USING (
    public.user_can_access_shop(shop_id, (SELECT auth.uid()), ARRAY['owner', 'manager'])
  );

-- shop_audit_log: strictly owner only
DROP POLICY IF EXISTS shop_audit_log_select ON public.shop_audit_log;
CREATE POLICY shop_audit_log_select ON public.shop_audit_log
  FOR SELECT TO authenticated
  USING (
    public.is_shop_owner(shop_id, (SELECT auth.uid()))
  );

-- 6b. Update RLS on existing business tables

-- shops: SELECT for owner + active staff; UPDATE remains strictly owner_id = auth.uid()
DROP POLICY IF EXISTS "Owners can view own shops" ON public.shops;
CREATE POLICY "Owners can view own shops" ON public.shops
  FOR SELECT TO authenticated
  USING (
    owner_id = (SELECT auth.uid())
    OR public.user_can_access_shop(id, (SELECT auth.uid()), ARRAY['owner', 'manager', 'cashier'])
  );

-- business_receipts: preserve buyer access + role-scoped staff access
DROP POLICY IF EXISTS business_receipts_select ON public.business_receipts;
CREATE POLICY business_receipts_select ON public.business_receipts
  FOR SELECT TO authenticated
  USING (
    (customer_user_id = (SELECT auth.uid()))
    OR (
      customer_user_id IS NULL
      AND (
        (customer_email IS NOT NULL AND lower(btrim(customer_email)) = lower(COALESCE(((SELECT auth.jwt()) ->> 'email'), '')))
        OR (customer_phone IS NOT NULL AND customer_phone = (SELECT public.current_user_phone()))
      )
    )
    OR public.is_shop_owner(shop_id, (SELECT auth.uid()))
    OR public.user_can_access_location(shop_id, location_id, (SELECT auth.uid()), ARRAY['manager'])
    OR (
      created_at >= (now() - interval '24 hours')
      AND public.user_can_access_location(shop_id, location_id, (SELECT auth.uid()), ARRAY['cashier'])
    )
  );

-- receipt_items: delegate cleanly to business_receipts visibility
DROP POLICY IF EXISTS receipt_items_select ON public.receipt_items;
CREATE POLICY receipt_items_select ON public.receipt_items
  FOR SELECT TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.business_receipts br WHERE br.id = receipt_items.receipt_id
    )
  );

-- receipt_events: delegate cleanly to business_receipts visibility
DROP POLICY IF EXISTS receipt_events_select ON public.receipt_events;
CREATE POLICY receipt_events_select ON public.receipt_events
  FOR SELECT TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.business_receipts br WHERE br.id = receipt_events.receipt_id
    )
  );

-- shop_products: SELECT for all active staff; INSERT/UPDATE/DELETE for owner & manager
DROP POLICY IF EXISTS "Shop owners can read own products" ON public.shop_products;
CREATE POLICY "Shop owners can read own products" ON public.shop_products
  FOR SELECT TO authenticated
  USING (
    public.user_can_access_shop(shop_id, (SELECT auth.uid()), ARRAY['owner', 'manager', 'cashier'])
  );

DROP POLICY IF EXISTS "Shop owners can insert own products" ON public.shop_products;
CREATE POLICY "Shop owners can insert own products" ON public.shop_products
  FOR INSERT TO authenticated
  WITH CHECK (
    public.user_can_access_shop(shop_id, (SELECT auth.uid()), ARRAY['owner', 'manager'])
  );

DROP POLICY IF EXISTS "Shop owners can update own products" ON public.shop_products;
CREATE POLICY "Shop owners can update own products" ON public.shop_products
  FOR UPDATE TO authenticated
  USING (
    public.user_can_access_shop(shop_id, (SELECT auth.uid()), ARRAY['owner', 'manager'])
  )
  WITH CHECK (
    public.user_can_access_shop(shop_id, (SELECT auth.uid()), ARRAY['owner', 'manager'])
  );

DROP POLICY IF EXISTS "Shop owners can delete own products" ON public.shop_products;
CREATE POLICY "Shop owners can delete own products" ON public.shop_products
  FOR DELETE TO authenticated
  USING (
    public.user_can_access_shop(shop_id, (SELECT auth.uid()), ARRAY['owner', 'manager'])
  );

-- pos_terminals: SELECT for all active staff (their locations); CRUD for owner & manager (their locations)
DROP POLICY IF EXISTS pos_terminals_select_own ON public.pos_terminals;
CREATE POLICY pos_terminals_select_own ON public.pos_terminals
  FOR SELECT TO authenticated
  USING (
    public.is_shop_owner(shop_id, (SELECT auth.uid()))
    OR (
      location_id IS NULL
      AND public.user_can_access_shop(shop_id, (SELECT auth.uid()), ARRAY['manager', 'cashier'])
    )
    OR public.user_can_access_location(shop_id, location_id, (SELECT auth.uid()), ARRAY['manager', 'cashier'])
  );

DROP POLICY IF EXISTS pos_terminals_insert_own ON public.pos_terminals;
CREATE POLICY pos_terminals_insert_own ON public.pos_terminals
  FOR INSERT TO authenticated
  WITH CHECK (
    public.is_shop_owner(shop_id, (SELECT auth.uid()))
    OR (
      location_id IS NOT NULL
      AND public.user_can_access_location(shop_id, location_id, (SELECT auth.uid()), ARRAY['manager'])
    )
  );

DROP POLICY IF EXISTS pos_terminals_update_own ON public.pos_terminals;
CREATE POLICY pos_terminals_update_own ON public.pos_terminals
  FOR UPDATE TO authenticated
  USING (
    public.is_shop_owner(shop_id, (SELECT auth.uid()))
    OR public.user_can_access_location(shop_id, location_id, (SELECT auth.uid()), ARRAY['manager'])
  )
  WITH CHECK (
    public.is_shop_owner(shop_id, (SELECT auth.uid()))
    OR (
      location_id IS NOT NULL
      AND public.user_can_access_location(shop_id, location_id, (SELECT auth.uid()), ARRAY['manager'])
    )
  );

DROP POLICY IF EXISTS pos_terminals_delete_own ON public.pos_terminals;
CREATE POLICY pos_terminals_delete_own ON public.pos_terminals
  FOR DELETE TO authenticated
  USING (
    public.is_shop_owner(shop_id, (SELECT auth.uid()))
    OR public.user_can_access_location(shop_id, location_id, (SELECT auth.uid()), ARRAY['manager'])
  );


-- ----------------------------------------------------------------------------
-- 7. UPDATED EXISTING RPCs (100% backward compatible signatures)
-- ----------------------------------------------------------------------------

-- 7a. issue_business_receipt (add 6 optional trailing params with DEFAULT NULL)
DROP FUNCTION IF EXISTS public.issue_business_receipt(
  uuid, text, numeric, numeric, numeric, timestamptz, text, text, text,
  text, text, text, text, text, text, uuid, text, jsonb, bigint, smallint,
  text, text, uuid, text, text, text, text
);

CREATE OR REPLACE FUNCTION public.issue_business_receipt(
  p_shop_id uuid,
  p_customer_email text,
  p_net_total numeric,
  p_vat_amount numeric,
  p_gross_total numeric,
  p_purchase_date timestamptz,
  p_payment_method text,
  p_status text,
  p_fiscal_hash text,
  p_shop_name text,
  p_tax_id text,
  p_address text,
  p_logo_path text,
  p_country text,
  p_currency text,
  p_pos_terminal_id uuid,
  p_pos_serial text,
  p_items jsonb,
  p_receipt_number bigint,
  p_sig_version smallint,
  p_idempotency_key text DEFAULT NULL,
  p_customer_phone text DEFAULT NULL,
  p_customer_user_id uuid DEFAULT NULL,
  p_short_code text DEFAULT NULL,
  p_claim_token text DEFAULT NULL,
  p_external_order_id text DEFAULT NULL,
  p_warranty_terms text DEFAULT NULL,
  p_location_id uuid DEFAULT NULL,
  p_location_name text DEFAULT NULL,
  p_location_receipt_code text DEFAULT NULL,
  p_issued_by_user_id uuid DEFAULT NULL,
  p_issued_by_name text DEFAULT NULL,
  p_issued_by_role text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
  v_receipt public.business_receipts%rowtype;
  v_claim_token text := nullif(btrim(coalesce(p_claim_token, '')), '');
  v_claim_expires_at timestamptz := CASE WHEN v_claim_token IS NOT NULL THEN now() + interval '7 days' ELSE NULL END;
  v_warranty_terms text := left(nullif(btrim(coalesce(p_warranty_terms, '')), ''), 350);
  v_location_id uuid := p_location_id;
  v_location_name text := nullif(btrim(coalesce(p_location_name, '')), '');
BEGIN
  -- Fallback to shop default location if legacy caller omitted p_location_id
  IF v_location_id IS NULL THEN
    SELECT l.id, COALESCE(v_location_name, l.name)
    INTO v_location_id, v_location_name
    FROM public.shop_locations l
    WHERE l.shop_id = p_shop_id
      AND l.is_default IS TRUE
      AND l.archived_at IS NULL
    LIMIT 1;
  ELSIF v_location_name IS NULL THEN
    SELECT l.name INTO v_location_name
    FROM public.shop_locations l
    WHERE l.id = v_location_id AND l.shop_id = p_shop_id;
  END IF;

  INSERT INTO public.business_receipts (
    receipt_number, sig_version, idempotency_key,
    shop_id, customer_email, customer_phone, customer_user_id,
    net_total, vat_amount, gross_total,
    purchase_date, payment_method, status, fiscal_hash,
    shop_name, tax_id, address, logo_path, country, currency,
    pos_terminal_id, pos_serial,
    short_code, claim_token, claim_expires_at, external_order_id,
    warranty_terms,
    location_id, location_name, location_receipt_code,
    issued_by_user_id, issued_by_name, issued_by_role
  ) VALUES (
    coalesce(p_receipt_number, nextval('public.receipt_number_seq'::regclass)),
    coalesce(p_sig_version, 1),
    nullif(btrim(coalesce(p_idempotency_key, '')), ''),
    p_shop_id, p_customer_email, nullif(btrim(coalesce(p_customer_phone, '')), ''), p_customer_user_id,
    p_net_total, p_vat_amount, p_gross_total,
    p_purchase_date, p_payment_method, p_status, p_fiscal_hash,
    p_shop_name, p_tax_id, p_address, p_logo_path, p_country, p_currency,
    p_pos_terminal_id, p_pos_serial,
    nullif(btrim(coalesce(p_short_code, '')), ''),
    v_claim_token,
    v_claim_expires_at,
    nullif(btrim(coalesce(p_external_order_id, '')), ''),
    v_warranty_terms,
    v_location_id,
    v_location_name,
    nullif(btrim(coalesce(p_location_receipt_code, '')), ''),
    p_issued_by_user_id,
    left(nullif(btrim(coalesce(p_issued_by_name, '')), ''), 120),
    nullif(btrim(coalesce(p_issued_by_role, '')), '')
  )
  RETURNING * INTO v_receipt;

  INSERT INTO public.receipt_items (
    receipt_id, item_name, item_kind, serial_number, external_line_item_id,
    qty, unit_price, vat_rate, warranty_months, warranty_days,
    discount_rate, category, net_total, vat_amount, gross_total, sort_order, currency
  )
  SELECT
    v_receipt.id,
    (item->>'item_name'),
    CASE WHEN item->>'item_kind' = 'service' THEN 'service' ELSE 'product' END,
    left(nullif(btrim(coalesce(item->>'serial_number', '')), ''), 80),
    left(nullif(btrim(coalesce(item->>'external_line_item_id', '')), ''), 120),
    (item->>'qty')::numeric,
    (item->>'unit_price')::numeric,
    (item->>'vat_rate')::numeric,
    coalesce((item->>'warranty_months')::integer, 0),
    coalesce((item->>'warranty_days')::integer, 0),
    (item->>'discount_rate')::numeric,
    nullif(item->>'category', ''),
    (item->>'net_total')::numeric,
    (item->>'vat_amount')::numeric,
    (item->>'gross_total')::numeric,
    (item->>'sort_order')::integer,
    p_currency
  FROM jsonb_array_elements(p_items) AS item;

  RETURN jsonb_build_object(
    'id', v_receipt.id,
    'receipt_number', v_receipt.receipt_number,
    'sig_version', v_receipt.sig_version,
    'short_code', v_receipt.short_code,
    'claim_token', v_receipt.claim_token,
    'claim_expires_at', v_receipt.claim_expires_at,
    'external_order_id', v_receipt.external_order_id,
    'warranty_terms', v_receipt.warranty_terms,
    'location_id', v_receipt.location_id,
    'location_name', v_receipt.location_name,
    'location_receipt_code', v_receipt.location_receipt_code,
    'issued_by_name', v_receipt.issued_by_name,
    'issued_by_role', v_receipt.issued_by_role
  );
END;
$$;

REVOKE ALL ON FUNCTION public.issue_business_receipt(
  uuid, text, numeric, numeric, numeric, timestamptz, text, text, text,
  text, text, text, text, text, text, uuid, text, jsonb, bigint, smallint,
  text, text, uuid, text, text, text, text,
  uuid, text, text, uuid, text, text
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.issue_business_receipt(
  uuid, text, numeric, numeric, numeric, timestamptz, text, text, text,
  text, text, text, text, text, text, uuid, text, jsonb, bigint, smallint,
  text, text, uuid, text, text, text, text,
  uuid, text, text, uuid, text, text
) TO service_role;


-- 7b. buyer_pass_action (allow active staff for resolve/release; owner/manager for verify_owner)
CREATE OR REPLACE FUNCTION public.buyer_pass_action(p_actor uuid, p_action text, p jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
  v public.buyer_passes;
  r public.business_receipts;
  shop_id_arg uuid := (p->>'shop_id')::uuid;
  receipt_id_arg uuid := (p->>'receipt_id')::uuid;
  shop_name_arg text;
  masked text;
  ver_binding uuid;
  ver_expires timestamptz;
BEGIN
  IF p_action = 'create' THEN
    PERFORM pg_advisory_xact_lock(hashtextextended('pass:' || p_actor::text, 0));
    SELECT * INTO v FROM public.buyer_passes WHERE buyer = p_actor AND state IN ('active', 'bound') FOR UPDATE;
    IF FOUND THEN
      IF v.expires_at > clock_timestamp() AND (v.state = 'bound' OR NOT COALESCE((p->>'replace')::boolean, false)) THEN
        RETURN jsonb_build_object('id', v.id, 'state', v.state, 'existing', true);
      END IF;
      UPDATE public.buyer_passes SET state = 'revoked', token_hash = NULL WHERE id = v.id;
    END IF;
    INSERT INTO public.buyer_passes (buyer, token_hash, code_mac)
    VALUES (p_actor, p->>'token_hash', p->>'code_mac') RETURNING * INTO v;

  ELSIF p_action = 'status' THEN
    SELECT * INTO v FROM public.buyer_passes WHERE id = (p->>'id')::uuid AND buyer = p_actor;
    IF NOT FOUND THEN RETURN NULL; END IF;
    SELECT shop_name INTO shop_name_arg FROM public.shops WHERE id = v.shop;

  ELSIF p_action = 'revoke' THEN
    SELECT * INTO v FROM public.buyer_passes WHERE id = (p->>'id')::uuid AND buyer = p_actor FOR UPDATE;
    IF NOT FOUND THEN RETURN NULL; END IF;
    IF v.state IN ('active', 'bound') THEN
      UPDATE public.buyer_passes SET state = 'revoked', token_hash = NULL WHERE id = v.id RETURNING * INTO v;
    END IF;
    SELECT shop_name INTO shop_name_arg FROM public.shops WHERE id = v.shop;

  ELSIF p_action = 'verify_owner' THEN
    IF shop_id_arg IS NULL OR receipt_id_arg IS NULL THEN RETURN NULL; END IF;
    SELECT * INTO r FROM public.business_receipts WHERE id = receipt_id_arg AND shop_id = shop_id_arg;
    IF NOT FOUND THEN RETURN NULL; END IF;
    IF NOT (
      public.is_shop_owner(shop_id_arg, p_actor)
      OR public.user_can_access_location(shop_id_arg, r.location_id, p_actor, ARRAY['manager'])
    ) THEN
      RETURN NULL;
    END IF;
    IF r.customer_user_id IS NULL THEN
      RETURN jsonb_build_object('error', 'receipt_not_linked');
    END IF;
    SELECT * INTO v FROM public.buyer_passes
    WHERE (token_hash = p->>'token_hash' OR code_mac = p->>'code_mac') FOR UPDATE;
    IF NOT FOUND OR v.state <> 'active' OR v.expires_at <= clock_timestamp() THEN RETURN NULL; END IF;
    IF v.buyer <> r.customer_user_id THEN
      RETURN jsonb_build_object('error', 'pass_owner_mismatch');
    END IF;
    UPDATE public.buyer_passes SET state = 'revoked', token_hash = NULL WHERE id = v.id;
    INSERT INTO public.refund_pass_verifications (receipt_id, shop_id, actor_id, buyer_id)
    VALUES (r.id, shop_id_arg, p_actor, v.buyer)
    RETURNING binding, expires_at INTO ver_binding, ver_expires;
    SELECT left(trim(first_name), 24) || coalesce(' ' || left(nullif(trim(last_name), ''), 1) || '.', '')
    INTO masked FROM public.profiles WHERE id = v.buyer;
    RETURN jsonb_build_object(
      'binding', ver_binding,
      'verified', true,
      'name', coalesce(nullif(masked, ''), 'Valuon'),
      'expires', ver_expires,
      'now', clock_timestamp()
    );

  ELSIF p_action IN ('resolve', 'release') THEN
    IF NOT public.user_can_access_shop(shop_id_arg, p_actor, ARRAY['owner', 'manager', 'cashier']) THEN
      RETURN NULL;
    END IF;
    IF p_action = 'release' THEN
      UPDATE public.buyer_passes SET state = 'revoked', token_hash = NULL
      WHERE actor = p_actor AND shop = shop_id_arg AND draft = (p->>'draft')::uuid
        AND binding = (p->>'binding')::uuid AND state = 'bound' RETURNING * INTO v;
      IF NOT FOUND THEN RETURN NULL; END IF;
      RETURN jsonb_build_object('state', 'revoked');
    END IF;
    SELECT * INTO v FROM public.buyer_passes
    WHERE (token_hash = p->>'token_hash' OR code_mac = p->>'code_mac') FOR UPDATE;
    IF NOT FOUND OR v.expires_at <= clock_timestamp() THEN RETURN NULL; END IF;
    IF v.state = 'active' THEN
      UPDATE public.buyer_passes SET state = 'bound', shop = shop_id_arg, actor = p_actor,
        draft = (p->>'draft')::uuid, binding = gen_random_uuid(), digest = p->>'digest',
        amount = (p->>'amount')::numeric, currency = p->>'currency'
      WHERE id = v.id RETURNING * INTO v;
    ELSIF v.state <> 'bound' OR v.shop <> shop_id_arg OR v.actor <> p_actor
      OR v.draft IS DISTINCT FROM (p->>'draft')::uuid OR v.digest IS DISTINCT FROM p->>'digest' THEN
      RETURN NULL;
    END IF;
    SELECT left(trim(first_name), 24) || coalesce(' ' || left(nullif(trim(last_name), ''), 1) || '.', '')
    INTO masked FROM public.profiles WHERE id = v.buyer;
    RETURN jsonb_build_object(
      'binding', v.binding,
      'name', coalesce(nullif(masked, ''), 'Valuon'),
      'expires', v.expires_at,
      'now', clock_timestamp(),
      'amount', v.amount,
      'currency', v.currency
    );
  ELSE
    RETURN NULL;
  END IF;

  RETURN jsonb_build_object(
    'id', v.id,
    'state', CASE WHEN v.state IN ('active', 'bound') AND v.expires_at <= clock_timestamp() THEN 'expired' ELSE v.state END,
    'expires', v.expires_at,
    'now', clock_timestamp(),
    'shop', shop_name_arg,
    'receipt', v.receipt,
    'amount', v.amount,
    'currency', v.currency
  );
END;
$$;

REVOKE ALL ON FUNCTION public.buyer_pass_action(uuid, text, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.buyer_pass_action(uuid, text, jsonb) TO service_role;


-- 7c. issue_buyer_pass_receipt (allow active staff + forward location/issuer fields)
CREATE OR REPLACE FUNCTION public.issue_buyer_pass_receipt(
  p_actor uuid,
  p_binding uuid,
  p_draft uuid,
  p_digest text,
  p jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
  s uuid := (p->>'p_shop_id')::uuid;
  k text := p->>'p_idempotency_key';
  v public.buyer_passes;
  r public.business_receipts;
  result jsonb;
BEGIN
  IF nullif(k, '') IS NULL
     OR NOT public.user_can_access_shop(s, p_actor, ARRAY['owner', 'manager', 'cashier']) THEN
    RAISE EXCEPTION 'pass_unavailable';
  END IF;

  PERFORM public.lock_receipt_issue(s, k);
  SELECT * INTO r FROM public.business_receipts WHERE shop_id = s AND idempotency_key = k;
  IF FOUND THEN
    IF NOT EXISTS (
      SELECT 1 FROM public.buyer_pass_issues
      WHERE receipt = r.id AND binding = p_binding AND draft = p_draft AND digest = p_digest
    ) THEN
      RAISE EXCEPTION 'issue_conflict';
    END IF;
  ELSE
    SELECT * INTO v FROM public.buyer_passes
    WHERE binding = p_binding AND draft = p_draft AND shop = s
      AND actor = p_actor AND state = 'bound' AND digest = p_digest
    FOR UPDATE;
    IF NOT FOUND OR v.expires_at <= clock_timestamp()
       OR v.amount IS DISTINCT FROM (p->>'p_gross_total')::numeric
       OR v.currency IS DISTINCT FROM p->>'p_currency' THEN
      RAISE EXCEPTION 'pass_unavailable';
    END IF;

    result := public.issue_business_receipt(
      s, NULL,
      (p->>'p_net_total')::numeric, (p->>'p_vat_amount')::numeric, (p->>'p_gross_total')::numeric,
      (p->>'p_purchase_date')::timestamptz, p->>'p_payment_method', 'verified', p->>'p_fiscal_hash',
      p->>'p_shop_name', p->>'p_tax_id', p->>'p_address', p->>'p_logo_path', p->>'p_country', v.currency,
      (p->>'p_pos_terminal_id')::uuid, p->>'p_pos_serial', p->'p_items', (p->>'p_receipt_number')::bigint,
      coalesce((p->>'p_sig_version')::smallint, 3::smallint), k, NULL, v.buyer, p->>'p_short_code', NULL, NULL,
      p->>'p_warranty_terms',
      (p->>'p_location_id')::uuid, p->>'p_location_name', p->>'p_location_receipt_code',
      coalesce((p->>'p_issued_by_user_id')::uuid, p_actor), p->>'p_issued_by_name', p->>'p_issued_by_role'
    );

    PERFORM set_config('valuon.setting_delivery_channel', 'on', true);
    UPDATE public.business_receipts SET delivery_channel = 'buyer_pass' WHERE id = (result->>'id')::uuid RETURNING * INTO r;
    PERFORM set_config('valuon.setting_delivery_channel', '', true);

    INSERT INTO public.buyer_pass_issues VALUES (r.id, p_binding, p_draft, p_digest);
    UPDATE public.buyer_passes SET state = 'consumed', receipt = r.id, token_hash = NULL WHERE id = v.id;
  END IF;

  RETURN jsonb_build_object(
    'id', r.id,
    'receipt_number', r.receipt_number,
    'location_id', r.location_id,
    'location_name', r.location_name,
    'location_receipt_code', r.location_receipt_code,
    'issued_by_name', r.issued_by_name,
    'issued_by_role', r.issued_by_role,
    'status', r.status,
    'sig_version', r.sig_version,
    'net_total', r.net_total,
    'vat_amount', r.vat_amount,
    'gross_total', r.gross_total,
    'currency', r.currency,
    'pos_serial', r.pos_serial,
    'short_code', r.short_code,
    'fiscal_hash', r.fiscal_hash,
    'warranty_terms', r.warranty_terms,
    'delivery_channel', 'buyer_pass',
    'idempotent_replay', result IS NULL
  );
END;
$$;

REVOKE ALL ON FUNCTION public.issue_buyer_pass_receipt(uuid, uuid, uuid, text, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.issue_buyer_pass_receipt(uuid, uuid, uuid, text, jsonb) TO service_role;


-- 7d. get_shop_email_quota (allow active staff of shop)
CREATE OR REPLACE FUNCTION public.get_shop_email_quota(p_shop_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_today date := (now() AT TIME ZONE 'UTC')::date;
  v_limit integer := 30;
  v_used integer := 0;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'UNAUTHENTICATED';
  END IF;

  IF NOT public.user_can_access_shop(p_shop_id, v_uid, ARRAY['owner', 'manager', 'cashier']) THEN
    RAISE EXCEPTION 'SHOP_NOT_FOUND_OR_FORBIDDEN';
  END IF;

  SELECT COALESCE(s.daily_email_limit, 30) INTO v_limit
  FROM public.shops s WHERE s.id = p_shop_id;

  SELECT COALESCE(sent_count, 0) INTO v_used
  FROM public.shop_email_daily_usage
  WHERE shop_id = p_shop_id AND usage_date = v_today;

  RETURN jsonb_build_object(
    'used', COALESCE(v_used, 0),
    'limit', COALESCE(v_limit, 30),
    'remaining', GREATEST(0, COALESCE(v_limit, 30) - COALESCE(v_used, 0))
  );
END;
$$;

REVOKE ALL ON FUNCTION public.get_shop_email_quota(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_shop_email_quota(uuid) TO authenticated, service_role;


-- 7e. change_receipt_lifecycle (allow owner + manager of location, block cashier, log actor_name/role)
CREATE OR REPLACE FUNCTION public.change_receipt_lifecycle(
  p_receipt_id uuid,
  p_action text,
  p_reason text,
  p_items jsonb DEFAULT NULL,
  p_pass_binding uuid DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_reason text := btrim(coalesce(p_reason, ''));
  v_now timestamptz := now();
  v_receipt record;
  v_actor record;
  v_req record;
  v_item record;
  v_already integer;
  v_remaining integer;
  v_line_delta numeric(12, 2);
  v_delta_total numeric(12, 2) := 0;
  v_new_refunded_amount numeric(12, 2);
  v_new_status text;
  v_still_active_count integer := 0;
  v_snapshot jsonb := '[]'::jsonb;
  v_total_items_count integer := 0;
  v_pass_verified boolean := false;
  v_all_pass_verified boolean := false;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'UNAUTHENTICATED';
  END IF;

  IF p_action NOT IN ('void', 'refund') THEN
    RAISE EXCEPTION 'INVALID_ACTION: expected void or refund';
  END IF;

  IF length(v_reason) < 1 OR length(v_reason) > 300 THEN
    RAISE EXCEPTION 'INVALID_REASON: reason must be between 1 and 300 characters';
  END IF;

  SELECT br.*
  INTO v_receipt
  FROM public.business_receipts br
  WHERE br.id = p_receipt_id
  FOR UPDATE OF br;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'RECEIPT_NOT_FOUND_OR_FORBIDDEN';
  END IF;

  IF NOT (
    public.is_shop_owner(v_receipt.shop_id, v_uid)
    OR public.user_can_access_location(v_receipt.shop_id, v_receipt.location_id, v_uid, ARRAY['manager'])
  ) THEN
    RAISE EXCEPTION 'RECEIPT_NOT_FOUND_OR_FORBIDDEN';
  END IF;

  SELECT actor_role, actor_name INTO v_actor
  FROM public.resolve_shop_actor_info(v_receipt.shop_id, v_uid)
  LIMIT 1;

  IF v_receipt.lifecycle_status IN ('voided', 'refunded') THEN
    RAISE EXCEPTION 'RECEIPT_ALREADY_CLOSED';
  END IF;

  IF p_pass_binding IS NOT NULL THEN
    UPDATE public.refund_pass_verifications
       SET consumed_at = clock_timestamp()
     WHERE binding = p_pass_binding
       AND receipt_id = p_receipt_id
       AND shop_id = v_receipt.shop_id
       AND actor_id = v_uid
       AND consumed_at IS NULL
       AND expires_at > clock_timestamp();
    IF NOT FOUND THEN
      RAISE EXCEPTION 'BUYER_PASS_INVALID_OR_EXPIRED';
    END IF;
    v_pass_verified := true;
  END IF;

  -- === BRANCH 1: VOID (only active and <= 24 hours) ===
  IF p_action = 'void' THEN
    IF v_receipt.lifecycle_status <> 'active' THEN
      RAISE EXCEPTION 'VOID_NOT_ALLOWED_AFTER_PARTIAL_REFUND';
    END IF;

    IF v_now > v_receipt.created_at + interval '24 hours' THEN
      RAISE EXCEPTION 'VOID_WINDOW_EXPIRED';
    END IF;

    UPDATE public.business_receipts
    SET lifecycle_status = 'voided',
        status_changed_at = v_now,
        status_reason = v_reason,
        refunded_amount = 0,
        refund_pass_verified = v_pass_verified
    WHERE id = p_receipt_id;

    INSERT INTO public.receipt_events (
      receipt_id, event_type, actor_id, actor_name, actor_role, reason, amount_delta, items_snapshot, pass_verified, created_at
    ) VALUES (
      p_receipt_id, 'voided', v_uid, COALESCE(v_actor.actor_name, 'Owner'), COALESCE(v_actor.actor_role, 'owner'),
      v_reason, 0, NULL, v_pass_verified, v_now
    );

    RETURN jsonb_build_object(
      'receipt_id', p_receipt_id,
      'lifecycle_status', 'voided',
      'refunded_amount', 0,
      'status_changed_at', v_now,
      'buyer_pass_verified', v_pass_verified
    );
  END IF;

  -- === BRANCH 2: FULL OR PARTIAL REFUND ===
  SELECT count(*) INTO v_total_items_count
  FROM public.receipt_items
  WHERE receipt_id = p_receipt_id;

  IF p_items IS NULL THEN
    FOR v_item IN
      SELECT *
      FROM public.receipt_items
      WHERE receipt_id = p_receipt_id
      ORDER BY sort_order, id
      FOR UPDATE
    LOOP
      v_already := coalesce(v_item.refunded_qty, 0);
      v_remaining := v_item.qty - v_already;
      IF v_remaining <= 0 THEN
        CONTINUE;
      END IF;

      v_line_delta := greatest(0, v_item.gross_total - round(v_item.gross_total * v_already / v_item.qty, 2));
      v_delta_total := v_delta_total + v_line_delta;

      UPDATE public.receipt_items
      SET refunded_qty = v_item.qty
      WHERE id = v_item.id;

      v_snapshot := v_snapshot || jsonb_build_array(jsonb_build_object(
        'item_id', v_item.id,
        'item_name', v_item.item_name,
        'qty', v_remaining,
        'amount_delta', v_line_delta
      ));
    END LOOP;

    v_new_status := 'refunded';
    v_new_refunded_amount := v_receipt.gross_total;
    IF v_total_items_count = 0 THEN
      v_delta_total := greatest(0, v_receipt.gross_total - coalesce(v_receipt.refunded_amount, 0));
    END IF;
  ELSE
    IF jsonb_typeof(p_items) <> 'array' OR jsonb_array_length(p_items) = 0 THEN
      RAISE EXCEPTION 'INVALID_ITEMS: at least one item must be selected for refund';
    END IF;

    FOR v_req IN
      SELECT
        (elem->>'item_id')::uuid AS item_id,
        sum((elem->>'qty')::integer) AS req_qty,
        min((elem->>'qty')::integer) AS min_qty
      FROM jsonb_array_elements(p_items) AS elem
      GROUP BY (elem->>'item_id')::uuid
    LOOP
      IF v_req.item_id IS NULL OR v_req.min_qty IS NULL OR v_req.min_qty <= 0 THEN
        RAISE EXCEPTION 'INVALID_REFUND_QTY';
      END IF;

      SELECT *
      INTO v_item
      FROM public.receipt_items
      WHERE id = v_req.item_id
        AND receipt_id = p_receipt_id
      FOR UPDATE;

      IF NOT FOUND THEN
        RAISE EXCEPTION 'RECEIPT_ITEM_NOT_FOUND';
      END IF;

      v_already := coalesce(v_item.refunded_qty, 0);
      v_remaining := v_item.qty - v_already;

      IF v_req.req_qty > v_remaining THEN
        RAISE EXCEPTION 'INVALID_REFUND_QTY: exceeds remaining quantity';
      END IF;

      v_line_delta := greatest(
        0,
        round(v_item.gross_total * (v_already + v_req.req_qty) / v_item.qty, 2)
          - round(v_item.gross_total * v_already / v_item.qty, 2)
      );

      v_delta_total := v_delta_total + v_line_delta;

      UPDATE public.receipt_items
      SET refunded_qty = v_already + v_req.req_qty
      WHERE id = v_item.id;

      v_snapshot := v_snapshot || jsonb_build_array(jsonb_build_object(
        'item_id', v_item.id,
        'item_name', v_item.item_name,
        'qty', v_req.req_qty,
        'amount_delta', v_line_delta
      ));
    END LOOP;

    SELECT count(*) INTO v_still_active_count
    FROM public.receipt_items
    WHERE receipt_id = p_receipt_id
      AND coalesce(refunded_qty, 0) < qty;

    IF v_still_active_count = 0 THEN
      v_new_status := 'refunded';
      v_new_refunded_amount := v_receipt.gross_total;
    ELSE
      v_new_status := 'partially_refunded';
      v_new_refunded_amount := least(
        v_receipt.gross_total,
        coalesce(v_receipt.refunded_amount, 0) + v_delta_total
      );
    END IF;
  END IF;

  v_all_pass_verified := v_pass_verified
    AND NOT EXISTS (
      SELECT 1
        FROM public.receipt_events e
       WHERE e.receipt_id = p_receipt_id
         AND e.event_type IN ('partially_refunded', 'refunded', 'voided')
         AND coalesce(e.pass_verified, false) = false
    );

  UPDATE public.business_receipts
  SET lifecycle_status = v_new_status,
      status_changed_at = v_now,
      status_reason = v_reason,
      refunded_amount = v_new_refunded_amount,
      refund_pass_verified = v_all_pass_verified
  WHERE id = p_receipt_id;

  INSERT INTO public.receipt_events (
    receipt_id, event_type, actor_id, actor_name, actor_role, reason, amount_delta, items_snapshot, pass_verified, created_at
  ) VALUES (
    p_receipt_id, v_new_status, v_uid, COALESCE(v_actor.actor_name, 'Owner'), COALESCE(v_actor.actor_role, 'owner'),
    v_reason, v_delta_total, v_snapshot, v_pass_verified, v_now
  );

  RETURN jsonb_build_object(
    'receipt_id', p_receipt_id,
    'lifecycle_status', v_new_status,
    'refunded_amount', v_new_refunded_amount,
    'amount_delta', v_delta_total,
    'status_changed_at', v_now,
    'buyer_pass_verified', v_pass_verified
  );
END;
$$;

REVOKE ALL ON FUNCTION public.change_receipt_lifecycle(uuid, text, text, jsonb, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.change_receipt_lifecycle(uuid, text, text, jsonb, uuid) TO authenticated, service_role;


-- 7f. manual_refund_once (allow owner + manager of location, block cashier)
CREATE OR REPLACE FUNCTION public.manual_refund_once(
  p_receipt_id uuid,
  p_reason text,
  p_items jsonb,
  p_operation_id uuid,
  p_pass_binding uuid DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
  previous public.manual_refund_requests%rowtype;
  response jsonb;
  v_shop_id uuid;
  v_location_id uuid;
  v_customer_user_id uuid;
  v_require_pass boolean;
  v_uid uuid := auth.uid();
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'UNAUTHENTICATED';
  END IF;

  SELECT b.shop_id, b.location_id, b.customer_user_id, coalesce(s.require_pass_for_refund, false)
    INTO v_shop_id, v_location_id, v_customer_user_id, v_require_pass
    FROM public.business_receipts b
    JOIN public.shops s ON s.id = b.shop_id
   WHERE b.id = p_receipt_id
   FOR UPDATE OF b;

  IF NOT FOUND OR NOT (
    public.is_shop_owner(v_shop_id, v_uid)
    OR public.user_can_access_location(v_shop_id, v_location_id, v_uid, ARRAY['manager'])
  ) THEN
    RAISE EXCEPTION 'RECEIPT_NOT_FOUND_OR_FORBIDDEN';
  END IF;

  SELECT * INTO previous FROM public.manual_refund_requests
   WHERE receipt_id = p_receipt_id AND operation_id = p_operation_id;
  IF FOUND THEN
    IF previous.items IS DISTINCT FROM p_items THEN RAISE EXCEPTION 'REFUND_REQUEST_CHANGED'; END IF;
    RETURN previous.result || '{"idempotent_replay":true}'::jsonb;
  END IF;

  IF p_operation_id IS NULL OR jsonb_typeof(p_items) IS DISTINCT FROM 'array'
     OR jsonb_array_length(p_items) = 0 THEN
    RAISE EXCEPTION 'INVALID_REFUND_REQUEST';
  END IF;

  IF EXISTS (
    SELECT 1 FROM jsonb_to_recordset(p_items) AS req(item_id uuid, expected_qty integer)
    LEFT JOIN public.receipt_items i ON i.id = req.item_id AND i.receipt_id = p_receipt_id
    WHERE i.id IS NULL OR req.expected_qty IS DISTINCT FROM coalesce(i.refunded_qty, 0)
  ) THEN
    RAISE EXCEPTION 'REFUND_STATE_CHANGED';
  END IF;

  IF p_pass_binding IS NULL AND v_require_pass AND v_customer_user_id IS NOT NULL THEN
    RAISE EXCEPTION 'BUYER_PASS_REQUIRED';
  END IF;

  response := public.change_receipt_lifecycle(p_receipt_id, 'refund', p_reason, p_items, p_pass_binding);

  INSERT INTO public.manual_refund_requests (receipt_id, operation_id, items, result)
    VALUES (p_receipt_id, p_operation_id, p_items, response);
  RETURN response;
END;
$$;

REVOKE ALL ON FUNCTION public.manual_refund_once(uuid, text, jsonb, uuid, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.manual_refund_once(uuid, text, jsonb, uuid, uuid) TO authenticated, service_role;


-- 7g. search_shop_receipt_ids (add p_location_id and p_issued_by filters + search code/issuer)
DROP FUNCTION IF EXISTS public.search_shop_receipt_ids(
  uuid, text, text, timestamptz, timestamptz, text, uuid, integer, integer
);

CREATE OR REPLACE FUNCTION public.search_shop_receipt_ids(
  p_shop_id uuid,
  p_status_filter text DEFAULT 'all',
  p_search text DEFAULT NULL,
  p_date_from timestamptz DEFAULT NULL,
  p_date_to timestamptz DEFAULT NULL,
  p_payment_method text DEFAULT NULL,
  p_pos_terminal_id uuid DEFAULT NULL,
  p_limit integer DEFAULT 50,
  p_offset integer DEFAULT 0,
  p_location_id uuid DEFAULT NULL,
  p_issued_by uuid DEFAULT NULL
)
RETURNS TABLE(receipt_id uuid, total_count bigint)
LANGUAGE plpgsql
STABLE
SET search_path TO 'public', 'extensions'
AS $$
DECLARE
  v_search text := btrim(COALESCE(p_search, ''));
  v_pattern text;
  v_phone_digits text;
  v_phone_pattern text;
  v_rcp_str text;
  v_rcp_num bigint := NULL;
  v_status text := lower(btrim(COALESCE(p_status_filter, 'all')));
  v_pay text := lower(btrim(COALESCE(p_payment_method, '')));
  v_limit int := LEAST(GREATEST(COALESCE(p_limit, 50), 1), 1000);
  v_offset int := GREATEST(COALESCE(p_offset, 0), 0);
BEGIN
  IF v_search <> '' THEN
    v_pattern := '%' || regexp_replace(v_search, '([%_\\])', '\\\1', 'g') || '%';
    v_phone_digits := regexp_replace(v_search, '\D', '', 'g');
    IF length(v_phone_digits) >= 3 THEN
      v_phone_pattern := '%' || v_phone_digits || '%';
    END IF;
    v_rcp_str := btrim(regexp_replace(v_search, '^#?(?:rcp-?)?', '', 'i'));
    IF v_rcp_str ~ '^\d{1,15}$' THEN
      v_rcp_num := v_rcp_str::bigint;
    END IF;
  END IF;

  RETURN QUERY
  WITH matched AS (
    SELECT br.id, br.created_at
    FROM public.business_receipts br
    WHERE br.shop_id = p_shop_id
      AND (p_location_id IS NULL OR br.location_id = p_location_id)
      AND (p_issued_by IS NULL OR br.issued_by_user_id = p_issued_by)
      AND (
        v_status = 'all'
        OR (v_status = 'active' AND (br.lifecycle_status = 'active' OR br.lifecycle_status IS NULL))
        OR (v_status = 'closed' AND br.lifecycle_status IN ('partially_refunded', 'refunded', 'voided'))
      )
      AND (p_date_from IS NULL OR br.purchase_date >= p_date_from)
      AND (p_date_to IS NULL OR br.purchase_date <= p_date_to)
      AND (
        v_pay = ''
        OR (v_pay = 'bank_transfer' AND lower(COALESCE(br.payment_method, '')) IN ('bank_transfer', 'transfer'))
        OR (v_pay <> 'bank_transfer' AND lower(COALESCE(br.payment_method, '')) = v_pay)
      )
      AND (p_pos_terminal_id IS NULL OR br.pos_terminal_id = p_pos_terminal_id)
      AND (
        v_search = ''
        OR br.customer_email ILIKE v_pattern ESCAPE '\'
        OR br.customer_phone ILIKE v_pattern ESCAPE '\'
        OR (v_phone_pattern IS NOT NULL AND br.customer_phone ILIKE v_phone_pattern ESCAPE '\')
        OR br.pos_serial ILIKE v_pattern ESCAPE '\'
        OR br.status_reason ILIKE v_pattern ESCAPE '\'
        OR br.location_receipt_code ILIKE v_pattern ESCAPE '\'
        OR br.location_name ILIKE v_pattern ESCAPE '\'
        OR br.issued_by_name ILIKE v_pattern ESCAPE '\'
        OR (v_rcp_num IS NOT NULL AND br.receipt_number = v_rcp_num)
        OR EXISTS (
          SELECT 1
          FROM public.receipt_items ri
          WHERE ri.receipt_id = br.id
            AND (
              ri.item_name ILIKE v_pattern ESCAPE '\'
              OR ri.serial_number ILIKE v_pattern ESCAPE '\'
            )
        )
      )
  )
  SELECT m.id AS receipt_id, COUNT(*) OVER() AS total_count
  FROM matched m
  ORDER BY m.created_at DESC, m.id DESC
  LIMIT v_limit
  OFFSET v_offset;
END;
$$;

REVOKE ALL ON FUNCTION public.search_shop_receipt_ids(
  uuid, text, text, timestamptz, timestamptz, text, uuid, integer, integer, uuid, uuid
) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.search_shop_receipt_ids(
  uuid, text, text, timestamptz, timestamptz, text, uuid, integer, integer, uuid, uuid
) TO authenticated, service_role;


-- 7h. get_shop_analytics_at (RBAC guard for owner/manager + location & staff breakdowns)
DROP FUNCTION IF EXISTS public.get_shop_analytics_at(uuid, text, text, integer);

CREATE OR REPLACE FUNCTION public.get_shop_analytics_at(
  p_shop_id uuid,
  p_period text,
  p_tz text,
  p_offset integer,
  p_location_id uuid DEFAULT NULL,
  p_issued_by uuid DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SET search_path TO 'public'
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_role text;
  v_allowed_locs uuid[];
  v_tz text := COALESCE(NULLIF(trim(p_tz), ''), 'UTC');
  v_now date;
  v_cur_start date;
  v_cur_end date;
  v_prev_start date;
  v_prev_end date;
  v_is_year boolean := (p_period = 'year');

  v_total_count bigint := 0;
  v_active_filter_count bigint := 0;
  v_closed_filter_count bigint := 0;
  v_pending_count bigint := 0;
  v_revenue_count bigint := 0;
  v_total_revenue numeric := 0;
  v_prev_count bigint := 0;
  v_prev_total numeric := 0;
  v_prev_buckets jsonb;
  v_buckets jsonb := '{}'::jsonb;

  v_period_count bigint := 0;
  v_gross_issued numeric := 0;
  v_refunded_total numeric := 0;
  v_refunded_count bigint := 0;
  v_refund_buckets jsonb;
  v_prev_refund_buckets jsonb;
  v_top_items jsonb := '[]'::jsonb;
  v_payments jsonb := '[]'::jsonb;
  v_registers jsonb := '[]'::jsonb;
  v_locations jsonb := '[]'::jsonb;
  v_staff jsonb := '[]'::jsonb;
BEGIN
  -- Explicit role check: only owner and manager may query analytics (cashiers are blocked)
  IF v_uid IS NOT NULL THEN
    v_role := public.get_shop_member_role(p_shop_id, v_uid);
    IF v_role IS NULL OR v_role NOT IN ('owner', 'manager') THEN
      RAISE EXCEPTION 'ANALYTICS_FORBIDDEN' USING ERRCODE = '42501';
    END IF;
    v_allowed_locs := public.get_user_shop_location_ids(p_shop_id, v_uid);
    IF p_location_id IS NOT NULL AND v_allowed_locs IS NOT NULL AND NOT (p_location_id = ANY(v_allowed_locs)) THEN
      RAISE EXCEPTION 'LOCATION_FORBIDDEN' USING ERRCODE = '42501';
    END IF;
  END IF;

  BEGIN
    v_now := (now() AT TIME ZONE v_tz)::date;
  EXCEPTION WHEN OTHERS THEN
    v_tz := 'UTC';
    v_now := (now() AT TIME ZONE 'UTC')::date;
  END;

  IF p_offset IS NULL OR p_offset > 0 OR p_period NOT IN ('week', 'month', 'year') THEN
    RAISE EXCEPTION 'Invalid period';
  END IF;

  v_now := (date_trunc(p_period, v_now::timestamp) + CASE p_period
    WHEN 'week' THEN make_interval(weeks => p_offset)
    WHEN 'month' THEN make_interval(months => p_offset)
    ELSE make_interval(years => p_offset) END)::date;

  IF p_period = 'year' THEN
    v_cur_start := date_trunc('year', v_now)::date;
    v_cur_end := (v_cur_start + interval '1 year - 1 day')::date;
    v_prev_start := (v_cur_start - interval '1 year')::date;
    v_prev_end := (v_cur_start - interval '1 day')::date;
  ELSIF p_period = 'month' THEN
    v_cur_start := date_trunc('month', v_now)::date;
    v_cur_end := (v_cur_start + interval '1 month - 1 day')::date;
    v_prev_start := (v_cur_start - interval '1 month')::date;
    v_prev_end := (v_cur_start - interval '1 day')::date;
  ELSE
    v_cur_start := date_trunc('week', v_now)::date;
    v_cur_end := (v_cur_start + 6);
    v_prev_start := (v_cur_start - 7);
    v_prev_end := (v_cur_start - 1);
  END IF;

  SELECT
    count(*),
    count(*) FILTER (WHERE COALESCE(lifecycle_status, 'active') = 'active'),
    count(*) FILTER (WHERE COALESCE(lifecycle_status, 'active') IN ('partially_refunded', 'refunded', 'voided')),
    count(*) FILTER (WHERE COALESCE(lifecycle_status, 'active') NOT IN ('refunded', 'voided') AND status = 'pending'),
    count(*) FILTER (WHERE COALESCE(lifecycle_status, 'active') NOT IN ('refunded', 'voided')),
    COALESCE(ROUND(SUM(
      CASE
        WHEN COALESCE(lifecycle_status, 'active') NOT IN ('refunded', 'voided')
        THEN GREATEST(0, COALESCE(gross_total, 0) - COALESCE(refunded_amount, 0))
        ELSE 0
      END
    )::numeric, 2), 0)
  INTO
    v_total_count,
    v_active_filter_count,
    v_closed_filter_count,
    v_pending_count,
    v_revenue_count,
    v_total_revenue
  FROM public.business_receipts
  WHERE shop_id = p_shop_id
    AND (p_location_id IS NULL OR location_id = p_location_id)
    AND (v_allowed_locs IS NULL OR location_id = ANY(v_allowed_locs))
    AND (p_issued_by IS NULL OR issued_by_user_id = p_issued_by);

  SELECT COALESCE(
    jsonb_object_agg(bucket_key, jsonb_build_object('count', cnt, 'total', tot)),
    '{}'::jsonb
  )
  INTO v_buckets
  FROM (
    SELECT
      CASE
        WHEN v_is_year THEN to_char((purchase_date AT TIME ZONE v_tz), 'YYYY-MM')
        ELSE to_char((purchase_date AT TIME ZONE v_tz), 'YYYY-MM-DD')
      END AS bucket_key,
      count(*)::int AS cnt,
      ROUND(SUM(GREATEST(0, COALESCE(gross_total, 0) - COALESCE(refunded_amount, 0)))::numeric, 2) AS tot
    FROM public.business_receipts
    WHERE shop_id = p_shop_id
      AND (p_location_id IS NULL OR location_id = p_location_id)
      AND (v_allowed_locs IS NULL OR location_id = ANY(v_allowed_locs))
      AND (p_issued_by IS NULL OR issued_by_user_id = p_issued_by)
      AND purchase_date >= ((v_cur_start - 1)::timestamp AT TIME ZONE 'UTC')
      AND purchase_date < ((v_cur_end + 2)::timestamp AT TIME ZONE 'UTC')
      AND COALESCE(lifecycle_status, 'active') NOT IN ('refunded', 'voided')
      AND (purchase_date AT TIME ZONE v_tz)::date BETWEEN v_cur_start AND v_cur_end
    GROUP BY 1
  ) sub;

  SELECT COALESCE(
    jsonb_object_agg(bucket_key, jsonb_build_object('count', cnt, 'total', tot)),
    '{}'::jsonb
  ), COALESCE(sum(cnt), 0), COALESCE(sum(tot), 0)
  INTO v_prev_buckets, v_prev_count, v_prev_total
  FROM (
    SELECT
      CASE
        WHEN v_is_year THEN to_char((purchase_date AT TIME ZONE v_tz), 'YYYY-MM')
        ELSE to_char((purchase_date AT TIME ZONE v_tz), 'YYYY-MM-DD')
      END AS bucket_key,
      count(*)::int AS cnt,
      ROUND(SUM(GREATEST(0, COALESCE(gross_total, 0) - COALESCE(refunded_amount, 0)))::numeric, 2) AS tot
    FROM public.business_receipts
    WHERE shop_id = p_shop_id
      AND (p_location_id IS NULL OR location_id = p_location_id)
      AND (v_allowed_locs IS NULL OR location_id = ANY(v_allowed_locs))
      AND (p_issued_by IS NULL OR issued_by_user_id = p_issued_by)
      AND purchase_date >= ((v_prev_start - 1)::timestamp AT TIME ZONE 'UTC')
      AND purchase_date < ((v_prev_end + 2)::timestamp AT TIME ZONE 'UTC')
      AND COALESCE(lifecycle_status, 'active') NOT IN ('refunded', 'voided')
      AND (purchase_date AT TIME ZONE v_tz)::date BETWEEN v_prev_start AND v_prev_end
    GROUP BY 1
  ) sub;

  SELECT
    count(*),
    COALESCE(SUM(gross_total), 0)
  INTO v_period_count, v_gross_issued
  FROM public.business_receipts
  WHERE shop_id = p_shop_id
    AND (p_location_id IS NULL OR location_id = p_location_id)
    AND (v_allowed_locs IS NULL OR location_id = ANY(v_allowed_locs))
    AND (p_issued_by IS NULL OR issued_by_user_id = p_issued_by)
    AND purchase_date >= ((v_cur_start - 1)::timestamp AT TIME ZONE 'UTC')
    AND purchase_date < ((v_cur_end + 2)::timestamp AT TIME ZONE 'UTC')
    AND (purchase_date AT TIME ZONE v_tz)::date BETWEEN v_cur_start AND v_cur_end;

  WITH events AS MATERIALIZED (
    SELECT e.receipt_id, e.event_type, e.amount_delta, br.gross_total,
           (e.created_at AT TIME ZONE v_tz)::date AS event_day
    FROM public.business_receipts br
    JOIN public.receipt_events e ON e.receipt_id = br.id
    WHERE br.shop_id = p_shop_id
      AND (p_location_id IS NULL OR br.location_id = p_location_id)
      AND (v_allowed_locs IS NULL OR br.location_id = ANY(v_allowed_locs))
      AND (p_issued_by IS NULL OR br.issued_by_user_id = p_issued_by)
      AND e.created_at >= ((v_prev_start - 1)::timestamp AT TIME ZONE 'UTC')
      AND e.created_at < ((v_cur_end + 2)::timestamp AT TIME ZONE 'UTC')
      AND (e.created_at AT TIME ZONE v_tz)::date BETWEEN v_prev_start AND v_cur_end
  ), refunds_by_bucket AS (
    SELECT event_day >= v_cur_start AS current_period,
           CASE WHEN v_is_year THEN to_char(event_day, 'YYYY-MM')
                ELSE to_char(event_day, 'YYYY-MM-DD') END AS bucket_key,
           SUM(amount_delta) AS total
    FROM events
    WHERE event_type IN ('refunded', 'partially_refunded')
    GROUP BY 1, 2
  ), period_adjustments AS (
    SELECT COALESCE(SUM(CASE WHEN event_type = 'voided' THEN gross_total ELSE amount_delta END), 0) AS total,
           COUNT(DISTINCT receipt_id) FILTER (WHERE event_type = 'voided' OR amount_delta > 0) AS receipt_count
    FROM events
    WHERE event_day >= v_cur_start
  )
  SELECT
    COALESCE(jsonb_object_agg(bucket_key, refunds_by_bucket.total) FILTER (WHERE current_period), '{}'::jsonb),
    COALESCE(jsonb_object_agg(bucket_key, refunds_by_bucket.total) FILTER (WHERE NOT current_period), '{}'::jsonb),
    period_adjustments.total,
    period_adjustments.receipt_count
  INTO v_refund_buckets, v_prev_refund_buckets, v_refunded_total, v_refunded_count
  FROM period_adjustments LEFT JOIN refunds_by_bucket ON true
  GROUP BY period_adjustments.total, period_adjustments.receipt_count;

  SELECT COALESCE(
    jsonb_agg(
      jsonb_build_object('name', item_label, 'qty', total_qty, 'revenue', total_rev, 'is_service', is_service)
      ORDER BY total_rev DESC, total_qty DESC
    ),
    '[]'::jsonb
  )
  INTO v_top_items
  FROM (
    SELECT
      MIN(btrim(ri.item_name)) AS item_label,
      SUM(GREATEST(0, COALESCE(ri.qty, 1) - COALESCE(ri.refunded_qty, 0)))::int AS total_qty,
      ROUND(SUM(
        CASE
          WHEN COALESCE(ri.qty, 1) > 0 THEN
            GREATEST(0, COALESCE(ri.gross_total, 0) - ROUND(
              COALESCE(ri.gross_total, 0) * COALESCE(ri.refunded_qty, 0)::numeric / ri.qty, 2
            ))
          ELSE 0
        END
      )::numeric, 2) AS total_rev,
      BOOL_OR(ri.item_kind = 'service') AS is_service
    FROM public.receipt_items ri
    JOIN public.business_receipts br ON br.id = ri.receipt_id
    WHERE br.shop_id = p_shop_id
      AND (p_location_id IS NULL OR br.location_id = p_location_id)
      AND (v_allowed_locs IS NULL OR br.location_id = ANY(v_allowed_locs))
      AND (p_issued_by IS NULL OR br.issued_by_user_id = p_issued_by)
      AND br.purchase_date >= ((v_cur_start - 1)::timestamp AT TIME ZONE 'UTC')
      AND br.purchase_date < ((v_cur_end + 2)::timestamp AT TIME ZONE 'UTC')
      AND COALESCE(br.lifecycle_status, 'active') NOT IN ('refunded', 'voided')
      AND (br.purchase_date AT TIME ZONE v_tz)::date BETWEEN v_cur_start AND v_cur_end
      AND NULLIF(btrim(ri.item_name), '') IS NOT NULL
      AND GREATEST(0, COALESCE(ri.qty, 1) - COALESCE(ri.refunded_qty, 0)) > 0
    GROUP BY lower(btrim(ri.item_name))
    ORDER BY total_rev DESC, total_qty DESC
    LIMIT 5
  ) top_sub;

  SELECT COALESCE(
    jsonb_agg(jsonb_build_object('method', norm_method, 'revenue', rev, 'count', cnt) ORDER BY rev DESC),
    '[]'::jsonb
  )
  INTO v_payments
  FROM (
    SELECT
      CASE lower(btrim(COALESCE(payment_method, 'other')))
        WHEN 'card' THEN 'card'
        WHEN 'cash' THEN 'cash'
        WHEN 'online' THEN 'online'
        WHEN 'transfer' THEN 'transfer'
        WHEN 'bank_transfer' THEN 'transfer'
        ELSE 'other'
      END AS norm_method,
      ROUND(SUM(GREATEST(0, COALESCE(gross_total, 0) - COALESCE(refunded_amount, 0)))::numeric, 2) AS rev,
      count(*)::int AS cnt
    FROM public.business_receipts
    WHERE shop_id = p_shop_id
      AND (p_location_id IS NULL OR location_id = p_location_id)
      AND (v_allowed_locs IS NULL OR location_id = ANY(v_allowed_locs))
      AND (p_issued_by IS NULL OR issued_by_user_id = p_issued_by)
      AND purchase_date >= ((v_cur_start - 1)::timestamp AT TIME ZONE 'UTC')
      AND purchase_date < ((v_cur_end + 2)::timestamp AT TIME ZONE 'UTC')
      AND COALESCE(lifecycle_status, 'active') NOT IN ('refunded', 'voided')
      AND (purchase_date AT TIME ZONE v_tz)::date BETWEEN v_cur_start AND v_cur_end
      AND GREATEST(0, COALESCE(gross_total, 0) - COALESCE(refunded_amount, 0)) > 0
    GROUP BY 1
  ) pay_sub;

  SELECT COALESCE(
    jsonb_agg(jsonb_build_object('serial', reg_serial, 'revenue', rev, 'count', cnt) ORDER BY rev DESC),
    '[]'::jsonb
  )
  INTO v_registers
  FROM (
    SELECT
      COALESCE(NULLIF(btrim(pos_serial), ''), '') AS reg_serial,
      ROUND(SUM(GREATEST(0, COALESCE(gross_total, 0) - COALESCE(refunded_amount, 0)))::numeric, 2) AS rev,
      count(*)::int AS cnt
    FROM public.business_receipts
    WHERE shop_id = p_shop_id
      AND (p_location_id IS NULL OR location_id = p_location_id)
      AND (v_allowed_locs IS NULL OR location_id = ANY(v_allowed_locs))
      AND (p_issued_by IS NULL OR issued_by_user_id = p_issued_by)
      AND purchase_date >= ((v_cur_start - 1)::timestamp AT TIME ZONE 'UTC')
      AND purchase_date < ((v_cur_end + 2)::timestamp AT TIME ZONE 'UTC')
      AND COALESCE(lifecycle_status, 'active') NOT IN ('refunded', 'voided')
      AND (purchase_date AT TIME ZONE v_tz)::date BETWEEN v_cur_start AND v_cur_end
      AND GREATEST(0, COALESCE(gross_total, 0) - COALESCE(refunded_amount, 0)) > 0
    GROUP BY 1
    ORDER BY rev DESC
    LIMIT 6
  ) reg_sub;

  -- NEW: Location breakdown (for multi-location owners & managers)
  SELECT COALESCE(
    jsonb_agg(
      jsonb_build_object(
        'location_id', loc_id,
        'name', loc_name,
        'revenue', net_rev,
        'gross_issued', gross_rev,
        'count', active_cnt,
        'total_count', all_cnt,
        'avg_receipt', CASE WHEN active_cnt > 0 THEN ROUND(net_rev / active_cnt, 2) ELSE 0 END,
        'refunded_total', ref_total,
        'refunded_count', ref_cnt,
        'voided_count', void_cnt
      )
      ORDER BY net_rev DESC, all_cnt DESC
    ),
    '[]'::jsonb
  )
  INTO v_locations
  FROM (
    SELECT
      br.location_id AS loc_id,
      COALESCE(MAX(l.name), MAX(br.location_name), 'Main') AS loc_name,
      count(*)::int AS all_cnt,
      count(*) FILTER (WHERE COALESCE(br.lifecycle_status, 'active') NOT IN ('refunded', 'voided'))::int AS active_cnt,
      ROUND(COALESCE(SUM(
        CASE WHEN COALESCE(br.lifecycle_status, 'active') NOT IN ('refunded', 'voided')
          THEN GREATEST(0, COALESCE(br.gross_total, 0) - COALESCE(br.refunded_amount, 0))
          ELSE 0 END
      ), 0)::numeric, 2) AS net_rev,
      ROUND(COALESCE(SUM(br.gross_total), 0)::numeric, 2) AS gross_rev,
      ROUND(COALESCE(SUM(
        CASE WHEN br.lifecycle_status = 'voided' THEN COALESCE(br.gross_total, 0)
             ELSE COALESCE(br.refunded_amount, 0) END
      ), 0)::numeric, 2) AS ref_total,
      count(*) FILTER (WHERE br.lifecycle_status IN ('refunded', 'partially_refunded'))::int AS ref_cnt,
      count(*) FILTER (WHERE br.lifecycle_status = 'voided')::int AS void_cnt
    FROM public.business_receipts br
    LEFT JOIN public.shop_locations l ON l.id = br.location_id
    WHERE br.shop_id = p_shop_id
      AND (p_location_id IS NULL OR br.location_id = p_location_id)
      AND (v_allowed_locs IS NULL OR br.location_id = ANY(v_allowed_locs))
      AND (p_issued_by IS NULL OR br.issued_by_user_id = p_issued_by)
      AND br.purchase_date >= ((v_cur_start - 1)::timestamp AT TIME ZONE 'UTC')
      AND br.purchase_date < ((v_cur_end + 2)::timestamp AT TIME ZONE 'UTC')
      AND (br.purchase_date AT TIME ZONE v_tz)::date BETWEEN v_cur_start AND v_cur_end
    GROUP BY br.location_id
    ORDER BY net_rev DESC
    LIMIT 20
  ) loc_sub;

  -- NEW: Staff breakdown (who issued receipts, revenue, refund/void rate anti-fraud indicator)
  SELECT COALESCE(
    jsonb_agg(
      jsonb_build_object(
        'user_id', staff_uid,
        'name', staff_name,
        'role', staff_role,
        'revenue', net_rev,
        'gross_issued', gross_rev,
        'count', active_cnt,
        'total_count', all_cnt,
        'avg_receipt', CASE WHEN active_cnt > 0 THEN ROUND(net_rev / active_cnt, 2) ELSE 0 END,
        'refunded_total', ref_total,
        'refunded_count', ref_cnt,
        'voided_count', void_cnt,
        'refund_rate_pct', CASE WHEN all_cnt > 0 THEN ROUND(((ref_cnt + void_cnt)::numeric * 100.0) / all_cnt, 1) ELSE 0 END,
        'last_issued_at', last_ts
      )
      ORDER BY net_rev DESC, all_cnt DESC
    ),
    '[]'::jsonb
  )
  INTO v_staff
  FROM (
    SELECT
      br.issued_by_user_id AS staff_uid,
      COALESCE(MAX(m.display_name), MAX(br.issued_by_name), 'Owner') AS staff_name,
      COALESCE(MAX(m.role), MAX(br.issued_by_role), 'owner') AS staff_role,
      count(*)::int AS all_cnt,
      count(*) FILTER (WHERE COALESCE(br.lifecycle_status, 'active') NOT IN ('refunded', 'voided'))::int AS active_cnt,
      ROUND(COALESCE(SUM(
        CASE WHEN COALESCE(br.lifecycle_status, 'active') NOT IN ('refunded', 'voided')
          THEN GREATEST(0, COALESCE(br.gross_total, 0) - COALESCE(br.refunded_amount, 0))
          ELSE 0 END
      ), 0)::numeric, 2) AS net_rev,
      ROUND(COALESCE(SUM(br.gross_total), 0)::numeric, 2) AS gross_rev,
      ROUND(COALESCE(SUM(
        CASE WHEN br.lifecycle_status = 'voided' THEN COALESCE(br.gross_total, 0)
             ELSE COALESCE(br.refunded_amount, 0) END
      ), 0)::numeric, 2) AS ref_total,
      count(*) FILTER (WHERE br.lifecycle_status IN ('refunded', 'partially_refunded'))::int AS ref_cnt,
      count(*) FILTER (WHERE br.lifecycle_status = 'voided')::int AS void_cnt,
      MAX(br.created_at) AS last_ts
    FROM public.business_receipts br
    LEFT JOIN public.shop_members m ON m.shop_id = br.shop_id AND m.user_id = br.issued_by_user_id
    WHERE br.shop_id = p_shop_id
      AND (p_location_id IS NULL OR br.location_id = p_location_id)
      AND (v_allowed_locs IS NULL OR br.location_id = ANY(v_allowed_locs))
      AND (p_issued_by IS NULL OR br.issued_by_user_id = p_issued_by)
      AND br.purchase_date >= ((v_cur_start - 1)::timestamp AT TIME ZONE 'UTC')
      AND br.purchase_date < ((v_cur_end + 2)::timestamp AT TIME ZONE 'UTC')
      AND (br.purchase_date AT TIME ZONE v_tz)::date BETWEEN v_cur_start AND v_cur_end
    GROUP BY br.issued_by_user_id, COALESCE(br.issued_by_role, 'owner')
    ORDER BY net_rev DESC, all_cnt DESC
    LIMIT 30
  ) staff_sub;

  RETURN jsonb_build_object(
    'total_count', v_total_count,
    'active_filter_count', v_active_filter_count,
    'closed_filter_count', v_closed_filter_count,
    'pending_count', v_pending_count,
    'revenue_count', v_revenue_count,
    'total_revenue', v_total_revenue,
    'avg_receipt', CASE WHEN v_revenue_count > 0 THEN ROUND(v_total_revenue / v_revenue_count, 2) ELSE 0 END,
    'prev_count', v_prev_count,
    'prev_total', v_prev_total,
    'buckets', v_buckets,
    'prev_buckets', v_prev_buckets,
    'refund_buckets', v_refund_buckets,
    'prev_refund_buckets', v_prev_refund_buckets,
    'insights', jsonb_build_object(
      'period_count', v_period_count,
      'gross_issued', v_gross_issued,
      'refunded_total', v_refunded_total,
      'refunded_count', v_refunded_count,
      'top_items', v_top_items,
      'payments', v_payments,
      'registers', v_registers,
      'locations', v_locations,
      'staff', v_staff
    )
  );
END;
$$;

REVOKE ALL ON FUNCTION public.get_shop_analytics_at(uuid, text, text, integer, uuid, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_shop_analytics_at(uuid, text, text, integer, uuid, uuid) TO authenticated, service_role;

DROP FUNCTION IF EXISTS public.get_shop_analytics(uuid, text, text);

CREATE OR REPLACE FUNCTION public.get_shop_analytics(
  p_shop_id uuid,
  p_period text DEFAULT 'month',
  p_tz text DEFAULT 'UTC'
)
RETURNS jsonb
LANGUAGE sql
STABLE
SET search_path TO 'public'
AS $$
  SELECT public.get_shop_analytics_at(p_shop_id, p_period, p_tz, 0, NULL, NULL);
$$;

REVOKE ALL ON FUNCTION public.get_shop_analytics(uuid, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_shop_analytics(uuid, text, text) TO authenticated, service_role;


-- 7i. verify_get_receipt (include location_name & location_receipt_code, never staff PII)
CREATE OR REPLACE FUNCTION public.verify_get_receipt(
  p_fiscal_hash text DEFAULT NULL,
  p_short_code text DEFAULT NULL
)
RETURNS TABLE(found boolean, receipt jsonb, shop jsonb)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
  v_receipt public.business_receipts%rowtype;
  v_shop_name text;
  v_shop_tax_id text;
  v_shop_public_key text;
  v_shop_logo_path text;
  v_shop_warranty_terms text;
  v_items jsonb;
  v_refund_events jsonb;
BEGIN
  IF nullif(btrim(coalesce(p_fiscal_hash, '')), '') IS NOT NULL THEN
    SELECT * INTO v_receipt
    FROM public.business_receipts
    WHERE fiscal_hash = p_fiscal_hash
    LIMIT 1;
  ELSIF nullif(btrim(coalesce(p_short_code, '')), '') IS NOT NULL THEN
    SELECT * INTO v_receipt
    FROM public.business_receipts
    WHERE short_code = p_short_code
    LIMIT 1;
  END IF;

  IF NOT FOUND THEN
    RETURN QUERY SELECT false, NULL::jsonb, NULL::jsonb;
    RETURN;
  END IF;

  SELECT shop_name, tax_id, public_key, logo_path, warranty_terms
  INTO v_shop_name, v_shop_tax_id, v_shop_public_key, v_shop_logo_path, v_shop_warranty_terms
  FROM public.shops
  WHERE id = v_receipt.shop_id;

  SELECT coalesce(jsonb_agg(
    jsonb_build_object(
      'item_name', ri.item_name,
      'item_kind', coalesce(ri.item_kind, 'product'),
      'serial_number', ri.serial_number,
      'qty', ri.qty,
      'unit_price', ri.unit_price,
      'discount_rate', coalesce(ri.discount_rate, 0),
      'vat_rate', ri.vat_rate,
      'warranty_months', ri.warranty_months,
      'warranty_days', coalesce(ri.warranty_days, 0),
      'net_total', ri.net_total,
      'vat_amount', ri.vat_amount,
      'gross_total', ri.gross_total,
      'refunded_qty', coalesce(ri.refunded_qty, 0)
    ) ORDER BY ri.sort_order
  ), '[]'::jsonb)
  INTO v_items
  FROM public.receipt_items ri
  WHERE ri.receipt_id = v_receipt.id;

  SELECT coalesce(jsonb_agg(
    jsonb_build_object(
      'event_type', re.event_type,
      'amount_delta', coalesce(re.amount_delta, 0),
      'pass_verified', coalesce(re.pass_verified, false),
      'created_at', re.created_at
    ) ORDER BY re.created_at ASC, re.id ASC
  ), '[]'::jsonb)
  INTO v_refund_events
  FROM public.receipt_events re
  WHERE re.receipt_id = v_receipt.id
    AND re.event_type IN ('partially_refunded', 'refunded', 'voided');

  RETURN QUERY SELECT
    true,
    jsonb_build_object(
      'id', v_receipt.id,
      'sig_version', coalesce(v_receipt.sig_version, 1),
      'receipt_number', v_receipt.receipt_number,
      'location_name', v_receipt.location_name,
      'location_receipt_code', v_receipt.location_receipt_code,
      'tax_id', coalesce(v_receipt.tax_id, v_shop_tax_id),
      'address', v_receipt.address,
      'country', v_receipt.country,
      'purchase_date', v_receipt.purchase_date,
      'payment_method', v_receipt.payment_method,
      'pos_serial', v_receipt.pos_serial,
      'status', v_receipt.status,
      'lifecycle_status', coalesce(v_receipt.lifecycle_status, 'active'),
      'status_changed_at', v_receipt.status_changed_at,
      'status_reason', v_receipt.status_reason,
      'refunded_amount', coalesce(v_receipt.refunded_amount, 0),
      'refund_pass_verified', coalesce(v_receipt.refund_pass_verified, false),
      'refund_events', v_refund_events,
      'net_total', v_receipt.net_total,
      'vat_amount', v_receipt.vat_amount,
      'gross_total', v_receipt.gross_total,
      'currency', v_receipt.currency,
      'fiscal_hash', v_receipt.fiscal_hash,
      'short_code', v_receipt.short_code,
      'claim_token', v_receipt.claim_token,
      'claim_expires_at', v_receipt.claim_expires_at,
      'customer_user_id', v_receipt.customer_user_id,
      'customer_email', v_receipt.customer_email,
      'warranty_terms', v_receipt.warranty_terms,
      'items', v_items
    ),
    jsonb_build_object(
      'shop_name', v_shop_name,
      'tax_id', v_shop_tax_id,
      'public_key', v_shop_public_key,
      'logo_path', v_shop_logo_path,
      'warranty_terms', v_shop_warranty_terms
    );
END;
$$;

REVOKE ALL ON FUNCTION public.verify_get_receipt(text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.verify_get_receipt(text, text) TO service_role;


-- 7j. gdpr_prepare_account_deletion (cleanly detach staff memberships & revoke staff of closed shops)
CREATE OR REPLACE FUNCTION public.gdpr_prepare_account_deletion(p_user_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
  v_email text;
  v_phone text;
  v_phone_verified boolean := false;
  v_tg_chat_id bigint;
  v_tg_lang text := 'en';
  v_receipt_paths text[] := ARRAY[]::text[];
  v_shop_logo_paths text[] := ARRAY[]::text[];
  v_shop_action text := 'none';
  v_shop record;
  v_shop_receipt_count bigint;
  v_rec record;
  v_att jsonb;
  v_att_path text;
BEGIN
  PERFORM set_config('valuon.gdpr_erasure', 'on', true);

  SELECT NULLIF(btrim(email), '') INTO v_email FROM auth.users WHERE id = p_user_id;

  SELECT
    NULLIF(btrim(phone), ''),
    COALESCE(phone_verified, false),
    telegram_chat_id,
    COALESCE(NULLIF(btrim(telegram_lang), ''), 'en')
  INTO v_phone, v_phone_verified, v_tg_chat_id, v_tg_lang
  FROM public.profiles
  WHERE id = p_user_id;

  v_phone_verified := COALESCE(v_phone_verified, false);
  v_tg_lang := COALESCE(v_tg_lang, 'en');

  FOR v_rec IN
    SELECT file_path, attachments FROM public.receipts WHERE user_id = p_user_id
  LOOP
    IF v_rec.file_path IS NOT NULL AND btrim(v_rec.file_path) <> '' THEN
      v_receipt_paths := array_append(v_receipt_paths, btrim(v_rec.file_path));
    END IF;
    IF jsonb_typeof(v_rec.attachments) = 'array' THEN
      FOR v_att IN SELECT value FROM jsonb_array_elements(v_rec.attachments)
      LOOP
        v_att_path := COALESCE(NULLIF(btrim(v_att->>'path'), ''), NULLIF(btrim(v_att->>'file_path'), ''));
        IF v_att_path IS NOT NULL THEN
          v_receipt_paths := array_append(v_receipt_paths, v_att_path);
        END IF;
      END LOOP;
    END IF;
  END LOOP;

  -- Detach user from any shop where they are a staff member (without touching those shops)
  DELETE FROM public.shop_members WHERE user_id = p_user_id;

  -- Anonymize staff issuer reference on receipts they issued
  UPDATE public.business_receipts
  SET issued_by_user_id = NULL,
      issued_by_name = 'Former staff'
  WHERE issued_by_user_id = p_user_id;

  -- Handle shops owned by this user
  FOR v_shop IN
    SELECT id, logo_path FROM public.shops WHERE owner_id = p_user_id
  LOOP
    -- Immediately revoke/remove all staff and pending invites for this shop
    DELETE FROM public.shop_invites WHERE shop_id = v_shop.id;
    DELETE FROM public.shop_members WHERE shop_id = v_shop.id;

    SELECT count(*) INTO v_shop_receipt_count
    FROM public.business_receipts WHERE shop_id = v_shop.id;

    IF v_shop_receipt_count = 0 THEN
      UPDATE public.receipts SET shop_id = NULL WHERE shop_id = v_shop.id;
      DELETE FROM public.shops WHERE id = v_shop.id;

      IF v_shop.logo_path IS NOT NULL AND btrim(v_shop.logo_path) <> '' THEN
        v_shop_logo_paths := array_append(v_shop_logo_paths, btrim(v_shop.logo_path));
      END IF;
      v_shop_action := 'deleted';
    ELSE
      DELETE FROM public.shop_products WHERE shop_id = v_shop.id;
      UPDATE public.pos_terminals SET is_active = false WHERE shop_id = v_shop.id;
      UPDATE public.shops
      SET owner_id = NULL, private_key = NULL, contact_email = NULL, contact_phone = NULL
      WHERE id = v_shop.id;
      v_shop_action := 'anonymized';
    END IF;
  END LOOP;

  UPDATE public.receipt_events SET actor_id = NULL WHERE actor_id = p_user_id;

  UPDATE public.business_receipts
  SET
    customer_user_id = NULL,
    customer_email = NULL,
    customer_phone = NULL,
    claim_token = NULL,
    claim_expires_at = NULL
  WHERE customer_user_id = p_user_id
     OR (
       customer_user_id IS NULL
       AND (
         (v_email IS NOT NULL AND lower(btrim(customer_email)) = lower(v_email))
         OR (v_phone_verified IS TRUE AND v_phone IS NOT NULL AND customer_phone = v_phone)
       )
     );

  DELETE FROM public.telegram_login_tokens
  WHERE user_id = p_user_id
     OR (v_tg_chat_id IS NOT NULL AND telegram_chat_id = v_tg_chat_id);

  IF v_email IS NOT NULL THEN
    UPDATE public.notifications
    SET payload = payload - 'customer_email'
    WHERE type = 'receipt_claimed'
      AND payload ? 'customer_email'
      AND lower(btrim(payload->>'customer_email')) = lower(v_email);
  END IF;

  DELETE FROM public.items WHERE user_id = p_user_id;

  RETURN jsonb_build_object(
    'receipt_paths', to_jsonb(v_receipt_paths),
    'shop_logo_paths', to_jsonb(v_shop_logo_paths),
    'telegram_chat_id', v_tg_chat_id,
    'telegram_lang', v_tg_lang,
    'shop_action', v_shop_action
  );
END;
$$;

REVOKE ALL ON FUNCTION public.gdpr_prepare_account_deletion(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.gdpr_prepare_account_deletion(uuid) TO service_role;


-- ----------------------------------------------------------------------------
-- 8. NEW RPCs FOR BUSINESS CONTEXT, LOCATIONS, INVITES, MEMBERS & SHIFT SUMMARY
-- ----------------------------------------------------------------------------

-- 8a. get_my_business_context() — single source of truth for business.html
CREATE OR REPLACE FUNCTION public.get_my_business_context()
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_memberships jsonb := '[]'::jsonb;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'UNAUTHENTICATED';
  END IF;

  SELECT COALESCE(jsonb_agg(item ORDER BY is_owner DESC, shop_created_at ASC), '[]'::jsonb)
  INTO v_memberships
  FROM (
    SELECT
      (s.owner_id = v_uid) AS is_owner,
      s.created_at AS shop_created_at,
      jsonb_build_object(
        'shop', jsonb_build_object(
          'id', s.id,
          'owner_id', s.owner_id,
          'shop_name', s.shop_name,
          'tax_id', s.tax_id,
          'address', s.address,
          'country', s.country,
          'currency', s.currency,
          'default_vat_rate', s.default_vat_rate,
          'logo_path', s.logo_path,
          'public_key', s.public_key,
          'contact_email', s.contact_email,
          'contact_phone', s.contact_phone,
          'warranty_terms', s.warranty_terms,
          'require_pass_for_refund', s.require_pass_for_refund,
          'onboarding_state', s.onboarding_state,
          'plan', s.plan
        ),
        'role', CASE WHEN s.owner_id = v_uid THEN 'owner' ELSE m.role END,
        'display_name', COALESCE(m.display_name, 'Owner'),
        'all_locations', CASE WHEN s.owner_id = v_uid THEN true ELSE COALESCE(m.all_locations, false) END,
        'locations', COALESCE((
          SELECT jsonb_agg(
            jsonb_build_object(
              'id', l.id,
              'name', l.name,
              'address', l.address,
              'contact_phone', l.contact_phone,
              'contact_email', l.contact_email,
              'receipt_prefix', l.receipt_prefix,
              'is_default', l.is_default,
              'archived_at', l.archived_at
            )
            ORDER BY l.is_default DESC, l.created_at ASC
          )
          FROM public.shop_locations l
          WHERE l.shop_id = s.id
            AND l.archived_at IS NULL
            AND (
              s.owner_id = v_uid
              OR COALESCE(m.all_locations, false) IS TRUE
              OR EXISTS (
                SELECT 1 FROM public.shop_member_locations sml
                WHERE sml.member_id = m.id AND sml.location_id = l.id
              )
            )
        ), '[]'::jsonb)
      ) AS item
    FROM public.shops s
    LEFT JOIN public.shop_members m
      ON m.shop_id = s.id AND m.user_id = v_uid AND m.status = 'active'
    WHERE s.owner_id = v_uid OR m.id IS NOT NULL
  ) sub;

  RETURN jsonb_build_object(
    'user_id', v_uid,
    'memberships', v_memberships
  );
END;
$$;

REVOKE ALL ON FUNCTION public.get_my_business_context() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_my_business_context() TO authenticated, service_role;


-- 8b. get_my_shift_summary() — safe today-only summary for cashiers (and any staff)
CREATE OR REPLACE FUNCTION public.get_my_shift_summary(
  p_shop_id uuid,
  p_location_id uuid DEFAULT NULL,
  p_tz text DEFAULT 'UTC'
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_tz text := COALESCE(NULLIF(trim(p_tz), ''), 'UTC');
  v_today date;
  v_count bigint := 0;
  v_walkin_count bigint := 0;
  v_pass_count bigint := 0;
  v_card_total numeric := 0;
  v_cash_total numeric := 0;
  v_other_total numeric := 0;
  v_last_code text;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'UNAUTHENTICATED';
  END IF;

  IF NOT public.user_can_access_shop(p_shop_id, v_uid, ARRAY['owner', 'manager', 'cashier']) THEN
    RAISE EXCEPTION 'SHOP_NOT_FOUND_OR_FORBIDDEN';
  END IF;

  BEGIN
    v_today := (now() AT TIME ZONE v_tz)::date;
  EXCEPTION WHEN OTHERS THEN
    v_tz := 'UTC';
    v_today := (now() AT TIME ZONE 'UTC')::date;
  END;

  SELECT
    count(*),
    count(*) FILTER (WHERE br.claim_token IS NOT NULL AND br.delivery_channel IS DISTINCT FROM 'buyer_pass'),
    count(*) FILTER (WHERE br.delivery_channel = 'buyer_pass'),
    COALESCE(ROUND(SUM(CASE WHEN lower(COALESCE(br.payment_method, '')) = 'card' THEN br.gross_total ELSE 0 END)::numeric, 2), 0),
    COALESCE(ROUND(SUM(CASE WHEN lower(COALESCE(br.payment_method, '')) = 'cash' THEN br.gross_total ELSE 0 END)::numeric, 2), 0),
    COALESCE(ROUND(SUM(CASE WHEN lower(COALESCE(br.payment_method, '')) NOT IN ('card', 'cash') THEN br.gross_total ELSE 0 END)::numeric, 2), 0)
  INTO v_count, v_walkin_count, v_pass_count, v_card_total, v_cash_total, v_other_total
  FROM public.business_receipts br
  WHERE br.shop_id = p_shop_id
    AND br.issued_by_user_id = v_uid
    AND (p_location_id IS NULL OR br.location_id = p_location_id)
    AND br.created_at >= ((v_today - 1)::timestamp AT TIME ZONE 'UTC')
    AND (br.created_at AT TIME ZONE v_tz)::date = v_today
    AND COALESCE(br.lifecycle_status, 'active') <> 'voided';

  SELECT COALESCE(br.location_receipt_code, 'RCP-' || br.receipt_number::text)
  INTO v_last_code
  FROM public.business_receipts br
  WHERE br.shop_id = p_shop_id
    AND br.issued_by_user_id = v_uid
    AND (p_location_id IS NULL OR br.location_id = p_location_id)
    AND br.created_at >= ((v_today - 1)::timestamp AT TIME ZONE 'UTC')
    AND (br.created_at AT TIME ZONE v_tz)::date = v_today
  ORDER BY br.created_at DESC
  LIMIT 1;

  RETURN jsonb_build_object(
    'date', v_today,
    'receipts_count', v_count,
    'walkin_count', v_walkin_count,
    'pass_count', v_pass_count,
    'card_total', v_card_total,
    'cash_total', v_cash_total,
    'other_total', v_other_total,
    'last_receipt_code', v_last_code
  );
END;
$$;

REVOKE ALL ON FUNCTION public.get_my_shift_summary(uuid, uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_my_shift_summary(uuid, uuid, text) TO authenticated, service_role;


-- 8c. Location management RPCs (owner only, soft limit 10 active locations)
CREATE OR REPLACE FUNCTION public.create_shop_location(
  p_shop_id uuid,
  p_name text,
  p_address text,
  p_contact_phone text DEFAULT NULL,
  p_contact_email text DEFAULT NULL,
  p_receipt_prefix text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_name text := btrim(COALESCE(p_name, ''));
  v_address text := btrim(COALESCE(p_address, ''));
  v_phone text := nullif(btrim(COALESCE(p_contact_phone, '')), '');
  v_email text := nullif(lower(btrim(COALESCE(p_contact_email, ''))), '');
  v_prefix text := nullif(upper(btrim(COALESCE(p_receipt_prefix, ''))), '');
  v_active_count integer;
  v_loc public.shop_locations%rowtype;
  v_actor record;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'UNAUTHENTICATED'; END IF;
  IF NOT public.is_shop_owner(p_shop_id, v_uid) THEN RAISE EXCEPTION 'SHOP_NOT_FOUND_OR_FORBIDDEN'; END IF;

  IF char_length(v_name) < 1 OR char_length(v_name) > 120 THEN RAISE EXCEPTION 'INVALID_LOCATION_NAME'; END IF;
  IF char_length(v_address) < 1 OR char_length(v_address) > 300 THEN RAISE EXCEPTION 'INVALID_LOCATION_ADDRESS'; END IF;
  IF v_prefix IS NOT NULL AND v_prefix !~ '^[A-Z0-9]{2,8}$' THEN RAISE EXCEPTION 'INVALID_RECEIPT_PREFIX'; END IF;

  PERFORM pg_advisory_xact_lock(hashtext('shop_locations:' || p_shop_id::text));

  SELECT count(*) INTO v_active_count
  FROM public.shop_locations
  WHERE shop_id = p_shop_id AND archived_at IS NULL;

  IF v_active_count >= 10 THEN
    RAISE EXCEPTION 'LOCATION_LIMIT_REACHED';
  END IF;

  INSERT INTO public.shop_locations (
    shop_id, name, address, contact_phone, contact_email, receipt_prefix, is_default
  ) VALUES (
    p_shop_id, v_name, v_address, v_phone, v_email, v_prefix, (v_active_count = 0)
  )
  RETURNING * INTO v_loc;

  SELECT actor_role, actor_name INTO v_actor
  FROM public.resolve_shop_actor_info(p_shop_id, v_uid) LIMIT 1;

  INSERT INTO public.shop_audit_log (shop_id, actor_id, actor_name, actor_role, action, target_type, target_id, details)
  VALUES (
    p_shop_id, v_uid, COALESCE(v_actor.actor_name, 'Owner'), 'owner',
    'location_created', 'location', v_loc.id::text,
    jsonb_build_object('name', v_loc.name, 'receipt_prefix', v_loc.receipt_prefix)
  );

  RETURN to_jsonb(v_loc);
END;
$$;

REVOKE ALL ON FUNCTION public.create_shop_location(uuid, text, text, text, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.create_shop_location(uuid, text, text, text, text, text) TO authenticated, service_role;


CREATE OR REPLACE FUNCTION public.update_shop_location(
  p_location_id uuid,
  p_name text,
  p_address text,
  p_contact_phone text DEFAULT NULL,
  p_contact_email text DEFAULT NULL,
  p_receipt_prefix text DEFAULT NULL,
  p_set_default boolean DEFAULT false
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_loc public.shop_locations%rowtype;
  v_name text := btrim(COALESCE(p_name, ''));
  v_address text := btrim(COALESCE(p_address, ''));
  v_phone text := nullif(btrim(COALESCE(p_contact_phone, '')), '');
  v_email text := nullif(lower(btrim(COALESCE(p_contact_email, ''))), '');
  v_prefix text := nullif(upper(btrim(COALESCE(p_receipt_prefix, ''))), '');
  v_actor record;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'UNAUTHENTICATED'; END IF;

  SELECT * INTO v_loc FROM public.shop_locations WHERE id = p_location_id FOR UPDATE;
  IF NOT FOUND OR NOT public.is_shop_owner(v_loc.shop_id, v_uid) THEN
    RAISE EXCEPTION 'LOCATION_NOT_FOUND_OR_FORBIDDEN';
  END IF;
  IF v_loc.archived_at IS NOT NULL THEN
    RAISE EXCEPTION 'LOCATION_ARCHIVED';
  END IF;

  IF char_length(v_name) < 1 OR char_length(v_name) > 120 THEN RAISE EXCEPTION 'INVALID_LOCATION_NAME'; END IF;
  IF char_length(v_address) < 1 OR char_length(v_address) > 300 THEN RAISE EXCEPTION 'INVALID_LOCATION_ADDRESS'; END IF;
  IF v_prefix IS NOT NULL AND v_prefix !~ '^[A-Z0-9]{2,8}$' THEN RAISE EXCEPTION 'INVALID_RECEIPT_PREFIX'; END IF;

  IF p_set_default IS TRUE AND v_loc.is_default IS NOT TRUE THEN
    UPDATE public.shop_locations
    SET is_default = false
    WHERE shop_id = v_loc.shop_id AND is_default IS TRUE AND id <> v_loc.id;
  END IF;

  UPDATE public.shop_locations
  SET
    name = v_name,
    address = v_address,
    contact_phone = v_phone,
    contact_email = v_email,
    receipt_prefix = v_prefix,
    is_default = CASE WHEN p_set_default IS TRUE THEN true ELSE is_default END
  WHERE id = v_loc.id
  RETURNING * INTO v_loc;

  SELECT actor_role, actor_name INTO v_actor
  FROM public.resolve_shop_actor_info(v_loc.shop_id, v_uid) LIMIT 1;

  INSERT INTO public.shop_audit_log (shop_id, actor_id, actor_name, actor_role, action, target_type, target_id, details)
  VALUES (
    v_loc.shop_id, v_uid, COALESCE(v_actor.actor_name, 'Owner'), 'owner',
    'location_updated', 'location', v_loc.id::text,
    jsonb_build_object('name', v_loc.name, 'receipt_prefix', v_loc.receipt_prefix, 'is_default', v_loc.is_default)
  );

  RETURN to_jsonb(v_loc);
END;
$$;

REVOKE ALL ON FUNCTION public.update_shop_location(uuid, text, text, text, text, text, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.update_shop_location(uuid, text, text, text, text, text, boolean) TO authenticated, service_role;


CREATE OR REPLACE FUNCTION public.archive_shop_location(p_location_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_loc public.shop_locations%rowtype;
  v_other_id uuid;
  v_actor record;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'UNAUTHENTICATED'; END IF;

  SELECT * INTO v_loc FROM public.shop_locations WHERE id = p_location_id FOR UPDATE;
  IF NOT FOUND OR NOT public.is_shop_owner(v_loc.shop_id, v_uid) THEN
    RAISE EXCEPTION 'LOCATION_NOT_FOUND_OR_FORBIDDEN';
  END IF;

  IF v_loc.archived_at IS NOT NULL THEN
    RETURN to_jsonb(v_loc);
  END IF;

  -- Prevent archiving the last active location
  SELECT id INTO v_other_id
  FROM public.shop_locations
  WHERE shop_id = v_loc.shop_id AND archived_at IS NULL AND id <> v_loc.id
  ORDER BY created_at ASC
  LIMIT 1;

  IF v_other_id IS NULL THEN
    RAISE EXCEPTION 'CANNOT_ARCHIVE_LAST_LOCATION';
  END IF;

  UPDATE public.shop_locations
  SET archived_at = now(), is_default = false
  WHERE id = v_loc.id
  RETURNING * INTO v_loc;

  -- Auto-transfer default flag if archived location was default
  IF NOT EXISTS (
    SELECT 1 FROM public.shop_locations
    WHERE shop_id = v_loc.shop_id AND is_default IS TRUE AND archived_at IS NULL
  ) THEN
    UPDATE public.shop_locations SET is_default = true WHERE id = v_other_id;
  END IF;

  SELECT actor_role, actor_name INTO v_actor
  FROM public.resolve_shop_actor_info(v_loc.shop_id, v_uid) LIMIT 1;

  INSERT INTO public.shop_audit_log (shop_id, actor_id, actor_name, actor_role, action, target_type, target_id, details)
  VALUES (
    v_loc.shop_id, v_uid, COALESCE(v_actor.actor_name, 'Owner'), 'owner',
    'location_archived', 'location', v_loc.id::text,
    jsonb_build_object('name', v_loc.name, 'new_default_location_id', v_other_id)
  );

  RETURN to_jsonb(v_loc);
END;
$$;

REVOKE ALL ON FUNCTION public.archive_shop_location(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.archive_shop_location(uuid) TO authenticated, service_role;


-- 8d. Staff invites & member management RPCs
CREATE OR REPLACE FUNCTION public.create_shop_invite(
  p_shop_id uuid,
  p_role text,
  p_display_name text,
  p_location_ids uuid[],
  p_all_locations boolean DEFAULT false,
  p_email text DEFAULT NULL,
  p_expires_days integer DEFAULT 7
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_caller_role text;
  v_caller_name text;
  v_role text := lower(btrim(COALESCE(p_role, '')));
  v_name text := btrim(COALESCE(p_display_name, ''));
  v_email text := nullif(lower(btrim(COALESCE(p_email, ''))), '');
  v_days int := LEAST(GREATEST(COALESCE(p_expires_days, 7), 1), 30);
  v_all_locs boolean := COALESCE(p_all_locations, false) AND (v_role = 'manager');
  v_valid_loc_ids uuid[];
  v_active_members int;
  v_raw_token text;
  v_token_hash text;
  v_invite public.shop_invites%rowtype;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'UNAUTHENTICATED'; END IF;

  SELECT actor_role, actor_name INTO v_caller_role, v_caller_name
  FROM public.resolve_shop_actor_info(p_shop_id, v_uid) LIMIT 1;

  IF v_caller_role IS NULL OR v_caller_role NOT IN ('owner', 'manager') THEN
    RAISE EXCEPTION 'SHOP_NOT_FOUND_OR_FORBIDDEN';
  END IF;

  -- Managers may only invite cashiers to their own assigned locations
  IF v_caller_role = 'manager' AND (v_role <> 'cashier' OR v_all_locs IS TRUE) THEN
    RAISE EXCEPTION 'MANAGER_CAN_ONLY_INVITE_CASHIERS';
  END IF;

  IF v_role NOT IN ('manager', 'cashier') THEN RAISE EXCEPTION 'INVALID_ROLE'; END IF;
  IF char_length(v_name) < 1 OR char_length(v_name) > 120 THEN RAISE EXCEPTION 'INVALID_DISPLAY_NAME'; END IF;

  IF NOT v_all_locs THEN
    SELECT COALESCE(array_agg(DISTINCT l.id), ARRAY[]::uuid[])
    INTO v_valid_loc_ids
    FROM public.shop_locations l
    WHERE l.shop_id = p_shop_id
      AND l.archived_at IS NULL
      AND l.id = ANY(COALESCE(p_location_ids, ARRAY[]::uuid[]))
      AND (
        v_caller_role = 'owner'
        OR public.user_can_access_location(p_shop_id, l.id, v_uid, ARRAY['manager'])
      );

    IF array_length(v_valid_loc_ids, 1) IS NULL THEN
      RAISE EXCEPTION 'LOCATION_REQUIRED';
    END IF;
  ELSE
    v_valid_loc_ids := ARRAY[]::uuid[];
  END IF;

  SELECT count(*) INTO v_active_members
  FROM public.shop_members
  WHERE shop_id = p_shop_id AND status = 'active';

  IF v_active_members >= 25 THEN
    RAISE EXCEPTION 'STAFF_LIMIT_REACHED';
  END IF;

  v_raw_token := replace(replace(encode(extensions.gen_random_bytes(24), 'base64'), '+', '-'), '/', '_');
  v_raw_token := rtrim(v_raw_token, '=');
  v_token_hash := encode(extensions.digest(v_raw_token, 'sha256'), 'hex');

  INSERT INTO public.shop_invites (
    shop_id, token_hash, role, display_name, email, location_ids, all_locations, invited_by, expires_at
  ) VALUES (
    p_shop_id, v_token_hash, v_role, v_name, v_email, v_valid_loc_ids, v_all_locs, v_uid,
    now() + make_interval(days => v_days)
  )
  RETURNING * INTO v_invite;

  INSERT INTO public.shop_audit_log (shop_id, actor_id, actor_name, actor_role, action, target_type, target_id, details)
  VALUES (
    p_shop_id, v_uid, COALESCE(v_caller_name, 'Owner'), v_caller_role,
    'member_invited', 'invite', v_invite.id::text,
    jsonb_build_object('display_name', v_name, 'role', v_role, 'email', v_email, 'all_locations', v_all_locs, 'location_ids', v_valid_loc_ids)
  );

  RETURN jsonb_build_object(
    'id', v_invite.id,
    'token', v_raw_token,
    'role', v_invite.role,
    'display_name', v_invite.display_name,
    'email', v_invite.email,
    'location_ids', v_invite.location_ids,
    'all_locations', v_invite.all_locations,
    'expires_at', v_invite.expires_at
  );
END;
$$;

REVOKE ALL ON FUNCTION public.create_shop_invite(uuid, text, text, uuid[], boolean, text, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.create_shop_invite(uuid, text, text, uuid[], boolean, text, integer) TO authenticated, service_role;


CREATE OR REPLACE FUNCTION public.preview_shop_invite(p_token text)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_hash text;
  v_inv record;
  v_loc_names text[];
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'UNAUTHENTICATED'; END IF;
  IF nullif(btrim(COALESCE(p_token, '')), '') IS NULL THEN RAISE EXCEPTION 'INVITE_INVALID'; END IF;

  v_hash := encode(extensions.digest(btrim(p_token), 'sha256'), 'hex');

  SELECT i.*, s.shop_name, s.logo_path, s.owner_id
  INTO v_inv
  FROM public.shop_invites i
  JOIN public.shops s ON s.id = i.shop_id
  WHERE i.token_hash = v_hash
  LIMIT 1;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('valid', false, 'reason', 'not_found');
  END IF;
  IF v_inv.revoked_at IS NOT NULL THEN
    RETURN jsonb_build_object('valid', false, 'reason', 'revoked');
  END IF;
  IF v_inv.accepted_at IS NOT NULL THEN
    RETURN jsonb_build_object('valid', false, 'reason', 'already_accepted');
  END IF;
  IF v_inv.expires_at <= now() THEN
    RETURN jsonb_build_object('valid', false, 'reason', 'expired');
  END IF;
  IF v_inv.owner_id = v_uid THEN
    RETURN jsonb_build_object('valid', false, 'reason', 'already_owner', 'shop_name', v_inv.shop_name);
  END IF;
  IF v_inv.email IS NOT NULL AND lower(COALESCE(auth.jwt()->>'email', '')) <> lower(v_inv.email) THEN
    RETURN jsonb_build_object('valid', false, 'reason', 'email_mismatch', 'expected_email', v_inv.email);
  END IF;

  SELECT COALESCE(array_agg(l.name ORDER BY l.name), ARRAY[]::text[])
  INTO v_loc_names
  FROM public.shop_locations l
  WHERE l.shop_id = v_inv.shop_id
    AND l.archived_at IS NULL
    AND (v_inv.all_locations IS TRUE OR l.id = ANY(v_inv.location_ids));

  RETURN jsonb_build_object(
    'valid', true,
    'shop_id', v_inv.shop_id,
    'shop_name', v_inv.shop_name,
    'logo_path', v_inv.logo_path,
    'role', v_inv.role,
    'display_name', v_inv.display_name,
    'all_locations', v_inv.all_locations,
    'location_names', to_jsonb(v_loc_names),
    'expires_at', v_inv.expires_at
  );
END;
$$;

REVOKE ALL ON FUNCTION public.preview_shop_invite(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.preview_shop_invite(text) TO authenticated, service_role;


CREATE OR REPLACE FUNCTION public.accept_shop_invite(p_token text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_hash text;
  v_inv public.shop_invites%rowtype;
  v_owner_id uuid;
  v_member public.shop_members%rowtype;
  v_loc_id uuid;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'UNAUTHENTICATED'; END IF;
  IF nullif(btrim(COALESCE(p_token, '')), '') IS NULL THEN RAISE EXCEPTION 'INVITE_INVALID'; END IF;

  v_hash := encode(extensions.digest(btrim(p_token), 'sha256'), 'hex');

  SELECT * INTO v_inv
  FROM public.shop_invites
  WHERE token_hash = v_hash
  FOR UPDATE;

  IF NOT FOUND THEN RAISE EXCEPTION 'INVITE_NOT_FOUND'; END IF;
  IF v_inv.revoked_at IS NOT NULL THEN RAISE EXCEPTION 'INVITE_REVOKED'; END IF;
  IF v_inv.accepted_at IS NOT NULL THEN RAISE EXCEPTION 'INVITE_ALREADY_ACCEPTED'; END IF;
  IF v_inv.expires_at <= now() THEN RAISE EXCEPTION 'INVITE_EXPIRED'; END IF;

  SELECT owner_id INTO v_owner_id FROM public.shops WHERE id = v_inv.shop_id;
  IF v_owner_id = v_uid THEN
    RAISE EXCEPTION 'ALREADY_OWNER';
  END IF;

  IF v_inv.email IS NOT NULL AND lower(COALESCE(auth.jwt()->>'email', '')) <> lower(v_inv.email) THEN
    RAISE EXCEPTION 'INVITE_EMAIL_MISMATCH';
  END IF;

  INSERT INTO public.shop_members (
    shop_id, user_id, role, display_name, all_locations, status, invited_by
  ) VALUES (
    v_inv.shop_id, v_uid, v_inv.role, v_inv.display_name, v_inv.all_locations, 'active', v_inv.invited_by
  )
  ON CONFLICT (shop_id, user_id) DO UPDATE SET
    role = EXCLUDED.role,
    display_name = EXCLUDED.display_name,
    all_locations = EXCLUDED.all_locations,
    status = 'active',
    invited_by = EXCLUDED.invited_by
  RETURNING * INTO v_member;

  DELETE FROM public.shop_member_locations WHERE member_id = v_member.id;

  IF NOT v_inv.all_locations THEN
    FOREACH v_loc_id IN ARRAY COALESCE(v_inv.location_ids, ARRAY[]::uuid[])
    LOOP
      IF EXISTS (
        SELECT 1 FROM public.shop_locations l
        WHERE l.id = v_loc_id AND l.shop_id = v_inv.shop_id AND l.archived_at IS NULL
      ) THEN
        INSERT INTO public.shop_member_locations (member_id, location_id)
        VALUES (v_member.id, v_loc_id)
        ON CONFLICT DO NOTHING;
      END IF;
    END LOOP;
  END IF;

  UPDATE public.shop_invites
  SET accepted_at = now(), accepted_by = v_uid
  WHERE id = v_inv.id;

  INSERT INTO public.shop_audit_log (shop_id, actor_id, actor_name, actor_role, action, target_type, target_id, details)
  VALUES (
    v_inv.shop_id, v_uid, v_member.display_name, v_member.role,
    'member_joined', 'member', v_member.id::text,
    jsonb_build_object('role', v_member.role, 'invite_id', v_inv.id)
  );

  RETURN jsonb_build_object(
    'shop_id', v_member.shop_id,
    'member_id', v_member.id,
    'role', v_member.role,
    'display_name', v_member.display_name
  );
END;
$$;

REVOKE ALL ON FUNCTION public.accept_shop_invite(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.accept_shop_invite(text) TO authenticated, service_role;


CREATE OR REPLACE FUNCTION public.revoke_shop_invite(p_invite_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_inv public.shop_invites%rowtype;
  v_actor record;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'UNAUTHENTICATED'; END IF;

  SELECT * INTO v_inv FROM public.shop_invites WHERE id = p_invite_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'INVITE_NOT_FOUND'; END IF;

  SELECT actor_role, actor_name INTO v_actor
  FROM public.resolve_shop_actor_info(v_inv.shop_id, v_uid) LIMIT 1;

  IF v_actor.actor_role IS NULL OR v_actor.actor_role NOT IN ('owner', 'manager') THEN
    RAISE EXCEPTION 'FORBIDDEN';
  END IF;
  IF v_actor.actor_role = 'manager' AND v_inv.role <> 'cashier' THEN
    RAISE EXCEPTION 'FORBIDDEN';
  END IF;

  UPDATE public.shop_invites SET revoked_at = COALESCE(revoked_at, now())
  WHERE id = v_inv.id RETURNING * INTO v_inv;

  INSERT INTO public.shop_audit_log (shop_id, actor_id, actor_name, actor_role, action, target_type, target_id, details)
  VALUES (
    v_inv.shop_id, v_uid, COALESCE(v_actor.actor_name, 'Owner'), v_actor.actor_role,
    'invite_revoked', 'invite', v_inv.id::text,
    jsonb_build_object('display_name', v_inv.display_name, 'role', v_inv.role)
  );

  RETURN jsonb_build_object('id', v_inv.id, 'revoked_at', v_inv.revoked_at);
END;
$$;

REVOKE ALL ON FUNCTION public.revoke_shop_invite(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.revoke_shop_invite(uuid) TO authenticated, service_role;


CREATE OR REPLACE FUNCTION public.update_shop_member(
  p_member_id uuid,
  p_role text DEFAULT NULL,
  p_display_name text DEFAULT NULL,
  p_location_ids uuid[] DEFAULT NULL,
  p_all_locations boolean DEFAULT NULL,
  p_status text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_target public.shop_members%rowtype;
  v_actor record;
  v_new_role text;
  v_new_name text;
  v_new_status text;
  v_new_all_locs boolean;
  v_loc_id uuid;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'UNAUTHENTICATED'; END IF;

  SELECT * INTO v_target FROM public.shop_members WHERE id = p_member_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'MEMBER_NOT_FOUND'; END IF;

  IF v_target.role = 'owner' THEN
    RAISE EXCEPTION 'CANNOT_MODIFY_OWNER';
  END IF;

  SELECT actor_role, actor_name INTO v_actor
  FROM public.resolve_shop_actor_info(v_target.shop_id, v_uid) LIMIT 1;

  IF v_actor.actor_role IS NULL OR v_actor.actor_role NOT IN ('owner', 'manager') THEN
    RAISE EXCEPTION 'FORBIDDEN';
  END IF;
  IF v_actor.actor_role = 'manager' AND v_target.role <> 'cashier' THEN
    RAISE EXCEPTION 'FORBIDDEN';
  END IF;

  v_new_role := COALESCE(nullif(lower(btrim(COALESCE(p_role, ''))), ''), v_target.role);
  IF v_new_role NOT IN ('manager', 'cashier') THEN RAISE EXCEPTION 'INVALID_ROLE'; END IF;
  IF v_actor.actor_role = 'manager' AND v_new_role <> 'cashier' THEN RAISE EXCEPTION 'FORBIDDEN'; END IF;

  v_new_name := COALESCE(nullif(btrim(COALESCE(p_display_name, '')), ''), v_target.display_name);
  IF char_length(v_new_name) < 1 OR char_length(v_new_name) > 120 THEN RAISE EXCEPTION 'INVALID_DISPLAY_NAME'; END IF;

  v_new_status := COALESCE(nullif(lower(btrim(COALESCE(p_status, ''))), ''), v_target.status);
  IF v_new_status NOT IN ('active', 'suspended', 'revoked') THEN RAISE EXCEPTION 'INVALID_STATUS'; END IF;

  v_new_all_locs := COALESCE(p_all_locations, v_target.all_locations) AND (v_new_role = 'manager');

  UPDATE public.shop_members
  SET
    role = v_new_role,
    display_name = v_new_name,
    all_locations = v_new_all_locs,
    status = v_new_status
  WHERE id = v_target.id
  RETURNING * INTO v_target;

  IF p_location_ids IS NOT NULL THEN
    DELETE FROM public.shop_member_locations WHERE member_id = v_target.id;
    IF NOT v_new_all_locs THEN
      FOREACH v_loc_id IN ARRAY p_location_ids
      LOOP
        IF EXISTS (
          SELECT 1 FROM public.shop_locations l
          WHERE l.id = v_loc_id AND l.shop_id = v_target.shop_id AND l.archived_at IS NULL
        ) AND (
          v_actor.actor_role = 'owner'
          OR public.user_can_access_location(v_target.shop_id, v_loc_id, v_uid, ARRAY['manager'])
        ) THEN
          INSERT INTO public.shop_member_locations (member_id, location_id)
          VALUES (v_target.id, v_loc_id)
          ON CONFLICT DO NOTHING;
        END IF;
      END LOOP;
    END IF;
  END IF;

  INSERT INTO public.shop_audit_log (shop_id, actor_id, actor_name, actor_role, action, target_type, target_id, details)
  VALUES (
    v_target.shop_id, v_uid, COALESCE(v_actor.actor_name, 'Owner'), v_actor.actor_role,
    CASE WHEN v_new_status = 'revoked' THEN 'member_revoked' ELSE 'member_updated' END,
    'member', v_target.id::text,
    jsonb_build_object('display_name', v_target.display_name, 'role', v_target.role, 'status', v_target.status, 'all_locations', v_target.all_locations)
  );

  RETURN to_jsonb(v_target);
END;
$$;

REVOKE ALL ON FUNCTION public.update_shop_member(uuid, text, text, uuid[], boolean, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.update_shop_member(uuid, text, text, uuid[], boolean, text) TO authenticated, service_role;


-- 8e. get_shop_team_and_locations() — for Settings UI (owner & manager)
CREATE OR REPLACE FUNCTION public.get_shop_team_and_locations(p_shop_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_role text;
  v_locations jsonb;
  v_members jsonb;
  v_invites jsonb;
  v_audit jsonb := '[]'::jsonb;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'UNAUTHENTICATED'; END IF;

  v_role := public.get_shop_member_role(p_shop_id, v_uid);
  IF v_role IS NULL OR v_role NOT IN ('owner', 'manager') THEN
    RAISE EXCEPTION 'SHOP_NOT_FOUND_OR_FORBIDDEN';
  END IF;

  SELECT COALESCE(jsonb_agg(
    jsonb_build_object(
      'id', l.id,
      'name', l.name,
      'address', l.address,
      'contact_phone', l.contact_phone,
      'contact_email', l.contact_email,
      'receipt_prefix', l.receipt_prefix,
      'next_receipt_seq', l.next_receipt_seq,
      'is_default', l.is_default,
      'archived_at', l.archived_at,
      'created_at', l.created_at
    ) ORDER BY l.archived_at NULLS FIRST, l.is_default DESC, l.created_at ASC
  ), '[]'::jsonb)
  INTO v_locations
  FROM public.shop_locations l
  WHERE l.shop_id = p_shop_id
    AND (
      v_role = 'owner'
      OR (l.archived_at IS NULL AND public.user_can_access_location(p_shop_id, l.id, v_uid, ARRAY['manager']))
    );

  SELECT COALESCE(jsonb_agg(
    jsonb_build_object(
      'id', m.id,
      'user_id', m.user_id,
      'role', m.role,
      'display_name', m.display_name,
      'all_locations', m.all_locations,
      'status', m.status,
      'email', p.email,
      'created_at', m.created_at,
      'location_ids', COALESCE((
        SELECT jsonb_agg(sml.location_id)
        FROM public.shop_member_locations sml
        WHERE sml.member_id = m.id
      ), '[]'::jsonb)
    ) ORDER BY CASE m.role WHEN 'owner' THEN 0 WHEN 'manager' THEN 1 ELSE 2 END, m.created_at ASC
  ), '[]'::jsonb)
  INTO v_members
  FROM public.shop_members m
  LEFT JOIN public.profiles p ON p.id = m.user_id
  WHERE m.shop_id = p_shop_id;

  SELECT COALESCE(jsonb_agg(
    jsonb_build_object(
      'id', i.id,
      'role', i.role,
      'display_name', i.display_name,
      'email', i.email,
      'location_ids', to_jsonb(i.location_ids),
      'all_locations', i.all_locations,
      'expires_at', i.expires_at,
      'created_at', i.created_at
    ) ORDER BY i.created_at DESC
  ), '[]'::jsonb)
  INTO v_invites
  FROM public.shop_invites i
  WHERE i.shop_id = p_shop_id
    AND i.accepted_at IS NULL
    AND i.revoked_at IS NULL
    AND i.expires_at > now();

  IF v_role = 'owner' THEN
    SELECT COALESCE(jsonb_agg(
      jsonb_build_object(
        'id', a.id,
        'actor_name', a.actor_name,
        'actor_role', a.actor_role,
        'action', a.action,
        'target_type', a.target_type,
        'target_id', a.target_id,
        'details', a.details,
        'created_at', a.created_at
      ) ORDER BY a.created_at DESC
    ), '[]'::jsonb)
    INTO v_audit
    FROM (
      SELECT * FROM public.shop_audit_log
      WHERE shop_id = p_shop_id
      ORDER BY created_at DESC
      LIMIT 50
    ) a;
  END IF;

  RETURN jsonb_build_object(
    'caller_role', v_role,
    'locations', v_locations,
    'members', v_members,
    'invites', v_invites,
    'audit_log', v_audit
  );
END;
$$;

REVOKE ALL ON FUNCTION public.get_shop_team_and_locations(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_shop_team_and_locations(uuid) TO authenticated, service_role;
