-- 1.5.0 : fichiers PowerPoint (.pptx) acceptés, notamment comme contenu principal d'une leçon.
DO $$
DECLARE c record;
BEGIN
  FOR c IN SELECT conname FROM pg_constraint WHERE conrelid = 'fichiers'::regclass AND contype = 'c' AND pg_get_constraintdef(oid) ~ '\mkind\M'
  LOOP EXECUTE format('ALTER TABLE fichiers DROP CONSTRAINT %I', c.conname); END LOOP;
END $$;
ALTER TABLE fichiers ADD CONSTRAINT fichiers_kind_check CHECK (kind IN ('video', 'pdf', 'docx', 'pptx', 'image'));
