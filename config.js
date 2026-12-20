// Konfiguration – hier die Supabase-Zugangsdaten eintragen (siehe README.md).
// Der "anon public"-Key ist für den Browser gedacht und darf hier stehen.
// Die Sicherheit kommt von Row Level Security (supabase/schema.sql), NICHT vom Geheimhalten des Keys.
// Niemals den "service_role"-Key eintragen!
//
// Leer lassen = lokaler Testmodus (Daten nur in diesem Browser, keine Synchronisierung).
window.ATP_CONFIG = {
  SUPABASE_URL: "https://hucexslgghxaoweteblq.supabase.co",
  SUPABASE_ANON_KEY: "sb_publishable_-bqVp6Zp4h6X4Pi0bzc-rg_yNOcBLGI"
};
