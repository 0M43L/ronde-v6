import { randomUUID, randomBytes, scryptSync } from 'node:crypto';
import { authenticate, requireAuth } from './_auth.js';
import { db } from './_db.js';

// Gestion des comptes (créer un technicien, choisir à quels onglets il a
// accès) est regroupée ici plutôt que dans un fichier `api/users.js` séparé
// — pas par choix d'architecture mais pour rester sous la limite de
// fonctions serverless du plan Vercel Hobby (12), déjà atteinte (voir la
// même remarque dans api/webauthn.js).

// Onglets qu'on peut cocher/décocher par compte. "aujourdhui" (page
// d'accueil) n'y figure pas : elle reste toujours accessible, impossible à
// retirer (sans ça un compte restreint se connecterait sur un écran vide).
// "admin" (cette page elle-même) n'y figure pas non plus : elle reste
// réservée à Axel uniquement, via isAxel() côté client et la vérification
// de prénom ci-dessous côté serveur — jamais octroyable à un autre compte.
export const VALID_TABS = ['ronde', 'sites', 'actions', 'historique', 'fiches', 'bilan', 'diagnostic', 'mes', 'reseau'];

function isAxelUser(user) {
  return (user?.prenom || '').toLowerCase() === 'axel';
}

// Un compte a besoin d'un email (c'est l'identifiant de connexion) et la
// colonne est UNIQUE NOT NULL — mais Axel veut pouvoir créer un compte avec
// juste un nom et un mot de passe, sans être bloqué par l'email tout de
// suite. On génère un email-jeton distinct à chaque fois (satisfait
// UNIQUE/NOT NULL sans migration de schéma) ; ce compte ne pourra se
// connecter qu'une fois un vrai email renseigné via "Modifier". Le domaine
// ".invalid" est réservé par la RFC 2606 pour ce genre d'usage : jamais un
// vrai email de technicien ne pourra tomber dessus par coïncidence.
const PLACEHOLDER_EMAIL_DOMAIN = '@sans-email.invalid';

function makePlaceholderEmail() {
  return `${randomUUID()}${PLACEHOLDER_EMAIL_DOMAIN}`;
}

function isPlaceholderEmail(email) {
  return typeof email === 'string' && email.endsWith(PLACEHOLDER_EMAIL_DOMAIN);
}

// La vérification d'unicité de l'email (SELECT puis INSERT/UPDATE séparés)
// n'est pas atomique : deux requêtes presque simultanées avec le même email
// (ex. double-clic sur "Créer le compte") peuvent toutes les deux passer le
// SELECT, puis la seconde écriture échoue sur la contrainte UNIQUE de la
// colonne — sans ce filet, ça remontait un 500 générique au lieu du 409
// clair habituel. Rattrapé ici plutôt que dans chaque handler.
function isUniqueEmailError(error) {
  return /UNIQUE constraint failed.*users\.email/i.test(error?.message || '');
}

// Ajoute allowed_tabs et autologin_token à `users` si elles n'existent pas
// encore — même mécanisme idempotent que addClosureColumns()/
// addMeterValueColumns() (voir api/actions.js, api/rondes.js), déclenché
// automatiquement à la connexion d'Axel (voir enterApp() côté client).
// Fonction élargie au fil des besoins ; le nom de l'action HTTP
// (add-permission-column) reste inchangé pour ne pas avoir à retoucher le
// client déjà déployé.
async function addAccountColumns() {
  const existing = await db.execute(`PRAGMA table_info(users)`);
  const existingNames = new Set(existing.rows.map((r) => String(r.name).toLowerCase()));
  let added = 0;
  if (!existingNames.has('allowed_tabs')) {
    await db.execute(`ALTER TABLE users ADD COLUMN allowed_tabs TEXT`);
    added++;
  }
  if (!existingNames.has('autologin_token')) {
    await db.execute(`ALTER TABLE users ADD COLUMN autologin_token TEXT UNIQUE`);
    added++;
  }
  return added;
}

