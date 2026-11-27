-- 1.4.0 : contenu principal d'une leçon = fichier téléversé (PDF ou Word).
-- Nouveau type de leçon « fichier » : `contenu` contient l'identifiant du fichier (table fichiers), jamais une adresse.
-- Les leçons existantes (texte / video / lien) ne changent pas.

DO $$
DECLARE c record;
BEGIN
  -- Retire les anciennes contraintes sur le type et sur l'adresse https (noms générés automatiquement) ; celles des médias restent.
  FOR c IN
    SELECT conname FROM pg_constraint
    WHERE conrelid = 'lessons'::regclass AND contype = 'c' AND conname NOT LIKE 'lessons_medias%'
      AND (pg_get_constraintdef(oid) ~ '\mtype\M' OR pg_get_constraintdef(oid) ~ '\mcontenu\M')
  LOOP
    EXECUTE format('ALTER TABLE lessons DROP CONSTRAINT %I', c.conname);
  END LOOP;
END $$;

ALTER TABLE lessons ADD CONSTRAINT lessons_type_check CHECK (type IN ('texte', 'video', 'lien', 'fichier'));
ALTER TABLE lessons ADD CONSTRAINT lessons_contenu_check CHECK (
  type = 'texte'
  OR (type IN ('video', 'lien') AND contenu ~ '^https://')
  OR (type = 'fichier' AND contenu ~ '^[A-Za-z0-9_-]{1,64}$')   -- identifiant d'un fichier PDF/Word (contrôlé par le service)
);
