-- Harden RBAC helper functions so authenticated callers can never probe another user_id
-- (RLS always passes auth.uid(); service_role has auth.uid() IS NULL and passes p_user_id).

CREATE OR REPLACE FUNCTION public.is_shop_owner(p_shop_id uuid, p_user_id uuid DEFAULT auth.uid())
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $$
  SELECT CASE
    WHEN auth.uid() IS NOT NULL AND p_user_id IS DISTINCT FROM auth.uid() THEN false
    ELSE EXISTS (
      SELECT 1
      FROM public.shops s
      WHERE s.id = p_shop_id
        AND s.owner_id = COALESCE(auth.uid(), p_user_id)
    )
  END;
$$;

CREATE OR REPLACE FUNCTION public.get_shop_member_role(p_shop_id uuid, p_user_id uuid DEFAULT auth.uid())
RETURNS text
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $$
  SELECT CASE
    WHEN auth.uid() IS NOT NULL AND p_user_id IS DISTINCT FROM auth.uid() THEN NULL
    WHEN EXISTS (
      SELECT 1 FROM public.shops s WHERE s.id = p_shop_id AND s.owner_id = COALESCE(auth.uid(), p_user_id)
    ) THEN 'owner'
    ELSE (
      SELECT m.role
      FROM public.shop_members m
      WHERE m.shop_id = p_shop_id
        AND m.user_id = COALESCE(auth.uid(), p_user_id)
        AND m.status = 'active'
      LIMIT 1
    )
  END;
$$;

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
  SELECT CASE
    WHEN auth.uid() IS NOT NULL AND p_user_id IS DISTINCT FROM auth.uid() THEN false
    ELSE COALESCE(public.get_shop_member_role(p_shop_id, COALESCE(auth.uid(), p_user_id)) = ANY(p_roles), false)
  END;
$$;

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
  v_uid uuid := COALESCE(auth.uid(), p_user_id);
  v_member record;
BEGIN
  IF auth.uid() IS NOT NULL AND p_user_id IS DISTINCT FROM auth.uid() THEN
    RETURN false;
  END IF;

  IF v_uid IS NULL OR p_shop_id IS NULL THEN
    RETURN false;
  END IF;

  IF 'owner' = ANY(p_roles) AND EXISTS (
    SELECT 1 FROM public.shops s WHERE s.id = p_shop_id AND s.owner_id = v_uid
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
    AND m.user_id = v_uid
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
  v_uid uuid := COALESCE(auth.uid(), p_user_id);
  v_member record;
  v_ids uuid[];
BEGIN
  IF auth.uid() IS NOT NULL AND p_user_id IS DISTINCT FROM auth.uid() THEN
    RETURN ARRAY[]::uuid[];
  END IF;

  IF v_uid IS NULL OR p_shop_id IS NULL THEN
    RETURN ARRAY[]::uuid[];
  END IF;

  IF EXISTS (SELECT 1 FROM public.shops s WHERE s.id = p_shop_id AND s.owner_id = v_uid) THEN
    RETURN NULL;
  END IF;

  SELECT m.id, m.all_locations
  INTO v_member
  FROM public.shop_members m
  WHERE m.shop_id = p_shop_id
    AND m.user_id = v_uid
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