async function handleAddPermissionColumn(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });
  const user = await requireAuth(req, res);
  if (!user) return;
  if (!isAxelUser(user)) return res.status(403).json({ error: 'Réservé à Axel' });
  try {
    const added = await addAccountColumns();
    return res.json({ ok: true, added });
  } catch (error) {
    console.error('Migration colonnes comptes error:', error);
    return res.status(500).json({ error: 'Erreur serveur' });
  }
}

// Génère (ou régénère) le lien de connexion sans mot de passe d'un compte —
// demandé par Axel pour Mohamed Ali, prévenu que quiconque possède ce lien
// entre directement sans aucune vérification. Volontairement limité à ce
// jeton précis : la connexion normale (email + mot de passe) reste
// entièrement inchangée pour tous les autres comptes, Axel y compris.
async function handleGenerateAutologin(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });
  const user = await requireAuth(req, res);
  if (!user) return;
  if (!isAxelUser(user)) return res.status(403).json({ error: 'Réservé à Axel' });

  try {
    const { userId } = req.body || {};
    if (!userId) return res.status(400).json({ error: 'userId requis' });

    const token = randomBytes(24).toString('hex');
    await db.execute({ sql: `UPDATE users SET autologin_token = ? WHERE id = ?`, args: [token, userId] });
    return res.json({ ok: true, token });
  } catch (error) {
    // La colonne peut ne pas encore exister si la migration (déclenchée à la
    // connexion d'Axel) n'est pas encore passée — message clair plutôt qu'un
    // "Erreur serveur" opaque, le temps qu'une reconnexion la déclenche.
    if (/no such column/i.test(error?.message || '')) {
      return res.status(503).json({ error: 'Pas encore prêt côté serveur, reconnecte-toi puis réessaie dans une minute' });
    }
    console.error('Generate autologin error:', error);
    return res.status(500).json({ error: 'Erreur serveur' });
  }
}

// Retire le lien sans mot de passe d'un compte (le jeton existant devient
// aussitôt invalide).
async function handleRevokeAutologin(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });
  const user = await requireAuth(req, res);
  if (!user) return;
  if (!isAxelUser(user)) return res.status(403).json({ error: 'Réservé à Axel' });

  try {
    const { userId } = req.body || {};
    if (!userId) return res.status(400).json({ error: 'userId requis' });
    await db.execute({ sql: `UPDATE users SET autologin_token = NULL WHERE id = ?`, args: [userId] });
    return res.json({ ok: true });
  } catch (error) {
    console.error('Revoke autologin error:', error);
    return res.status(500).json({ error: 'Erreur serveur' });
  }
}

async function handleListUsers(req, res) {
  if (req.method !== 'GET') return res.status(405).json({ error: 'Method not allowed' });
  const user = await requireAuth(req, res);
  if (!user) return;
  if (!isAxelUser(user)) return res.status(403).json({ error: 'Réservé à Axel' });

  try {
    // allowed_tabs peut ne pas encore exister (migration pas encore passée) :
    // on retombe sur la liste sans cette colonne plutôt que de casser la
    // page admin en attendant — même filet que partout ailleurs dans l'appli.
    let result;
    try {
      result = await db.execute(`SELECT id, email, prenom, nom, allowed_tabs, autologin_token FROM users ORDER BY prenom, nom`);
    } catch (error) {
      if (!/no such column/i.test(error?.message || '')) throw error;
      result = await db.execute(`SELECT id, email, prenom, nom FROM users ORDER BY prenom, nom`);
    }
    return res.json({
      ok: true,
      users: result.rows.map((r) => {
        let allowedTabs = null;
        if (r.allowed_tabs) {
          try {
            allowedTabs = JSON.parse(r.allowed_tabs);
          } catch {
            allowedTabs = null;
          }
        }
        return {
          id: r.id,
          email: isPlaceholderEmail(r.email) ? '' : r.email,
          prenom: r.prenom,
          nom: r.nom,
          allowedTabs,
          // Le jeton lui-même n'est jamais renvoyé dans cette liste (seule
          // la génération le révèle, voir handleGenerateAutologin) — juste
          // de quoi savoir si un lien sans mot de passe est déjà actif.
          hasAutologin: !!r.autologin_token,
        };
      }),
    });
  } catch (error) {
    console.error('List users error:', error);
    return res.status(500).json({ error: 'Erreur serveur' });
  }
}

