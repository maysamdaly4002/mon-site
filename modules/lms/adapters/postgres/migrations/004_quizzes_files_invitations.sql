-- 1.3.0 : un quiz par chapitre + quiz final, fichiers téléversés (vidéo / PDF / DOCX / image), invitations par e-mail.
-- Rien n'est supprimé : les quiz existants deviennent le « quiz final » de leur cours (kind = 'final'), les comptes existants restent « actif ».

-- ───────── Quiz : un par chapitre, un final par cours ─────────
ALTER TABLE quizzes ADD COLUMN kind TEXT NOT NULL DEFAULT 'final' CHECK (kind IN ('chapitre', 'final'));
ALTER TABLE quizzes ADD COLUMN chapter_id UUID REFERENCES chapters(id);
ALTER TABLE quizzes DROP CONSTRAINT quizzes_course_id_key;                       -- ancien « un quiz par cours »
ALTER TABLE quizzes ADD CONSTRAINT quizzes_kind_chapter CHECK ((kind = 'chapitre') = (chapter_id IS NOT NULL));
CREATE UNIQUE INDEX quizzes_one_final_per_course ON quizzes (course_id) WHERE kind = 'final';
CREATE UNIQUE INDEX quizzes_one_per_chapter      ON quizzes (chapter_id) WHERE kind = 'chapitre';

-- Plusieurs quiz par inscription : le numéro de tentative est désormais propre à chaque quiz.
ALTER TABLE tentatives DROP CONSTRAINT tentatives_enrollment_id_numero_key;
ALTER TABLE tentatives ADD CONSTRAINT tentatives_enrollment_quiz_numero_key UNIQUE (enrollment_id, quiz_id, numero);

-- ───────── Fichiers téléversés ─────────
CREATE TABLE fichiers (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  course_id       UUID NOT NULL REFERENCES courses(id),
  nom             TEXT NOT NULL,
  mime            TEXT NOT NULL,
  kind            TEXT NOT NULL CHECK (kind IN ('video', 'pdf', 'docx', 'image')),
  taille          BIGINT NOT NULL CHECK (taille > 0),
  nb_chunks       INTEGER NOT NULL CHECK (nb_chunks > 0),
  statut          TEXT NOT NULL DEFAULT 'envoi' CHECK (statut IN ('envoi', 'pret')),
  sha256          TEXT NOT NULL DEFAULT '',
  envoye_par      TEXT NOT NULL,
  envoye_par_nom  TEXT NOT NULL,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (statut = 'envoi' OR sha256 ~ '^[0-9a-f]{64}$')
);
CREATE INDEX fichiers_course_idx ON fichiers (course_id);

CREATE TABLE fichier_chunks (
  id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  fichier_id UUID NOT NULL REFERENCES fichiers(id),
  idx        INTEGER NOT NULL CHECK (idx >= 0),
  data       TEXT NOT NULL,                  -- base64 ; un morceau = 256 Kio bruts au plus
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (fichier_id, idx)                   -- renvoyer un morceau est refusé : le téléversement reprend sans doublon
);

-- Un média de leçon est soit une adresse https://, soit un fichier téléversé (type « fichier » + fichierId, url vide).
ALTER TABLE lessons DROP CONSTRAINT lessons_medias_valid;
ALTER TABLE lessons ADD CONSTRAINT lessons_medias_valid
  CHECK (NOT jsonb_path_exists(medias,
    '$[*] ? (!exists(@.type) || !(@.type == "video" || @.type == "image" || @.type == "document" || @.type == "lien" || @.type == "fichier")
             || (@.type == "fichier" && !exists(@.fichierId))
             || (@.type != "fichier" && (!exists(@.url) || !(@.url like_regex "^https://"))))'));

-- ───────── Comptes invités ─────────
ALTER TABLE users ADD COLUMN statut               TEXT        NOT NULL DEFAULT 'actif' CHECK (statut IN ('invite', 'actif', 'annule'));
ALTER TABLE users ADD COLUMN must_change_password BOOLEAN     NOT NULL DEFAULT false;
ALTER TABLE users ADD COLUMN password_expires_at  TIMESTAMPTZ;
ALTER TABLE users ADD COLUMN invited_by           TEXT;
ALTER TABLE users ADD COLUMN last_login_at        TIMESTAMPTZ;

CREATE TABLE invitations (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  email           TEXT NOT NULL,
  nom             TEXT NOT NULL,
  role            TEXT NOT NULL CHECK (role IN ('admin', 'instructeur', 'apprenant', 'auditeur')),
  course_ids      JSONB NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(course_ids) = 'array'),
  langue          TEXT NOT NULL DEFAULT 'fr' CHECK (langue IN ('fr', 'en', 'ar')),
  user_id         TEXT,
  invited_by      TEXT NOT NULL,
  invited_by_nom  TEXT NOT NULL,
  invited_at      TIMESTAMPTZ NOT NULL,
  expires_at      TIMESTAMPTZ,
  last_sent_at    TIMESTAMPTZ,
  statut          TEXT NOT NULL DEFAULT 'envoyee' CHECK (statut IN ('envoyee', 'active', 'annulee')),
  email_statut    TEXT NOT NULL CHECK (email_statut IN ('envoye', 'echec', 'sans_envoi')),
  email_erreur    TEXT NOT NULL DEFAULT '',
  activated_at    TIMESTAMPTZ,
  envois          INTEGER NOT NULL DEFAULT 1,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX invitations_email_idx ON invitations (email);
