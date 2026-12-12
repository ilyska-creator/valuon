// supabase/functions/_shared/telegram-onboard.ts
// Shared helper for 1-click Telegram phone onboarding (used by both Mini App requestContact & Website Telegram Login).

export function normalizeE164(raw: string): string | null {
  const digits = String(raw || "").replace(/\D/g, "");
  if (digits.length < 7 || digits.length > 15) return null;
  return `+${digits}`;
}

export interface OnboardParams {
  tgUserId: number;
  phone: string;
  firstName?: string;
  lastName?: string;
  lang: string;
}

export type OnboardResult =
  | { ok: true; userId: string; email: string; isNew: boolean; boundCount: number; phone: string }
  | { ok: false; error: string };

// deno-lint-ignore no-explicit-any
async function bindPendingReceiptsForUser(admin: any, userId: string, normalizedPhone: string, email: string | null): Promise<number> {
  try {
    const { data: boundRows, error: bindErr } = await admin
      .from("business_receipts")
      .update({
        status: "verified",
        customer_user_id: userId,
      })
      .eq("status", "pending")
      .eq("customer_phone", normalizedPhone)
      .is("customer_user_id", null)
      .select("id");
    if (bindErr) {
      console.error("[telegram-onboard] bind receipts error:", bindErr.message);
      return 0;
    }
    const count = Array.isArray(boundRows) ? boundRows.length : 0;
    if (count > 0 && email && !email.endsWith("@telegram.valuon.local")) {
      const ids = boundRows.map((r: { id: string }) => r.id);
      await admin
        .from("business_receipts")
        .update({ customer_email: email })
        .in("id", ids)
        .is("customer_email", null);
    }
    return count;
  } catch (err) {
    console.error("[telegram-onboard] bind receipts unexpected error:", err);
    return 0;
  }
}

