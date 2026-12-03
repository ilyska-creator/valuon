-- Allow one-time backfill of customer_email on phone-only receipts when binding to a verified user account,
-- while preserving strict immutability once customer_email is set (except under GDPR erasure).

CREATE OR REPLACE FUNCTION public.business_receipts_protect_issued_fields()
RETURNS trigger
LANGUAGE plpgsql
SET search_path TO 'public', 'pg_temp'
AS $function$
declare
  v_gdpr_erasure boolean := (current_setting('valuon.gdpr_erasure', true) = 'on');
  v_email_backfill boolean := (
    nullif(btrim(coalesce(old.customer_email, '')), '') is null
    and new.customer_email is not null
    and new.customer_user_id is not null
  );
begin
  if new.shop_id is distinct from old.shop_id
     or (new.customer_email is distinct from old.customer_email
         and not (v_gdpr_erasure and new.customer_email is null)
         and not v_email_backfill)
     or new.net_total is distinct from old.net_total
     or new.vat_amount is distinct from old.vat_amount
     or new.gross_total is distinct from old.gross_total
     or new.purchase_date is distinct from old.purchase_date
     or new.payment_method is distinct from old.payment_method
     or new.fiscal_hash is distinct from old.fiscal_hash
     or new.shop_name is distinct from old.shop_name
     or new.tax_id is distinct from old.tax_id
     or new.address is distinct from old.address
     or new.receipt_number is distinct from old.receipt_number
     or new.logo_path is distinct from old.logo_path
     or new.country is distinct from old.country
     or new.pos_terminal_id is distinct from old.pos_terminal_id
     or new.pos_serial is distinct from old.pos_serial
     or new.currency is distinct from old.currency
  then
    raise exception 'business_receipts: issued receipts are immutable except for status';
  end if;
  return new;
end;
$function$;

CREATE OR REPLACE FUNCTION public.enforce_business_receipt_immutability()
RETURNS trigger
LANGUAGE plpgsql
SET search_path TO 'public'
AS $function$
DECLARE
  v_gdpr_erasure boolean := (current_setting('valuon.gdpr_erasure', true) = 'on');
  v_email_backfill boolean := (
    NULLIF(btrim(COALESCE(OLD.customer_email, '')), '') IS NULL
    AND NEW.customer_email IS NOT NULL
    AND NEW.customer_user_id IS NOT NULL
  );
BEGIN
  IF NEW.id IS DISTINCT FROM OLD.id
     OR NEW.shop_id IS DISTINCT FROM OLD.shop_id
     OR NEW.receipt_number IS DISTINCT FROM OLD.receipt_number
     OR (NEW.customer_email IS DISTINCT FROM OLD.customer_email
         AND NOT (v_gdpr_erasure AND NEW.customer_email IS NULL)
         AND NOT v_email_backfill)
     OR NEW.purchase_date IS DISTINCT FROM OLD.purchase_date
     OR NEW.payment_method IS DISTINCT FROM OLD.payment_method
     OR NEW.net_total IS DISTINCT FROM OLD.net_total
     OR NEW.vat_amount IS DISTINCT FROM OLD.vat_amount
     OR NEW.gross_total IS DISTINCT FROM OLD.gross_total
     OR NEW.currency IS DISTINCT FROM OLD.currency
     OR NEW.fiscal_hash IS DISTINCT FROM OLD.fiscal_hash
     OR NEW.shop_name IS DISTINCT FROM OLD.shop_name
     OR NEW.pos_terminal_id IS DISTINCT FROM OLD.pos_terminal_id
     OR NEW.pos_serial IS DISTINCT FROM OLD.pos_serial
     OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'RECEIPT_IMMUTABLE: financial and identity fields of an issued receipt cannot be modified';
  END IF;

  IF OLD.lifecycle_status IN ('voided', 'refunded')
     AND NEW.lifecycle_status IS DISTINCT FROM OLD.lifecycle_status THEN
    RAISE EXCEPTION 'RECEIPT_ALREADY_CLOSED: terminal receipt status cannot be reverted';
  END IF;

  RETURN NEW;
END;
$function$;
