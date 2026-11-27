export const ROLES = ['admin', 'instructeur', 'apprenant', 'auditeur'] as const;
export const NIVEAUX = ['debutant', 'intermediaire', 'avance'] as const;
export const COURSE_STATUTS = ['brouillon', 'publie', 'archive'] as const;
/** `fichier` = contenu principal téléversé (PDF, Word, PowerPoint ou vidéo) : `contenu` contient alors l'identifiant du fichier, jamais une adresse. */
export const LESSON_TYPES = ['texte', 'video', 'lien', 'fichier'] as const;
/** Types de fichiers acceptés comme contenu principal d'une leçon : PDF, Word, PowerPoint ou vidéo. */
export const MAIN_FILE_KINDS = ['pdf', 'docx', 'pptx', 'video'] as const;
/** Médias complémentaires d'une leçon : vidéo, image, document (PDF, etc.) ou lien externe. */
export const MEDIA_TYPES = ['video', 'image', 'document', 'lien', 'fichier'] as const;
/** Nombre maximal de médias complémentaires par leçon. */
export const MEDIA_MAX = 20;
export type Role = (typeof ROLES)[number];
export type Niveau = (typeof NIVEAUX)[number];
export type CourseStatut = (typeof COURSE_STATUTS)[number];
export type LessonType = (typeof LESSON_TYPES)[number];
export type MediaType = (typeof MEDIA_TYPES)[number];
/** Un média = soit une adresse https:// (`url`), soit un fichier téléversé (`type: 'fichier'` + `fichierId`, `url` vide) ; l'ordre du tableau est l'ordre d'affichage. */
export interface LessonMedia { type: MediaType; titre: string; url: string; fichierId?: string }
export const QUIZ_KINDS = ['chapitre', 'final'] as const;
export type QuizKind = (typeof QUIZ_KINDS)[number];
/** Types de fichiers téléversables ; la taille maximale (octets) est vérifiée à l'envoi et à la fin du téléversement. */
export const FILE_KINDS = ['video', 'pdf', 'docx', 'pptx', 'image'] as const;
export type FileKind = (typeof FILE_KINDS)[number];
export const FILE_LIMITS: Record<FileKind, number> = { video: 100 * 1024 * 1024, pdf: 25 * 1024 * 1024, docx: 15 * 1024 * 1024, pptx: 25 * 1024 * 1024, image: 5 * 1024 * 1024 };
/** Taille d'un morceau téléversé (octets bruts, avant base64). 64 Ko → ≈ 88 Ko en base64 : chaque requête reste sous la limite
 *  habituelle de 100 Ko d'un corps JSON (un morceau de 256 Ko, soit ≈ 350 Ko, était refusé par l'hôte : la vidéo ne partait jamais). */
export const CHUNK_BYTES = 64 * 1024;
export const USER_STATUTS = ['invite', 'actif', 'annule'] as const;
export type UserStatut = (typeof USER_STATUTS)[number];
export const INVITE_LANGS = ['fr', 'en', 'ar'] as const;
export type InviteLang = (typeof INVITE_LANGS)[number];

interface Dated { createdAt: string }
/** Acteur authentifié. En API autonome : l'utilisateur du jeton ; dans Snapify : l'administrateur connecté du CMS. */
export interface Actor {
  id: string; nom: string; role: Role;
  /** Adresse e-mail connue (compte client) : copiée sur l'inscription pour que le formateur sache qui est inscrit. */
  email?: string;
  /** Autres identifiants de la même personne (ex. inscription antérieure par e-mail faite par un formateur) : ses données lui restent accessibles. */
  aliases?: string[];
  /** Session limitée à « changer mon mot de passe » (première connexion après une invitation). */
  mustChangePassword?: boolean;
}

