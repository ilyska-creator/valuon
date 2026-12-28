-- ============================================================================
-- Patch 1b: Audit Log GDPR Fix, Composite Tenant FKs, Location Contact Snapshot,
-- Atomic Issue Transaction, Cashier Refund Rights, and Email Auto-Link Invites
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1. NOTIFICATIONS CHECK CONSTRAINTS (allow 'shop_invite')
-- ----------------------------------------------------------------------------

ALTER TABLE public.notifications
  DROP CONSTRAINT IF EXISTS notifications_type_check;
ALTER TABLE public.notifications
  ADD CONSTRAINT notifications_type_check CHECK (
    type = ANY (ARRAY[
      'receipt_issued', 'receipt_claimed', 'receipt_voided',
      'receipt_refunded', 'receipt_partially_refunded',
      'warranty_expiring_30d', 'warranty_expiring_7d',
      'warranty_expiring_today', 'warranty_expired',
      'weekly_digest', 'phone_linked', 'phone_unlinked',
      'setup_email', 'setup_password', 'shop_invite'
    ])
  );

ALTER TABLE public.notifications
  DROP CONSTRAINT IF EXISTS notifications_entity_type_check;
ALTER TABLE public.notifications
  ADD CONSTRAINT notifications_entity_type_check CHECK (
    entity_type = ANY (ARRAY[
      'business_receipt', 'receipt_item', 'item', 'profile', 'shop_invite'
    ])
  );


-- ----------------------------------------------------------------------------
-- 2. FIX shop_audit_log IMMUTABILITY TRIGGER FOR GDPR ERASURE
-- ----------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.prevent_shop_audit_log_mutation()
RETURNS trigger
LANGUAGE plpgsql
SET search_path TO ''
AS $$
DECLARE
  v_gdpr_erasure boolean := (current_setting('valuon.gdpr_erasure', true) = 'on');
BEGIN
  IF v_gdpr_erasure THEN
    IF TG_OP = 'DELETE' THEN
      RETURN OLD;
    END IF;
    IF TG_OP = 'UPDATE'
       AND NEW.id = OLD.id
       AND NEW.shop_id = OLD.shop_id
       AND NEW.action = OLD.action
       AND NEW.target_type IS NOT DISTINCT FROM OLD.target_type
       AND NEW.target_id IS NOT DISTINCT FROM OLD.target_id
       AND NEW.details IS NOT DISTINCT FROM OLD.details
       AND NEW.created_at = OLD.created_at
       AND NEW.actor_id IS NULL THEN
      RETURN NEW;
    END IF;
  END IF;

  RAISE EXCEPTION 'SHOP_AUDIT_LOG_IMMUTABLE';
END;
$$;


-- ----------------------------------------------------------------------------
-- 3. COMPOSITE TENANT FOREIGN KEYS (shop_id integrity enforced by Postgres)
-- ----------------------------------------------------------------------------

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'shop_locations_shop_id_id_key'
  ) THEN
    ALTER TABLE public.shop_locations
      ADD CONSTRAINT shop_locations_shop_id_id_key UNIQUE (shop_id, id);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'shop_members_shop_id_id_key'
  ) THEN
    ALTER TABLE public.shop_members
      ADD CONSTRAINT shop_members_shop_id_id_key UNIQUE (shop_id, id);
  END IF;
END $$;

-- 3a. shop_member_locations: add shop_id + composite FKs
ALTER TABLE public.shop_member_locations
  ADD COLUMN IF NOT EXISTS shop_id uuid;

UPDATE public.shop_member_locations sml
SET shop_id = m.shop_id
FROM public.shop_members m
WHERE m.id = sml.member_id
  AND sml.shop_id IS NULL;

ALTER TABLE public.shop_member_locations
  ALTER COLUMN shop_id SET NOT NULL;

ALTER TABLE public.shop_member_locations
  DROP CONSTRAINT IF EXISTS shop_member_locations_member_id_fkey,
  DROP CONSTRAINT IF EXISTS shop_member_locations_location_id_fkey,
  DROP CONSTRAINT IF EXISTS shop_member_locations_shop_member_fkey,
  DROP CONSTRAINT IF EXISTS shop_member_locations_shop_location_fkey;

ALTER TABLE public.shop_member_locations
  ADD CONSTRAINT shop_member_locations_shop_member_fkey
    FOREIGN KEY (shop_id, member_id) REFERENCES public.shop_members(shop_id, id) ON DELETE CASCADE,
  ADD CONSTRAINT shop_member_locations_shop_location_fkey
    FOREIGN KEY (shop_id, location_id) REFERENCES public.shop_locations(shop_id, id) ON DELETE CASCADE;

