-- 1.4.0 : journal d'audit des actions d'administration (qui a fait quoi, sur quoi, quand).
-- Table nouvelle : rien à convertir dans les données existantes. Écriture seule (comme progressions, tentatives et certificats).
-- Pas de clé étrangère : le journal doit survivre à tout, et ne contient jamais de mot de passe.

CREATE TABLE audit_log (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  acteur_id   TEXT NOT NULL,
  acteur_nom  TEXT NOT NULL,
  acteur_role TEXT NOT NULL CHECK (acteur_role IN ('admin', 'instructeur', 'apprenant', 'auditeur')),
  action      TEXT NOT NULL CHECK (length(action) BETWEEN 1 AND 40),
  cible       TEXT NOT NULL,
  cible_id    TEXT NOT NULL,
  course_id   UUID,
  detail      TEXT NOT NULL DEFAULT '',
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX audit_log_course_idx ON audit_log (course_id);
CREATE INDEX audit_log_created_idx ON audit_log (created_at);
CREATE TRIGGER audit_log_append_only BEFORE UPDATE OR DELETE ON audit_log FOR EACH ROW EXECUTE FUNCTION lms_append_only();
