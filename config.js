/* Diesel Converter — Supabase configuration.
   Publishable key by design (same key already used as fallback in the
   user's ai-cv-builder source). Security comes from the table's Row
   Level Security rules. NEVER put a service-role key in this file. */
window.DIESEL_CONFIG = {
  SUPABASE_URL: "https://bewxefxjbvbumajflhfw.supabase.co",
  SUPABASE_ANON_KEY: "sb_publishable_HcJP12XHbtaBbskA8PwJRA_0GS-xNa3",
  CONTACT: "923098851445",
  ADMIN_EMAIL: "a.m.a63425@gmail.com",
  // Web Push public key (private key sirf server secret mein hai)
  VAPID_PUBLIC_KEY: "BGRylEJrXInXLLDragjpLEI-UxzMvuz_bhn2TEsLxaGH8zE-nR0QjYOw_NMCeFFt5WX6VjdEotVxhauhEghi-UU"
};
