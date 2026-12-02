-- Allow 'profile' entity_type and 'phone_linked' / 'phone_unlinked' notification types,
-- and automatically log a notification whenever a user links or removes their phone number.

ALTER TABLE public.notifications
  DROP CONSTRAINT IF EXISTS notifications_entity_type_check;

ALTER TABLE public.notifications
  ADD CONSTRAINT notifications_entity_type_check
  CHECK (entity_type = ANY (ARRAY['business_receipt'::text, 'receipt_item'::text, 'item'::text, 'profile'::text]));

ALTER TABLE public.notifications
  DROP CONSTRAINT IF EXISTS notifications_type_check;

ALTER TABLE public.notifications
  ADD CONSTRAINT notifications_type_check
  CHECK (type = ANY (ARRAY[
    'receipt_issued'::text,
    'receipt_voided'::text,
    'receipt_refunded'::text,
    'receipt_partially_refunded'::text,
    'warranty_expiring_30d'::text,
    'warranty_expiring_7d'::text,
    'warranty_expiring_today'::text,
    'warranty_expired'::text,
    'weekly_digest'::text,
    'phone_linked'::text,
    'phone_unlinked'::text
  ]));

CREATE OR REPLACE FUNCTION public.notify_profile_phone_change()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
BEGIN
  IF NEW.phone_verified IS TRUE
     AND NEW.phone IS NOT NULL
     AND (OLD.phone_verified IS DISTINCT FROM TRUE OR OLD.phone IS DISTINCT FROM NEW.phone) THEN
    INSERT INTO public.notifications (user_id, type, severity, entity_type, entity_id, payload)
    VALUES (
      NEW.id,
      'phone_linked',
      'success',
      'profile',
      NEW.id::text,
      jsonb_build_object('phone', NEW.phone)
    );
  ELSIF OLD.phone IS NOT NULL AND NEW.phone IS NULL THEN
    INSERT INTO public.notifications (user_id, type, severity, entity_type, entity_id, payload)
    VALUES (
      NEW.id,
      'phone_unlinked',
      'info',
      'profile',
      NEW.id::text,
      jsonb_build_object('phone', OLD.phone)
    );
  END IF;
  RETURN NEW;
END;
$function$;

DROP TRIGGER IF EXISTS trg_notify_profile_phone_change ON public.profiles;
CREATE TRIGGER trg_notify_profile_phone_change
  AFTER UPDATE OF phone, phone_verified ON public.profiles
  FOR EACH ROW
  EXECUTE FUNCTION public.notify_profile_phone_change();
