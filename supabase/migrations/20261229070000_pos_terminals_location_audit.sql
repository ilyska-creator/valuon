-- ============================================================================
-- Stage 8.5: POS Terminals (Cash Registers) — Safe Archive/Delete, Toggle,
--            Manager Transfer Guard, and Audit Logging
-- ============================================================================

-- 1. Trigger guard: prevent managers from transferring a terminal to another branch,
--    and log create/update events into shop_audit_log.
CREATE OR REPLACE FUNCTION public.guard_and_audit_pos_terminal()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_actor record;
BEGIN
  IF TG_OP = 'UPDATE' AND v_uid IS NOT NULL THEN
    IF NEW.location_id IS DISTINCT FROM OLD.location_id THEN
      IF NOT public.is_shop_owner(NEW.shop_id, v_uid) THEN
        RAISE EXCEPTION 'ONLY_OWNER_CAN_TRANSFER_TERMINAL';
      END IF;
    END IF;
  END IF;

  IF v_uid IS NOT NULL THEN
    SELECT actor_role, actor_name INTO v_actor
    FROM public.resolve_shop_actor_info(NEW.shop_id, v_uid) LIMIT 1;

    IF TG_OP = 'INSERT' THEN
      INSERT INTO public.shop_audit_log (shop_id, actor_id, actor_name, actor_role, action, target_type, target_id, details)
      VALUES (
        NEW.shop_id, v_uid, COALESCE(v_actor.actor_name, 'Owner'), COALESCE(v_actor.actor_role, 'owner'),
        'pos_terminal_created', 'pos_terminal', NEW.id::text,
        jsonb_build_object('name', NEW.name, 'serial_number', NEW.serial_number, 'location_id', NEW.location_id)
      );
    ELSIF TG_OP = 'UPDATE' AND (
      OLD.name IS DISTINCT FROM NEW.name
      OR OLD.serial_number IS DISTINCT FROM NEW.serial_number
      OR OLD.model IS DISTINCT FROM NEW.model
      OR OLD.location IS DISTINCT FROM NEW.location
      OR OLD.location_id IS DISTINCT FROM NEW.location_id
      OR OLD.is_active IS DISTINCT FROM NEW.is_active
    ) THEN
      INSERT INTO public.shop_audit_log (shop_id, actor_id, actor_name, actor_role, action, target_type, target_id, details)
      VALUES (
        NEW.shop_id, v_uid, COALESCE(v_actor.actor_name, 'Owner'), COALESCE(v_actor.actor_role, 'owner'),
        CASE
          WHEN OLD.is_active IS TRUE AND NEW.is_active IS FALSE THEN 'pos_terminal_deactivated'
          WHEN OLD.is_active IS FALSE AND NEW.is_active IS TRUE THEN 'pos_terminal_activated'
          ELSE 'pos_terminal_updated'
        END,
        'pos_terminal', NEW.id::text,
        jsonb_build_object(
          'name', NEW.name,
          'serial_number', NEW.serial_number,
          'location_id', NEW.location_id,
          'is_active', NEW.is_active
        )
      );
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_guard_and_audit_pos_terminal ON public.pos_terminals;
CREATE TRIGGER trg_guard_and_audit_pos_terminal
  BEFORE UPDATE OR INSERT ON public.pos_terminals
  FOR EACH ROW
  EXECUTE FUNCTION public.guard_and_audit_pos_terminal();

-- 2. Safe delete-or-archive RPC: never physically deletes a terminal referenced by any receipt.
CREATE OR REPLACE FUNCTION public.manage_pos_terminal_delete_or_archive(
  p_terminal_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_term public.pos_terminals%rowtype;
  v_is_used boolean;
  v_actor record;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'UNAUTHENTICATED'; END IF;

  SELECT * INTO v_term FROM public.pos_terminals WHERE id = p_terminal_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'TERMINAL_NOT_FOUND'; END IF;

  IF NOT public.is_shop_owner(v_term.shop_id, v_uid) THEN
    IF v_term.location_id IS NULL OR NOT public.user_can_access_location(v_term.shop_id, v_term.location_id, v_uid, ARRAY['manager']) THEN
      RAISE EXCEPTION 'TERMINAL_FORBIDDEN';
    END IF;
  END IF;

  SELECT EXISTS (
    SELECT 1 FROM public.business_receipts WHERE pos_terminal_id = p_terminal_id
  ) INTO v_is_used;

  IF v_is_used THEN
    UPDATE public.pos_terminals SET is_active = false WHERE id = p_terminal_id;
    RETURN jsonb_build_object('action', 'archived', 'terminal_id', p_terminal_id);
  END IF;

  -- Only owner can physically delete an unused terminal; managers deactivate
  IF NOT public.is_shop_owner(v_term.shop_id, v_uid) THEN
    UPDATE public.pos_terminals SET is_active = false WHERE id = p_terminal_id;
    RETURN jsonb_build_object('action', 'archived', 'terminal_id', p_terminal_id);
  END IF;

  SELECT actor_role, actor_name INTO v_actor
  FROM public.resolve_shop_actor_info(v_term.shop_id, v_uid) LIMIT 1;

  DELETE FROM public.pos_terminals WHERE id = p_terminal_id;

  INSERT INTO public.shop_audit_log (shop_id, actor_id, actor_name, actor_role, action, target_type, target_id, details)
  VALUES (
    v_term.shop_id, v_uid, COALESCE(v_actor.actor_name, 'Owner'), 'owner',
    'pos_terminal_deleted', 'pos_terminal', p_terminal_id::text,
    jsonb_build_object('name', v_term.name, 'serial_number', v_term.serial_number, 'location_id', v_term.location_id)
  );

  RETURN jsonb_build_object('action', 'deleted', 'terminal_id', p_terminal_id);
END;
$$;

REVOKE ALL ON FUNCTION public.manage_pos_terminal_delete_or_archive(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.manage_pos_terminal_delete_or_archive(uuid) TO authenticated;