async function handleCreateUser(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });
  const user = await requireAuth(req, res);
  if (!user) return;
  if (!isAxelUser(user)) return res.status(403).json({ error: 'Réservé à Axel' });

  try {
    const { email, password, prenom, nom } = req.body || {};
    // Seul le mot de passe est bloquant. Prénom/nom/email sont de simples
    // informations qui se complètent après coup (voir handleUpdateUser) —
    // Axel veut pouvoir créer un compte avec juste un nom et un mot de
    // passe pour l'instant, sans être forcé de donner un email tout de
    // suite (voir makePlaceholderEmail() ci-dessus : ce compte ne pourra
    // juste pas se connecter tant qu'un vrai email n'est pas ajouté).
    if (!password) {
      return res.status(400).json({ error: 'Mot de passe requis' });
    }
    if (password.length < 8) {
      return res.status(400).json({ error: 'Le mot de passe doit faire au moins 8 caractères' });
    }

    let finalEmail = email || makePlaceholderEmail();
    if (email) {
      const existing = await db.execute({ sql: `SELECT id FROM users WHERE email = ?`, args: [email] });
      if (existing.rows.length) {
        return res.status(409).json({ error: 'Un compte existe déjà avec cet email' });
      }
    }

    const salt = randomBytes(16).toString('hex');
    const passwordHash = scryptSync(password, salt, 64).toString('hex');
    const id = randomUUID();

    await db.execute({
      sql: `INSERT INTO users (id, email, password_hash, password_salt, nom, prenom) VALUES (?, ?, ?, ?, ?, ?)`,
      args: [id, finalEmail, passwordHash, salt, nom || '', prenom || ''],
    });

    return res.json({ ok: true, user: { id, email: email || '', prenom: prenom || '', nom: nom || '', allowedTabs: null } });
  } catch (error) {
    if (isUniqueEmailError(error)) {
      return res.status(409).json({ error: 'Un compte existe déjà avec cet email' });
    }
    console.error('Create user error:', error);
    return res.status(500).json({ error: 'Erreur serveur' });
  }
}

