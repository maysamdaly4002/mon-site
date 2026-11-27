-- 1.6.0 : message d'invitation personnalisé (objet + HTML), réutilisé quand on renvoie l'invitation.
ALTER TABLE invitations ADD COLUMN IF NOT EXISTS sujet TEXT NOT NULL DEFAULT '';
ALTER TABLE invitations ADD COLUMN IF NOT EXISTS message TEXT NOT NULL DEFAULT '';