CREATE INDEX IF NOT EXISTS idx_shop_member_locations_shop_loc
  ON public.shop_member_locations (shop_id, location_id);

-- 3b. business_receipts: composite FK (shop_id, location_id)
ALTER TABLE public.business_receipts
  DROP CONSTRAINT IF EXISTS business_receipts_location_id_fkey,
  DROP CONSTRAINT IF EXISTS business_receipts_shop_location_fkey;

ALTER TABLE public.business_receipts
  ADD CONSTRAINT business_receipts_shop_location_fkey
    FOREIGN KEY (shop_id, location_id) REFERENCES public.shop_locations(shop_id, id) ON DELETE RESTRICT;

-- 3c. pos_terminals: composite FK (shop_id, location_id)
ALTER TABLE public.pos_terminals
  DROP CONSTRAINT IF EXISTS pos_terminals_location_id_fkey,
  DROP CONSTRAINT IF EXISTS pos_terminals_shop_location_fkey;

ALTER TABLE public.pos_terminals
  ADD CONSTRAINT pos_terminals_shop_location_fkey
    FOREIGN KEY (shop_id, location_id) REFERENCES public.shop_locations(shop_id, id) ON DELETE CASCADE;


-- ----------------------------------------------------------------------------
-- 4. LOCATION CONTACT SNAPSHOT ON business_receipts + BACKFILL + TRIGGERS
-- ----------------------------------------------------------------------------

ALTER TABLE public.business_receipts
  ADD COLUMN IF NOT EXISTS location_phone text,
  ADD COLUMN IF NOT EXISTS location_email text;

GRANT SELECT (location_phone, location_email)
  ON public.business_receipts TO authenticated;

-- Backfill existing receipts BEFORE adding location_phone/email to immutability triggers
UPDATE public.business_receipts br
SET
  location_phone = COALESCE(
    (SELECT l.contact_phone FROM public.shop_locations l WHERE l.id = br.location_id LIMIT 1),
    s.contact_phone
  ),
  location_email = COALESCE(
    (SELECT l.contact_email FROM public.shop_locations l WHERE l.id = br.location_id LIMIT 1),
    s.contact_email
  )
FROM public.shops s
WHERE br.shop_id = s.id
  AND br.location_phone IS NULL
  AND br.location_email IS NULL;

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
     OR new.location_phone IS DISTINCT FROM old.location_phone
     OR new.location_email IS DISTINCT FROM old.location_email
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
     OR new.location_phone IS DISTINCT FROM old.location_phone
     OR new.location_email IS DISTINCT FROM old.location_email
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
-- 5. UPDATED CASHIER PERMISSIONS (Variant B: all receipts of assigned location + refunds/voids)
-- ----------------------------------------------------------------------------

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
    OR public.user_can_access_location(shop_id, location_id, (SELECT auth.uid()), ARRAY['manager', 'cashier'])
  );

-- Allow cashier to verify buyer pass for refund on receipts in their assigned location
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
      OR public.user_can_access_location(shop_id_arg, r.location_id, p_actor, ARRAY['manager', 'cashier'])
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

