-- Fix 1: prevent_receipt_events_mutation() referenced non-existent NEW.items_delta
-- instead of public.receipt_events.items_snapshot, which caused GDPR account deletion
-- (gdpr_prepare_account_deletion -> UPDATE receipt_events SET actor_id = NULL) to crash
-- for merchants who had any refund/void events.
--
-- Fix 2: Capture RLS policies and unique/query indexes for shop_integrations and
-- ecom_webhook_events in migrations so fresh staging/DR databases match production.

CREATE OR REPLACE FUNCTION public.prevent_receipt_events_mutation()
RETURNS trigger
LANGUAGE plpgsql
SET search_path TO 'public'
AS $function$
BEGIN
  IF TG_OP = 'UPDATE'
     AND current_setting('valuon.gdpr_erasure', true) = 'on'
     AND NEW.actor_id IS NULL
     AND NEW.id IS NOT DISTINCT FROM OLD.id
     AND NEW.receipt_id IS NOT DISTINCT FROM OLD.receipt_id
     AND NEW.event_type IS NOT DISTINCT FROM OLD.event_type
     AND NEW.reason IS NOT DISTINCT FROM OLD.reason
     AND NEW.amount_delta IS NOT DISTINCT FROM OLD.amount_delta
     AND NEW.items_snapshot IS NOT DISTINCT FROM OLD.items_snapshot
     AND NEW.created_at IS NOT DISTINCT FROM OLD.created_at THEN
    RETURN NEW;
  END IF;

  RAISE EXCEPTION 'RECEIPT_EVENTS_APPEND_ONLY: audit log records cannot be modified or deleted';
END;
$function$;

REVOKE EXECUTE ON FUNCTION public.prevent_receipt_events_mutation() FROM PUBLIC, anon, authenticated;

-- Idempotent RLS & indexes for shop_integrations and ecom_webhook_events
ALTER TABLE public.shop_integrations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ecom_webhook_events ENABLE ROW LEVEL SECURITY;

CREATE UNIQUE INDEX IF NOT EXISTS shop_integrations_shop_id_provider_key
  ON public.shop_integrations USING btree (shop_id, provider);

CREATE UNIQUE INDEX IF NOT EXISTS shop_integrations_webhook_token_key
  ON public.shop_integrations USING btree (webhook_token);

CREATE INDEX IF NOT EXISTS idx_shop_integrations_shop_id
  ON public.shop_integrations USING btree (shop_id);

CREATE INDEX IF NOT EXISTS idx_ecom_webhook_events_created_at
  ON public.ecom_webhook_events USING btree (created_at);

CREATE INDEX IF NOT EXISTS idx_ecom_webhook_events_shop_provider_created
  ON public.ecom_webhook_events USING btree (shop_id, provider, created_at DESC);

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public'
      AND tablename = 'shop_integrations'
      AND policyname = 'shop_integrations_owner_all'
  ) THEN
    CREATE POLICY shop_integrations_owner_all
      ON public.shop_integrations
      AS PERMISSIVE
      FOR ALL
      TO authenticated
      USING (
        EXISTS (
          SELECT 1
          FROM public.shops s
          WHERE s.id = shop_integrations.shop_id
            AND s.owner_id = (SELECT auth.uid())
        )
      )
      WITH CHECK (
        EXISTS (
          SELECT 1
          FROM public.shops s
          WHERE s.id = shop_integrations.shop_id
            AND s.owner_id = (SELECT auth.uid())
        )
      );
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public'
      AND tablename = 'ecom_webhook_events'
      AND policyname = 'ecom_webhook_events_owner_select'
  ) THEN
    CREATE POLICY ecom_webhook_events_owner_select
      ON public.ecom_webhook_events
      AS PERMISSIVE
      FOR SELECT
      TO authenticated
      USING (
        EXISTS (
          SELECT 1
          FROM public.shops s
          WHERE s.id = ecom_webhook_events.shop_id
            AND s.owner_id = (SELECT auth.uid())
        )
      );
  END IF;
END $$;
