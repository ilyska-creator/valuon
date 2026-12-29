-- ============================================================================
-- Stage 8.8: Block activating (or inserting active) POS terminals in archived locations
-- ============================================================================

CREATE OR REPLACE FUNCTION public.guard_and_audit_pos_terminal()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_actor record;
  v_loc_archived timestamptz;
BEGIN
  IF TG_OP = 'UPDATE' AND v_uid IS NOT NULL THEN
    IF NEW.location_id IS DISTINCT FROM OLD.location_id THEN
      IF NOT public.is_shop_owner(NEW.shop_id, v_uid) THEN
        RAISE EXCEPTION 'ONLY_OWNER_CAN_TRANSFER_TERMINAL';
      END IF;
    END IF;
  END IF;

  -- Block activating a terminal (or creating an active terminal) bound to an archived location
  IF NEW.is_active IS TRUE AND NEW.location_id IS NOT NULL THEN
    SELECT l.archived_at INTO v_loc_archived
    FROM public.shop_locations l
    WHERE l.id = NEW.location_id AND l.shop_id = NEW.shop_id;

    IF NOT FOUND OR v_loc_archived IS NOT NULL THEN
      RAISE EXCEPTION 'CANNOT_ACTIVATE_TERMINAL_IN_ARCHIVED_LOCATION';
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