-- Allow cashier to refund/void receipts in their assigned location (with full actor audit)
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
  IF v_uid IS NULL THEN RAISE EXCEPTION 'UNAUTHENTICATED'; END IF;
  IF p_action NOT IN ('void', 'refund') THEN RAISE EXCEPTION 'INVALID_ACTION: expected void or refund'; END IF;
  IF length(v_reason) < 1 OR length(v_reason) > 300 THEN
    RAISE EXCEPTION 'INVALID_REASON: reason must be between 1 and 300 characters';
  END IF;

  SELECT br.* INTO v_receipt FROM public.business_receipts br WHERE br.id = p_receipt_id FOR UPDATE OF br;
  IF NOT FOUND THEN RAISE EXCEPTION 'RECEIPT_NOT_FOUND_OR_FORBIDDEN'; END IF;

  IF NOT (
    public.is_shop_owner(v_receipt.shop_id, v_uid)
    OR public.user_can_access_location(v_receipt.shop_id, v_receipt.location_id, v_uid, ARRAY['manager', 'cashier'])
  ) THEN
    RAISE EXCEPTION 'RECEIPT_NOT_FOUND_OR_FORBIDDEN';
  END IF;

  SELECT actor_role, actor_name INTO v_actor
  FROM public.resolve_shop_actor_info(v_receipt.shop_id, v_uid) LIMIT 1;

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
    IF NOT FOUND THEN RAISE EXCEPTION 'BUYER_PASS_INVALID_OR_EXPIRED'; END IF;
    v_pass_verified := true;
  END IF;

  IF p_action = 'void' THEN
    IF v_receipt.lifecycle_status <> 'active' THEN RAISE EXCEPTION 'VOID_NOT_ALLOWED_AFTER_PARTIAL_REFUND'; END IF;
    IF v_now > v_receipt.created_at + interval '24 hours' THEN RAISE EXCEPTION 'VOID_WINDOW_EXPIRED'; END IF;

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

  SELECT count(*) INTO v_total_items_count FROM public.receipt_items WHERE receipt_id = p_receipt_id;

  IF p_items IS NULL THEN
    FOR v_item IN
      SELECT * FROM public.receipt_items WHERE receipt_id = p_receipt_id ORDER BY sort_order, id FOR UPDATE
    LOOP
      v_already := coalesce(v_item.refunded_qty, 0);
      v_remaining := v_item.qty - v_already;
      IF v_remaining <= 0 THEN CONTINUE; END IF;

      v_line_delta := greatest(0, v_item.gross_total - round(v_item.gross_total * v_already / v_item.qty, 2));
      v_delta_total := v_delta_total + v_line_delta;

      UPDATE public.receipt_items SET refunded_qty = v_item.qty WHERE id = v_item.id;

      v_snapshot := v_snapshot || jsonb_build_array(jsonb_build_object(
        'item_id', v_item.id, 'item_name', v_item.item_name, 'qty', v_remaining, 'amount_delta', v_line_delta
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
      SELECT (elem->>'item_id')::uuid AS item_id, sum((elem->>'qty')::integer) AS req_qty, min((elem->>'qty')::integer) AS min_qty
      FROM jsonb_array_elements(p_items) AS elem
      GROUP BY (elem->>'item_id')::uuid
    LOOP
      IF v_req.item_id IS NULL OR v_req.min_qty IS NULL OR v_req.min_qty <= 0 THEN
        RAISE EXCEPTION 'INVALID_REFUND_QTY';
      END IF;

      SELECT * INTO v_item FROM public.receipt_items WHERE id = v_req.item_id AND receipt_id = p_receipt_id FOR UPDATE;
      IF NOT FOUND THEN RAISE EXCEPTION 'RECEIPT_ITEM_NOT_FOUND'; END IF;

      v_already := coalesce(v_item.refunded_qty, 0);
      v_remaining := v_item.qty - v_already;
      IF v_req.req_qty > v_remaining THEN RAISE EXCEPTION 'INVALID_REFUND_QTY: exceeds remaining quantity'; END IF;

      v_line_delta := greatest(
        0,
        round(v_item.gross_total * (v_already + v_req.req_qty) / v_item.qty, 2)
          - round(v_item.gross_total * v_already / v_item.qty, 2)
      );
      v_delta_total := v_delta_total + v_line_delta;

      UPDATE public.receipt_items SET refunded_qty = v_already + v_req.req_qty WHERE id = v_item.id;

      v_snapshot := v_snapshot || jsonb_build_array(jsonb_build_object(
        'item_id', v_item.id, 'item_name', v_item.item_name, 'qty', v_req.req_qty, 'amount_delta', v_line_delta
      ));
    END LOOP;

    SELECT count(*) INTO v_still_active_count
    FROM public.receipt_items WHERE receipt_id = p_receipt_id AND coalesce(refunded_qty, 0) < qty;

    IF v_still_active_count = 0 THEN
      v_new_status := 'refunded';
      v_new_refunded_amount := v_receipt.gross_total;
    ELSE
      v_new_status := 'partially_refunded';
      v_new_refunded_amount := least(v_receipt.gross_total, coalesce(v_receipt.refunded_amount, 0) + v_delta_total);
    END IF;
  END IF;

  v_all_pass_verified := v_pass_verified
    AND NOT EXISTS (
      SELECT 1 FROM public.receipt_events e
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
  IF v_uid IS NULL THEN RAISE EXCEPTION 'UNAUTHENTICATED'; END IF;

  SELECT b.shop_id, b.location_id, b.customer_user_id, coalesce(s.require_pass_for_refund, false)
    INTO v_shop_id, v_location_id, v_customer_user_id, v_require_pass
    FROM public.business_receipts b
    JOIN public.shops s ON s.id = b.shop_id
   WHERE b.id = p_receipt_id
   FOR UPDATE OF b;

  IF NOT FOUND OR NOT (
    public.is_shop_owner(v_shop_id, v_uid)
    OR public.user_can_access_location(v_shop_id, v_location_id, v_uid, ARRAY['manager', 'cashier'])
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


-- ----------------------------------------------------------------------------
-- 6. ATOMIC RECEIPT ISSUANCE (location check + staff check + MAN-0001 in 1 txn)
-- ----------------------------------------------------------------------------

DROP FUNCTION IF EXISTS public.issue_business_receipt(
  uuid, text, numeric, numeric, numeric, timestamptz, text, text, text,
  text, text, text, text, text, text, uuid, text, jsonb, bigint, smallint,
  text, text, uuid, text, text, text, text,
  uuid, text, text, uuid, text, text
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
  p_issued_by_role text DEFAULT NULL,
  p_location_phone text DEFAULT NULL,
  p_location_email text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
  v_receipt public.business_receipts%rowtype;
  v_loc public.shop_locations%rowtype;
  v_shop_phone text;
  v_shop_email text;
  v_claim_token text := nullif(btrim(coalesce(p_claim_token, '')), '');
  v_claim_expires_at timestamptz := CASE WHEN v_claim_token IS NOT NULL THEN now() + interval '7 days' ELSE NULL END;
  v_warranty_terms text := left(nullif(btrim(coalesce(p_warranty_terms, '')), ''), 350);
  v_loc_code text := nullif(btrim(coalesce(p_location_receipt_code, '')), '');
  v_loc_name text := nullif(btrim(coalesce(p_location_name, '')), '');
  v_loc_phone text := nullif(btrim(coalesce(p_location_phone, '')), '');
  v_loc_email text := nullif(btrim(coalesce(p_location_email, '')), '');
  v_idem_key text := nullif(btrim(coalesce(p_idempotency_key, '')), '');
  v_actor record;
  v_issuer_name text := left(nullif(btrim(coalesce(p_issued_by_name, '')), ''), 120);
  v_issuer_role text := nullif(btrim(coalesce(p_issued_by_role, '')), '');
BEGIN
  -- Serialize same-idempotency-key retries so we never burn a location sequence number on replay
  IF v_idem_key IS NOT NULL THEN
    PERFORM public.lock_receipt_issue(p_shop_id, v_idem_key);
    SELECT * INTO v_receipt
    FROM public.business_receipts
    WHERE shop_id = p_shop_id AND idempotency_key = v_idem_key
    LIMIT 1;
    IF FOUND THEN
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
        'location_phone', v_receipt.location_phone,
        'location_email', v_receipt.location_email,
        'location_receipt_code', v_receipt.location_receipt_code,
        'issued_by_name', v_receipt.issued_by_name,
        'issued_by_role', v_receipt.issued_by_role,
        'idempotent_replay', true
      );
    END IF;
  END IF;

  SELECT s.contact_phone, s.contact_email
  INTO v_shop_phone, v_shop_email
  FROM public.shops s
  WHERE s.id = p_shop_id;

  -- Resolve & lock target location inside this transaction
  IF p_location_id IS NOT NULL THEN
    SELECT * INTO v_loc
    FROM public.shop_locations l
    WHERE l.id = p_location_id AND l.shop_id = p_shop_id
    FOR UPDATE;
    IF NOT FOUND OR v_loc.archived_at IS NOT NULL THEN
      RAISE EXCEPTION 'LOCATION_ARCHIVED_OR_INVALID';
    END IF;
  ELSE
    SELECT * INTO v_loc
    FROM public.shop_locations l
    WHERE l.shop_id = p_shop_id AND l.is_default IS TRUE AND l.archived_at IS NULL
    FOR UPDATE;
  END IF;

  -- Enforce active staff + location membership inside this transaction for interactive issuers
  IF p_issued_by_user_id IS NOT NULL AND COALESCE(v_issuer_role, '') NOT IN ('api', 'webhook') THEN
    IF v_loc.id IS NOT NULL THEN
      IF NOT public.user_can_access_location(p_shop_id, v_loc.id, p_issued_by_user_id, ARRAY['owner', 'manager', 'cashier']) THEN
        RAISE EXCEPTION 'STAFF_LOCATION_FORBIDDEN';
      END IF;
    ELSIF NOT public.user_can_access_shop(p_shop_id, p_issued_by_user_id, ARRAY['owner', 'manager', 'cashier']) THEN
      RAISE EXCEPTION 'STAFF_FORBIDDEN';
    END IF;

    IF v_issuer_name IS NULL OR v_issuer_role IS NULL THEN
      SELECT actor_role, actor_name INTO v_actor
      FROM public.resolve_shop_actor_info(p_shop_id, p_issued_by_user_id) LIMIT 1;
      v_issuer_name := COALESCE(v_issuer_name, v_actor.actor_name, 'Owner');
      v_issuer_role := COALESCE(v_issuer_role, v_actor.actor_role, 'owner');
    END IF;
  END IF;

  -- Atomically allocate location_receipt_code inside the same transaction
  IF v_loc.id IS NOT NULL THEN
    v_loc_name := COALESCE(v_loc_name, v_loc.name);
    v_loc_phone := COALESCE(v_loc_phone, v_loc.contact_phone, v_shop_phone);
    v_loc_email := COALESCE(v_loc_email, v_loc.contact_email, v_shop_email);
    IF v_loc_code IS NULL AND v_loc.receipt_prefix IS NOT NULL THEN
      UPDATE public.shop_locations
      SET next_receipt_seq = next_receipt_seq + 1
      WHERE id = v_loc.id
      RETURNING receipt_prefix || '-' || lpad((next_receipt_seq - 1)::text, 4, '0')
      INTO v_loc_code;
    END IF;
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
    location_id, location_name, location_phone, location_email, location_receipt_code,
    issued_by_user_id, issued_by_name, issued_by_role
  ) VALUES (
    coalesce(p_receipt_number, nextval('public.receipt_number_seq'::regclass)),
    coalesce(p_sig_version, 1),
    v_idem_key,
    p_shop_id, p_customer_email, nullif(btrim(coalesce(p_customer_phone, '')), ''), p_customer_user_id,
    p_net_total, p_vat_amount, p_gross_total,
    p_purchase_date, p_payment_method, p_status, p_fiscal_hash,
    p_shop_name, p_tax_id, COALESCE(nullif(btrim(coalesce(p_address, '')), ''), v_loc.address), p_logo_path, p_country, p_currency,
    p_pos_terminal_id, p_pos_serial,
    nullif(btrim(coalesce(p_short_code, '')), ''),
    v_claim_token,
    v_claim_expires_at,
    nullif(btrim(coalesce(p_external_order_id, '')), ''),
    v_warranty_terms,
    v_loc.id,
    v_loc_name,
    v_loc_phone,
    v_loc_email,
    v_loc_code,
    p_issued_by_user_id,
    v_issuer_name,
    v_issuer_role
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
    'location_phone', v_receipt.location_phone,
    'location_email', v_receipt.location_email,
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
  uuid, text, text, uuid, text, text, text, text
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.issue_business_receipt(
  uuid, text, numeric, numeric, numeric, timestamptz, text, text, text,
  text, text, text, text, text, text, uuid, text, jsonb, bigint, smallint,
  text, text, uuid, text, text, text, text,
  uuid, text, text, uuid, text, text, text, text
) TO service_role;

-- Update issue_buyer_pass_receipt to forward location_phone & location_email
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
      coalesce((p->>'p_issued_by_user_id')::uuid, p_actor), p->>'p_issued_by_name', p->>'p_issued_by_role',
      p->>'p_location_phone', p->>'p_location_email'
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
    'location_phone', r.location_phone,
    'location_email', r.location_email,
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

-- Include location_phone & location_email in verify_get_receipt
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
    SELECT * INTO v_receipt FROM public.business_receipts WHERE fiscal_hash = p_fiscal_hash LIMIT 1;
  ELSIF nullif(btrim(coalesce(p_short_code, '')), '') IS NOT NULL THEN
    SELECT * INTO v_receipt FROM public.business_receipts WHERE short_code = p_short_code LIMIT 1;
  END IF;

  IF NOT FOUND THEN
    RETURN QUERY SELECT false, NULL::jsonb, NULL::jsonb;
    RETURN;
  END IF;

  SELECT shop_name, tax_id, public_key, logo_path, warranty_terms
  INTO v_shop_name, v_shop_tax_id, v_shop_public_key, v_shop_logo_path, v_shop_warranty_terms
  FROM public.shops WHERE id = v_receipt.shop_id;

  SELECT coalesce(jsonb_agg(
    jsonb_build_object(
      'item_name', ri.item_name, 'item_kind', coalesce(ri.item_kind, 'product'),
      'serial_number', ri.serial_number, 'qty', ri.qty, 'unit_price', ri.unit_price,
      'discount_rate', coalesce(ri.discount_rate, 0), 'vat_rate', ri.vat_rate,
      'warranty_months', ri.warranty_months, 'warranty_days', coalesce(ri.warranty_days, 0),
      'net_total', ri.net_total, 'vat_amount', ri.vat_amount, 'gross_total', ri.gross_total,
      'refunded_qty', coalesce(ri.refunded_qty, 0)
    ) ORDER BY ri.sort_order
  ), '[]'::jsonb)
  INTO v_items FROM public.receipt_items ri WHERE ri.receipt_id = v_receipt.id;

  SELECT coalesce(jsonb_agg(
    jsonb_build_object(
      'event_type', re.event_type, 'amount_delta', coalesce(re.amount_delta, 0),
      'pass_verified', coalesce(re.pass_verified, false), 'created_at', re.created_at
    ) ORDER BY re.created_at ASC, re.id ASC
  ), '[]'::jsonb)
  INTO v_refund_events FROM public.receipt_events re
  WHERE re.receipt_id = v_receipt.id AND re.event_type IN ('partially_refunded', 'refunded', 'voided');

  RETURN QUERY SELECT
    true,
    jsonb_build_object(
      'id', v_receipt.id,
      'sig_version', coalesce(v_receipt.sig_version, 1),
      'receipt_number', v_receipt.receipt_number,
      'location_name', v_receipt.location_name,
      'location_phone', v_receipt.location_phone,
      'location_email', v_receipt.location_email,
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


-- ----------------------------------------------------------------------------
-- 7. GDPR ACCOUNT DELETION (explicitly handle shop_audit_log + pos_terminals)
-- ----------------------------------------------------------------------------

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
  FROM public.profiles WHERE id = p_user_id;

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

  -- Anonymize audit log actor references before auth.users deletion
  UPDATE public.shop_audit_log
  SET actor_id = NULL, actor_name = 'Former user'
  WHERE actor_id = p_user_id;

  -- Detach user from any shop where they are a staff member
  DELETE FROM public.shop_members WHERE user_id = p_user_id;

  -- Anonymize staff issuer reference on receipts they issued
  UPDATE public.business_receipts
  SET issued_by_user_id = NULL, issued_by_name = 'Former staff'
  WHERE issued_by_user_id = p_user_id;

  -- Handle shops owned by this user
  FOR v_shop IN
    SELECT id, logo_path FROM public.shops WHERE owner_id = p_user_id
  LOOP
    DELETE FROM public.shop_invites WHERE shop_id = v_shop.id;
    DELETE FROM public.shop_members WHERE shop_id = v_shop.id;

    SELECT count(*) INTO v_shop_receipt_count
    FROM public.business_receipts WHERE shop_id = v_shop.id;

    IF v_shop_receipt_count = 0 THEN
      UPDATE public.receipts SET shop_id = NULL WHERE shop_id = v_shop.id;
      DELETE FROM public.pos_terminals WHERE shop_id = v_shop.id;
      DELETE FROM public.shop_audit_log WHERE shop_id = v_shop.id;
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


-- ----------------------------------------------------------------------------
-- 8. EMAIL-BASED INVITES WITH AUTO-DISCOVERY + NOTIFICATION + COMPOSITE FK FIX
-- ----------------------------------------------------------------------------

CREATE INDEX IF NOT EXISTS idx_shop_invites_lower_email_active
  ON public.shop_invites (lower(email))
  WHERE email IS NOT NULL AND accepted_at IS NULL AND revoked_at IS NULL;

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
  v_shop_name text;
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
  v_existing_user_id uuid;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'UNAUTHENTICATED'; END IF;

  SELECT actor_role, actor_name INTO v_caller_role, v_caller_name
  FROM public.resolve_shop_actor_info(p_shop_id, v_uid) LIMIT 1;

  IF v_caller_role IS NULL OR v_caller_role NOT IN ('owner', 'manager') THEN
    RAISE EXCEPTION 'SHOP_NOT_FOUND_OR_FORBIDDEN';
  END IF;

  IF v_caller_role = 'manager' AND (v_role <> 'cashier' OR v_all_locs IS TRUE) THEN
    RAISE EXCEPTION 'MANAGER_CAN_ONLY_INVITE_CASHIERS';
  END IF;

  IF v_role NOT IN ('manager', 'cashier') THEN RAISE EXCEPTION 'INVALID_ROLE'; END IF;
  IF char_length(v_name) < 1 OR char_length(v_name) > 120 THEN RAISE EXCEPTION 'INVALID_DISPLAY_NAME'; END IF;
  IF v_email IS NULL OR v_email !~ '^[^\s@]+@[^\s@]+\.[^\s@]+$' THEN
    RAISE EXCEPTION 'EMAIL_REQUIRED';
  END IF;

  SELECT s.shop_name INTO v_shop_name FROM public.shops s WHERE s.id = p_shop_id;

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

  -- Automatically revoke any previous unaccepted invite for the same email in this shop
  UPDATE public.shop_invites
  SET revoked_at = now()
  WHERE shop_id = p_shop_id
    AND lower(email) = v_email
    AND accepted_at IS NULL
    AND revoked_at IS NULL;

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

  -- If an existing Valuon user already has this email, notify them immediately
  SELECT u.id INTO v_existing_user_id
  FROM auth.users u
  WHERE lower(u.email) = v_email
    AND u.id <> v_uid
  LIMIT 1;

  IF v_existing_user_id IS NOT NULL THEN
    INSERT INTO public.notifications (user_id, type, severity, entity_type, entity_id, payload, dedupe_key)
    VALUES (
      v_existing_user_id,
      'shop_invite',
      'info',
      'shop_invite',
      v_invite.id::text,
      jsonb_build_object(
        'invite_id', v_invite.id,
        'shop_id', p_shop_id,
        'shop_name', COALESCE(v_shop_name, ''),
        'role', v_role,
        'display_name', v_name
      ),
      'shop_invite:' || v_invite.id::text
    )
    ON CONFLICT DO NOTHING;
  END IF;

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


-- Internal shared helper to finalize accepting a locked shop_invites row
CREATE OR REPLACE FUNCTION public._finalize_shop_invite_acceptance(
  p_inv public.shop_invites,
  p_uid uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
  v_user_email text;
  v_email_confirmed timestamptz;
  v_owner_id uuid;
  v_existing public.shop_members%rowtype;
  v_member public.shop_members%rowtype;
  v_active_members int;
  v_valid_locs uuid[];
  v_loc_id uuid;
BEGIN
  IF p_inv.revoked_at IS NOT NULL THEN RAISE EXCEPTION 'INVITE_REVOKED'; END IF;
  IF p_inv.accepted_at IS NOT NULL THEN RAISE EXCEPTION 'INVITE_ALREADY_ACCEPTED'; END IF;
  IF p_inv.expires_at <= now() THEN RAISE EXCEPTION 'INVITE_EXPIRED'; END IF;

  SELECT lower(btrim(email)), email_confirmed_at
  INTO v_user_email, v_email_confirmed
  FROM auth.users
  WHERE id = p_uid;

  IF v_user_email IS NULL OR v_email_confirmed IS NULL THEN
    RAISE EXCEPTION 'EMAIL_NOT_CONFIRMED';
  END IF;

  IF p_inv.email IS NOT NULL AND v_user_email <> lower(btrim(p_inv.email)) THEN
    RAISE EXCEPTION 'INVITE_EMAIL_MISMATCH';
  END IF;

  SELECT owner_id INTO v_owner_id FROM public.shops WHERE id = p_inv.shop_id;
  IF v_owner_id = p_uid THEN
    RAISE EXCEPTION 'ALREADY_OWNER';
  END IF;

  -- Prevent overwriting an already active member's role
  SELECT * INTO v_existing
  FROM public.shop_members
  WHERE shop_id = p_inv.shop_id AND user_id = p_uid
  FOR UPDATE;

  IF FOUND AND v_existing.status = 'active' THEN
    RAISE EXCEPTION 'ALREADY_ACTIVE_MEMBER';
  END IF;

  -- Re-check active staff limit
  SELECT count(*) INTO v_active_members
  FROM public.shop_members
  WHERE shop_id = p_inv.shop_id AND status = 'active';
  IF v_active_members >= 25 THEN
    RAISE EXCEPTION 'STAFF_LIMIT_REACHED';
  END IF;

  -- Re-check active (non-archived) locations
  IF NOT p_inv.all_locations THEN
    SELECT COALESCE(array_agg(l.id), ARRAY[]::uuid[])
    INTO v_valid_locs
    FROM public.shop_locations l
    WHERE l.shop_id = p_inv.shop_id
      AND l.archived_at IS NULL
      AND l.id = ANY(COALESCE(p_inv.location_ids, ARRAY[]::uuid[]));

    IF array_length(v_valid_locs, 1) IS NULL THEN
      RAISE EXCEPTION 'INVITE_LOCATIONS_ARCHIVED';
    END IF;
  END IF;

  INSERT INTO public.shop_members (
    shop_id, user_id, role, display_name, all_locations, status, invited_by
  ) VALUES (
    p_inv.shop_id, p_uid, p_inv.role, p_inv.display_name, p_inv.all_locations, 'active', p_inv.invited_by
  )
  ON CONFLICT (shop_id, user_id) DO UPDATE SET
    role = EXCLUDED.role,
    display_name = EXCLUDED.display_name,
    all_locations = EXCLUDED.all_locations,
    status = 'active',
    invited_by = EXCLUDED.invited_by
  RETURNING * INTO v_member;

  DELETE FROM public.shop_member_locations WHERE member_id = v_member.id;

  IF NOT p_inv.all_locations THEN
    FOREACH v_loc_id IN ARRAY v_valid_locs
    LOOP
      INSERT INTO public.shop_member_locations (shop_id, member_id, location_id)
      VALUES (p_inv.shop_id, v_member.id, v_loc_id)
      ON CONFLICT DO NOTHING;
    END LOOP;
  END IF;

  UPDATE public.shop_invites
  SET accepted_at = now(), accepted_by = p_uid
  WHERE id = p_inv.id;

  UPDATE public.notifications
  SET read_at = COALESCE(read_at, now())
  WHERE user_id = p_uid
    AND entity_type = 'shop_invite'
    AND entity_id = p_inv.id::text;

  INSERT INTO public.shop_audit_log (shop_id, actor_id, actor_name, actor_role, action, target_type, target_id, details)
  VALUES (
    p_inv.shop_id, p_uid, v_member.display_name, v_member.role,
    'member_joined', 'member', v_member.id::text,
    jsonb_build_object('role', v_member.role, 'invite_id', p_inv.id, 'email', v_user_email)
  );

  RETURN jsonb_build_object(
    'shop_id', v_member.shop_id,
    'member_id', v_member.id,
    'role', v_member.role,
    'display_name', v_member.display_name
  );
END;
$$;

REVOKE ALL ON FUNCTION public._finalize_shop_invite_acceptance(public.shop_invites, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public._finalize_shop_invite_acceptance(public.shop_invites, uuid) TO service_role;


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
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'UNAUTHENTICATED'; END IF;
  IF nullif(btrim(COALESCE(p_token, '')), '') IS NULL THEN RAISE EXCEPTION 'INVITE_INVALID'; END IF;

  v_hash := encode(extensions.digest(btrim(p_token), 'sha256'), 'hex');

  SELECT * INTO v_inv FROM public.shop_invites WHERE token_hash = v_hash FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'INVITE_NOT_FOUND'; END IF;

  RETURN public._finalize_shop_invite_acceptance(v_inv, v_uid);
END;
$$;

REVOKE ALL ON FUNCTION public.accept_shop_invite(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.accept_shop_invite(text) TO authenticated, service_role;


CREATE OR REPLACE FUNCTION public.accept_shop_invite_by_id(p_invite_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_inv public.shop_invites%rowtype;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'UNAUTHENTICATED'; END IF;
  IF p_invite_id IS NULL THEN RAISE EXCEPTION 'INVITE_INVALID'; END IF;

  SELECT * INTO v_inv FROM public.shop_invites WHERE id = p_invite_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'INVITE_NOT_FOUND'; END IF;

  RETURN public._finalize_shop_invite_acceptance(v_inv, v_uid);
END;
$$;

REVOKE ALL ON FUNCTION public.accept_shop_invite_by_id(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.accept_shop_invite_by_id(uuid) TO authenticated, service_role;


-- Update update_shop_member to include shop_id in shop_member_locations INSERT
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
  IF v_target.role = 'owner' THEN RAISE EXCEPTION 'CANNOT_MODIFY_OWNER'; END IF;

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
          INSERT INTO public.shop_member_locations (shop_id, member_id, location_id)
          VALUES (v_target.shop_id, v_target.id, v_loc_id)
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


-- Update get_my_business_context() to auto-surface pending_invites for confirmed email
CREATE OR REPLACE FUNCTION public.get_my_business_context()
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_user_email text;
  v_email_confirmed timestamptz;
  v_memberships jsonb := '[]'::jsonb;
  v_pending_invites jsonb := '[]'::jsonb;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'UNAUTHENTICATED'; END IF;

  SELECT lower(btrim(email)), email_confirmed_at
  INTO v_user_email, v_email_confirmed
  FROM auth.users
  WHERE id = v_uid;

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

  IF v_user_email IS NOT NULL AND v_email_confirmed IS NOT NULL THEN
    SELECT COALESCE(jsonb_agg(
      jsonb_build_object(
        'id', i.id,
        'shop_id', i.shop_id,
        'shop_name', s.shop_name,
        'logo_path', s.logo_path,
        'role', i.role,
        'display_name', i.display_name,
        'all_locations', i.all_locations,
        'location_names', COALESCE((
          SELECT jsonb_agg(l.name ORDER BY l.name)
          FROM public.shop_locations l
          WHERE l.shop_id = i.shop_id
            AND l.archived_at IS NULL
            AND (i.all_locations IS TRUE OR l.id = ANY(i.location_ids))
        ), '[]'::jsonb),
        'expires_at', i.expires_at,
        'created_at', i.created_at
      ) ORDER BY i.created_at DESC
    ), '[]'::jsonb)
    INTO v_pending_invites
    FROM public.shop_invites i
    JOIN public.shops s ON s.id = i.shop_id
    WHERE lower(btrim(i.email)) = v_user_email
      AND i.accepted_at IS NULL
      AND i.revoked_at IS NULL
      AND i.expires_at > now()
      AND s.owner_id IS DISTINCT FROM v_uid
      AND NOT EXISTS (
        SELECT 1 FROM public.shop_members m
        WHERE m.shop_id = i.shop_id AND m.user_id = v_uid AND m.status = 'active'
      );
  END IF;

  RETURN jsonb_build_object(
    'user_id', v_uid,
    'memberships', v_memberships,
    'pending_invites', v_pending_invites
  );
END;
$$;