// deno-lint-ignore no-explicit-any
export async function findOrCreateTelegramAccount(admin: any, params: OnboardParams): Promise<OnboardResult> {
  const normalizedPhone = normalizeE164(params.phone);
  if (!normalizedPhone) return { ok: false, error: "invalid_phone" };

  const nowIso = new Date().toISOString();
  const tgUserId = Number(params.tgUserId);
  const firstName = String(params.firstName || "").trim().slice(0, 80) || null;
  const lastName = String(params.lastName || "").trim().slice(0, 80) || null;
  const lang = params.lang || "en";

  // 1. Check if this Telegram chat is already linked to a Valuon profile
  const { data: byChat } = await admin
    .from("profiles")
    .select("id, phone, phone_verified")
    .eq("telegram_chat_id", tgUserId)
    .maybeSingle();

  if (byChat?.id) {
    const { data: uData } = await admin.auth.admin.getUserById(byChat.id);
    const email = uData?.user?.email ? String(uData.user.email).trim().toLowerCase() : "";
    if (email) {
      let boundCount = 0;
      if (!byChat.phone_verified) {
        const { data: phoneConflict } = await admin
          .from("profiles")
          .select("id")
          .eq("phone", normalizedPhone)
          .eq("phone_verified", true)
          .neq("id", byChat.id)
          .maybeSingle();
        if (!phoneConflict) {
          await admin
            .from("profiles")
            .update({ phone: null, updated_at: nowIso })
            .eq("phone", normalizedPhone)
            .eq("phone_verified", false)
            .neq("id", byChat.id);
          await admin
            .from("profiles")
            .update({ phone: normalizedPhone, phone_verified: true, telegram_lang: lang, telegram_alerts: true, updated_at: nowIso })
            .eq("id", byChat.id);
          boundCount = await bindPendingReceiptsForUser(admin, String(byChat.id), normalizedPhone, email);
        }
      }
      return { ok: true, userId: String(byChat.id), email, isNew: false, boundCount, phone: normalizedPhone };
    }
  }

  // 2. Check if this verified phone already belongs to an existing Valuon account
  const { data: byPhone } = await admin
    .from("profiles")
    .select("id, telegram_chat_id")
    .eq("phone", normalizedPhone)
    .eq("phone_verified", true)
    .maybeSingle();

  if (byPhone?.id) {
    if (byPhone.telegram_chat_id && Number(byPhone.telegram_chat_id) !== tgUserId) {
      return { ok: false, error: "phone_taken" };
    }
    const { data: uData, error: uErr } = await admin.auth.admin.getUserById(byPhone.id);
    const email = uData?.user?.email ? String(uData.user.email).trim().toLowerCase() : "";
    if (uErr || !email) {
      return { ok: false, error: "user_lookup_failed" };
    }

    await admin
      .from("profiles")
      .update({
        telegram_chat_id: tgUserId,
        telegram_lang: lang,
        telegram_alerts: true,
        updated_at: nowIso,
      })
      .eq("id", byPhone.id);

    const boundCount = await bindPendingReceiptsForUser(admin, String(byPhone.id), normalizedPhone, email);
    return { ok: true, userId: String(byPhone.id), email, isNew: false, boundCount, phone: normalizedPhone };
  }

  // 3. New buyer — create passwordless Telegram-backed Supabase Auth user with synthetic email
  const syntheticEmail = `tg_${tgUserId}@telegram.valuon.local`;
  let userId = "";
  let isNew = true;

  const { data: created, error: createErr } = await admin.auth.admin.createUser({
    email: syntheticEmail,
    email_confirm: true,
    user_metadata: {
      first_name: firstName || "",
      last_name: lastName || "",
      phone: normalizedPhone,
      tg_only: true,
    },
  });

  if (createErr || !created?.user?.id) {
    // Handle edge case / race condition where synthetic email user was just created concurrently
    let existingProf: { id?: string } | null = null;
    for (let attempt = 0; attempt < 2; attempt++) {
      const { data } = await admin
        .from("profiles")
        .select("id")
        .eq("email", syntheticEmail)
        .maybeSingle();
      if (data?.id) {
        existingProf = data;
        break;
      }
      if (attempt === 0) await new Promise((r) => setTimeout(r, 250));
    }
    if (existingProf?.id) {
      userId = String(existingProf.id);
      isNew = false;
    } else {
      console.error("[telegram-onboard] createUser failed:", createErr?.message);
      return { ok: false, error: "create_user_failed" };
    }
  } else {
    userId = String(created.user.id);
  }

  // Clear any stale unverified phone claim before binding verified phone
  await admin
    .from("profiles")
    .update({ phone: null, updated_at: nowIso })
    .eq("phone", normalizedPhone)
    .eq("phone_verified", false)
    .neq("id", userId);

  const { error: upsertErr } = await admin
    .from("profiles")
    .upsert(
      {
        id: userId,
        email: syntheticEmail,
        first_name: firstName,
        last_name: lastName,
        phone: normalizedPhone,
        phone_verified: true,
        telegram_chat_id: tgUserId,
        telegram_lang: lang,
        telegram_alerts: true,
        updated_at: nowIso,
      },
      { onConflict: "id" },
    );

  if (upsertErr) {
    console.error("[telegram-onboard] profile upsert failed:", upsertErr.message);
    return { ok: false, error: "db_error" };
  }

  const boundCount = await bindPendingReceiptsForUser(admin, userId, normalizedPhone, syntheticEmail);

  // For newly registered Telegram-only accounts, create two separate in-app notifications:
  // 1) link email, 2) set password — so they never lose access to their account.
  if (isNew) {
    try {
      await admin.from("notifications").upsert(
        [
          {
            user_id: userId,
            type: "setup_email",
            severity: "warning",
            entity_type: "profile",
            entity_id: userId,
            dedupe_key: `setup_email:${userId}`,
            payload: {},
            push_sent_at: nowIso,
          },
          {
            user_id: userId,
            type: "setup_password",
            severity: "warning",
            entity_type: "profile",
            entity_id: userId,
            dedupe_key: `setup_password:${userId}`,
            payload: {},
            push_sent_at: nowIso,
          },
        ],
        { onConflict: "user_id,dedupe_key", ignoreDuplicates: true },
      );
    } catch (notifErr) {
      console.error("[telegram-onboard] setup notifications insert failed:", notifErr);
    }
  }

  return { ok: true, userId, email: syntheticEmail, isNew, boundCount, phone: normalizedPhone };
}
