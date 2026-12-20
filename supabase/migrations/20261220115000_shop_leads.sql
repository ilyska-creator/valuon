-- Concierge shop onboarding leads & private pricelist uploads from /repair-shops
-- Accessed exclusively via submit-shop-lead Edge Function (service_role).

CREATE TABLE IF NOT EXISTS public.shop_leads (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    shop_name text NOT NULL,
    email text NOT NULL,
    notes text,
    pricelist_path text,
    pricelist_name text,
    lang text NOT NULL DEFAULT 'en',
    source text NOT NULL DEFAULT 'repair-shops',
    ip_hash text,
    status text NOT NULL DEFAULT 'new' CHECK (status IN ('new', 'contacted', 'imported', 'archived')),
    created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_shop_leads_created_at ON public.shop_leads (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_shop_leads_ip_created ON public.shop_leads (ip_hash, created_at DESC);

ALTER TABLE public.shop_leads ENABLE ROW LEVEL SECURITY;

-- Private storage bucket for uploaded repair shop price lists (photos, PDF, CSV, XLSX)
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES (
    'lead-pricelists',
    'lead-pricelists',
    false,
    10485760,
    ARRAY[
        'image/jpeg',
        'image/png',
        'image/webp',
        'application/pdf',
        'text/csv',
        'text/plain',
        'application/vnd.ms-excel',
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
    ]
)
ON CONFLICT (id) DO UPDATE SET
    public = false,
    file_size_limit = 10485760;
