-- Allow setup_email and setup_password in-app notifications for Telegram-registered accounts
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
      'phone_unlinked'::text,
      'setup_email'::text,
      'setup_password'::text
    ])
  );
