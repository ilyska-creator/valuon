-- Enable Realtime for business_receipts (live Walk-in QR claim status on cashier screen)
-- and add 'receipt_claimed' notification for the shop owner when a buyer claims a Walk-in QR receipt.

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_publication_tables
    WHERE pubname = 'supabase_realtime'
      AND schemaname = 'public'
      AND tablename = 'business_receipts'
  ) THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.business_receipts;
  END IF;
END;
$$;

ALTER TABLE public.notifications
  DROP CONSTRAINT IF EXISTS notifications_type_check;

ALTER TABLE public.notifications
  ADD CONSTRAINT notifications_type_check CHECK (
    type = ANY (ARRAY[
      'receipt_issued'::text,
      'receipt_claimed'::text,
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
    ])
  );

CREATE OR REPLACE FUNCTION public.trg_notify_business_receipt_bound()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  v_type text;
  v_severity text;
  v_dedupe text;
  v_shop_owner_id uuid;
BEGIN
  IF NEW.customer_user_id IS NULL THEN
    RETURN NEW;
  END IF;

  IF TG_OP = 'UPDATE' AND OLD.customer_user_id IS NOT NULL THEN
    RETURN NEW;
  END IF;

  IF NEW.lifecycle_status IN ('voided', 'refunded', 'partially_refunded') THEN
    v_type := CASE NEW.lifecycle_status
      WHEN 'voided' THEN 'receipt_voided'
      WHEN 'refunded' THEN 'receipt_refunded'
      ELSE 'receipt_partially_refunded'
    END;
    v_severity := CASE WHEN NEW.lifecycle_status = 'voided' THEN 'danger' ELSE 'warning' END;
    v_dedupe := 'receipt_bound_lc:' || NEW.id::text || ':' || NEW.lifecycle_status;

    INSERT INTO public.notifications (
      user_id, type, severity, entity_type, entity_id, payload, dedupe_key
    ) VALUES (
      NEW.customer_user_id,
      v_type,
      v_severity,
      'business_receipt',
      NEW.id::text,
      jsonb_build_object(
        'receipt_id', NEW.id,
        'receipt_number', NEW.receipt_number,
        'shop_name', NEW.shop_name,
        'gross_total', NEW.gross_total,
        'refunded_amount', NEW.refunded_amount,
        'currency', NEW.currency,
        'reason', NEW.status_reason,
        'status_changed_at', COALESCE(NEW.status_changed_at, NEW.created_at)
      ),
      v_dedupe
    )
    ON CONFLICT (user_id, dedupe_key) WHERE dedupe_key IS NOT NULL DO NOTHING;
  ELSE
    INSERT INTO public.notifications (
      user_id, type, severity, entity_type, entity_id, payload, dedupe_key
    ) VALUES (
      NEW.customer_user_id,
      'receipt_issued',
      'success',
      'business_receipt',
      NEW.id::text,
      jsonb_build_object(
        'receipt_id', NEW.id,
        'receipt_number', NEW.receipt_number,
        'shop_name', NEW.shop_name,
        'gross_total', NEW.gross_total,
        'currency', NEW.currency,
        'purchase_date', NEW.purchase_date
      ),
      'receipt_issued:' || NEW.id::text
    )
    ON CONFLICT (user_id, dedupe_key) WHERE dedupe_key IS NOT NULL DO NOTHING;

    -- Notify shop owner when a Walk-in QR receipt is claimed by a buyer
    IF TG_OP = 'UPDATE' AND NEW.claimed_at IS NOT NULL THEN
      SELECT s.owner_id INTO v_shop_owner_id
      FROM public.shops s
      WHERE s.id = NEW.shop_id;

      IF v_shop_owner_id IS NOT NULL THEN
        INSERT INTO public.notifications (
          user_id, type, severity, entity_type, entity_id, payload, dedupe_key
        ) VALUES (
          v_shop_owner_id,
          'receipt_claimed',
          'success',
          'business_receipt',
          NEW.id::text,
          jsonb_build_object(
            'receipt_id', NEW.id,
            'receipt_number', NEW.receipt_number,
            'shop_name', NEW.shop_name,
            'gross_total', NEW.gross_total,
            'currency', NEW.currency,
            'customer_email', NEW.customer_email,
            'claimed_at', NEW.claimed_at
          ),
          'receipt_claimed:' || NEW.id::text
        )
        ON CONFLICT (user_id, dedupe_key) WHERE dedupe_key IS NOT NULL DO NOTHING;
      END IF;
    END IF;
  END IF;

  RETURN NEW;
END;
$function$;