/** `statut`, `mustChangePassword`… absents sur les comptes créés avant les invitations : lus comme `actif` / `false`. */
export interface User extends Dated {
  id: string; email: string; nom: string; role: Role; passwordHash: string;
  statut?: UserStatut; mustChangePassword?: boolean; passwordExpiresAt?: string | null; invitedBy?: string | null; lastLoginAt?: string | null;
}
export const INVITATION_STATUTS = ['envoyee', 'active', 'annulee'] as const;
export type InvitationStatut = (typeof INVITATION_STATUTS)[number];
export type EmailStatut = 'envoye' | 'echec' | 'sans_envoi';
/** Journal des invitations : qui a invité qui, quand, avec quel rôle, état de l'e-mail, première connexion. Le mot de passe n'y figure jamais. */
export interface Invitation extends Dated {
  id: string; email: string; nom: string; role: Role; courseIds: string[]; langue: InviteLang; userId: string | null;
  invitedBy: string; invitedByNom: string; invitedAt: string; expiresAt: string | null; lastSentAt: string | null;
  statut: InvitationStatut; emailStatut: EmailStatut; emailErreur: string; activatedAt: string | null; envois: number;
  /** Message personnalisé (HTML) et son objet ; absents ou vides : message standard. Réutilisé par « Renvoyer ». */
  sujet?: string; message?: string;
}
/** Fichier téléversé (vidéo, PDF, DOCX, image). Le contenu est découpé en morceaux (`FichierChunk`) ; `pret` = type vérifié sur le contenu, empreinte calculée. */
export interface Fichier extends Dated {
  id: string; courseId: string; nom: string; mime: string; kind: FileKind; taille: number; nbChunks: number;
  statut: 'envoi' | 'pret'; sha256: string; envoyePar: string; envoyeParNom: string;
}
export interface FichierChunk extends Dated { id: string; fichierId: string; idx: number; data: string }
/** `meetUrl` = salle Google Meet des séances en direct, `meetHoraire` = jours et heure en texte libre, `feedbackUrl` = formulaire d'avis : tous facultatifs
 *  (absents sur les cours créés avant cette fonction : lus comme `''`). `meetUrl` et `feedbackUrl` ne sont donnés qu'aux inscrits et aux gestionnaires. */
export interface Course extends Dated { id: string; titre: string; description: string; niveau: Niveau; statut: CourseStatut; instructeurId: string; instructeurNom: string; meetUrl?: string; meetHoraire?: string; feedbackUrl?: string }
/** Rien n'est supprimé : retirer un chapitre, une leçon ou une question = `archive: true` (l'historique de progression reste lisible). */
export interface Chapter extends Dated { id: string; courseId: string; titre: string; position: number; archive: boolean }
/** `contenu` = contenu principal (texte, adresse de la vidéo / du lien, ou identifiant du fichier PDF/Word téléversé) ; `medias` = médias complémentaires affichés à la suite (absent sur les leçons créées avant cette fonction : lu comme `[]`). */
export interface Lesson extends Dated { id: string; courseId: string; chapterId: string; titre: string; type: LessonType; contenu: string; medias: LessonMedia[]; dureeMin: number; position: number; archive: boolean }
/** Un quiz par chapitre (`kind: 'chapitre'` + `chapterId`) et un quiz final par cours. Absents sur les quiz créés avant : lus comme `final` / sans chapitre. */
export interface Quiz extends Dated { id: string; courseId: string; titre: string; seuil: number; tentativesMax: number; kind?: QuizKind; chapterId?: string | null }
export interface Question extends Dated { id: string; quizId: string; courseId: string; enonce: string; choix: string[]; bonnes: number[]; position: number; archive: boolean }
export interface Enrollment extends Dated { id: string; courseId: string; apprenantId: string; apprenantNom: string; apprenantEmail: string; inscritPar: string; inscritAt: string; statut: 'en_cours' | 'termine'; termineAt: string | null }
/** Append-only : une ligne par leçon terminée (jamais modifiée ni supprimée). */
export interface Progression extends Dated { id: string; enrollmentId: string; courseId: string; apprenantId: string; lessonId: string; faitAt: string; saisiPar: string }
/** Append-only : une ligne par tentative de quiz ; le score est calculé par le serveur. */
export interface Tentative extends Dated { id: string; quizId: string; courseId: string; enrollmentId: string; apprenantId: string; numero: number; passeAt: string; score: number; reussi: boolean; reponses: number[][] }
/** Append-only : le hash scelle (code, cours, apprenant, date) ; toute modification en base est détectée à la vérification. */
/** Append-only : une ligne par action d'administration (créer/modifier un cours, publier, archiver, inviter…). Ne contient jamais de mot de passe. */
export interface AuditEntry extends Dated { id: string; acteurId: string; acteurNom: string; acteurRole: Role; action: string; cible: string; cibleId: string; courseId: string | null; detail: string }
export interface Certificat extends Dated { id: string; courseId: string; apprenantId: string; apprenantNom: string; coursTitre: string; code: string; delivreAt: string; hash: string }
