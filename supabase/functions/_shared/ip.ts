// supabase/functions/_shared/ip.ts
//
// Trusted client IP extraction for Valuon Edge Functions.
// Only trusts cf-connecting-ip when cf-ray is also present, and otherwise takes
// the rightmost proxy-appended entry from x-forwarded-for (avoiding spoofed leftmost entries).

export function extractClientIp(req: Request): string | null {
  const cfRay = (req.headers.get("cf-ray") || "").trim();
  const cfIp = (req.headers.get("cf-connecting-ip") || "").trim();
  if (cfRay && cfIp) {
    return cfIp;
  }

  const xff = (req.headers.get("x-forwarded-for") || "").trim();
  if (xff) {
    const parts = xff
      .split(",")
      .map((p) => p.trim())
      .filter(Boolean);
    if (parts.length > 0) {
      return parts[parts.length - 1];
    }
  }

  const realIp = (req.headers.get("x-real-ip") || "").trim();
  return realIp || null;
}