// Corrige/complète un compte après coup (prénom, nom, email, mot de passe) —
// pour ne jamais bloquer la création sur un champ manquant ou une faute de
// frappe : Axel édite plutôt que de devoir tout ressaisir correctement du
// premier coup. Chaque champ est optionnel et seuls ceux fournis changent.
async function handleUpdateUser(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });
  const user = await requireAuth(req, res);
  if (!user) return;
  if (!isAxelUser(user)) return res.status(403).json({ error: 'Réservé à Axel' });

  try {
    const { userId, prenom, nom, email, password } = req.body || {};
    if (!userId) return res.status(400).json({ error: 'userId requis' });

    // isAxelUser() (et donc TOUT ce qui est réservé à Axel dans cette page,
    // y compris cette action elle-même) se déduit uniquement du prénom
    // "axel" — renommer son propre compte retirerait l'accès admin sans
    // aucun moyen de le redonner depuis l'appli (plus aucun compte "Axel").
    // Même logique que le garde-fou déjà en place sur set-allowed-tabs.
    if (userId === user.id && isAxelUser(user) && prenom !== undefined && (prenom || '').toLowerCase() !== 'axel') {
      return res.status(400).json({ error: 'Impossible de renommer ton propre compte (perdrait l\'accès admin)' });
    }

    const sets = [];
    const args = [];

    if (prenom !== undefined) {
      sets.push('prenom = ?');
      args.push(prenom || '');
    }
    if (nom !== undefined) {
      sets.push('nom = ?');
      args.push(nom || '');
    }
    // Un email vide ne bloque pas et n'efface rien (contrairement à
    // prénom/nom, qui peuvent légitimement être vidés) : il n'y a pas de
    // sens à "retirer" l'email d'un compte, donc un champ laissé vide ici
    // veut dire "ne pas y toucher", jamais une erreur.
    if (email) {
      const existing = await db.execute({ sql: `SELECT id FROM users WHERE email = ? AND id != ?`, args: [email, userId] });
      if (existing.rows.length) return res.status(409).json({ error: 'Un autre compte existe déjà avec cet email' });
      sets.push('email = ?');
      args.push(email);
    }
    if (password) {
      if (password.length < 8) return res.status(400).json({ error: 'Le mot de passe doit faire au moins 8 caractères' });
      const salt = randomBytes(16).toString('hex');
      const passwordHash = scryptSync(password, salt, 64).toString('hex');
      sets.push('password_hash = ?', 'password_salt = ?');
      args.push(passwordHash, salt);
    }

    if (!sets.length) return res.json({ ok: true });

    args.push(userId);
    await db.execute({ sql: `UPDATE users SET ${sets.join(', ')} WHERE id = ?`, args });
    return res.json({ ok: true });
  } catch (error) {
    if (isUniqueEmailError(error)) {
      return res.status(409).json({ error: 'Un autre compte existe déjà avec cet email' });
    }
    console.error('Update user error:', error);
    return res.status(500).json({ error: 'Erreur serveur' });
  }
}

async function handleSetAllowedTabs(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });
  const user = await requireAuth(req, res);
  if (!user) return;
  if (!isAxelUser(user)) return res.status(403).json({ error: 'Réservé à Axel' });

  try {
    const { userId, allowedTabs } = req.body || {};
    if (!userId) return res.status(400).json({ error: 'userId requis' });
    // Axel ne peut pas se restreindre lui-même : son compte est le seul à
    // pouvoir redonner l'accès à tout le monde (lui y compris), un
    // verrouillage accidentel de son propre compte n'aurait pas de retour
    // en arrière possible depuis l'appli.
    if (userId === user.id) {
      return res.status(400).json({ error: 'Impossible de restreindre ton propre compte' });
    }
    if (allowedTabs !== null) {
      if (!Array.isArray(allowedTabs) || allowedTabs.some((t) => !VALID_TABS.includes(t))) {
        return res.status(400).json({ error: 'Liste d\'onglets invalide' });
      }
    }

    await db.execute({
      sql: `UPDATE users SET allowed_tabs = ? WHERE id = ?`,
      args: [allowedTabs === null ? null : JSON.stringify(allowedTabs), userId],
    });
    return res.json({ ok: true });
  } catch (error) {
    console.error('Set allowed tabs error:', error);
    return res.status(500).json({ error: 'Erreur serveur' });
  }
}

async function handleVerify(req, res) {
  try {
    const user = await authenticate(req);
    if (!user) {
      return res.status(401).json({ error: 'Token invalide ou expiré' });
    }
    return res.json({ ok: true, user });
  } catch (error) {
    console.error('Verify error:', error);
    return res.status(500).json({ error: 'Erreur serveur' });
  }
}

export default async function handler(req, res) {
  const action = req.query?.action;
  switch (action) {
    case 'list-users':
      return handleListUsers(req, res);
    case 'create-user':
      return handleCreateUser(req, res);
    case 'update-user':
      return handleUpdateUser(req, res);
    case 'set-allowed-tabs':
      return handleSetAllowedTabs(req, res);
    case 'generate-autologin':
      return handleGenerateAutologin(req, res);
    case 'revoke-autologin':
      return handleRevokeAutologin(req, res);
    case 'add-permission-column':
      return handleAddPermissionColumn(req, res);
    default:
      return handleVerify(req, res);
  }
}
