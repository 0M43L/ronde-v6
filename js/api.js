// Appels réseau vers le backend. Toute fonction ici peut échouer (hors-ligne) :
// les appelants doivent tolérer le rejet et retomber sur le cache local.

export function getToken() {
  return localStorage.getItem('ronde_token');
}

export function getStoredUser() {
  const raw = localStorage.getItem('ronde_user');
  return raw ? JSON.parse(raw) : null;
}

export function setSession(token, user) {
  localStorage.setItem('ronde_token', token);
  localStorage.setItem('ronde_user', JSON.stringify(user));
}

export function clearSession() {
  localStorage.removeItem('ronde_token');
  localStorage.removeItem('ronde_user');
}

// Best-effort : invalide la session côté serveur. Si hors-ligne ou en échec,
// on n'empêche pas la déconnexion locale pour autant (voir l'appelant) — le
// token expirera de lui-même après 7 jours dans ce cas.
export async function logout() {
  try {
    await authedFetch('/api/logout', { method: 'POST' });
  } catch {
    /* hors-ligne : tant pis, la session locale est effacée quand même */
  }
}

// Sans limite de temps, une requête sur un réseau faible (sous-sol, zone
// blanche...) peut rester en attente indéfiniment — ni succès ni échec —
// au lieu de rendre la main : côté synchro par exemple, ça bloquait
// l'indicateur de progression figé sur un pourcentage pendant plusieurs
// minutes sans que rien ne se passe, ni du côté du technicien ni du côté
// de l'appli (pas d'erreur à laquelle réagir). 30s laisse largement le
// temps à une photo compressée de passer même sur un réseau lent, tout en
// finissant par échouer proprement plutôt que de pendre pour de bon.
const DEFAULT_TIMEOUT_MS = 30000;

async function authedFetch(url, options = {}, timeoutMs = DEFAULT_TIMEOUT_MS) {
  const token = getToken();
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      ...options,
      headers: {
        ...(options.headers || {}),
        Authorization: `Bearer ${token}`,
      },
      signal: controller.signal,
    });
    return res;
  } finally {
    clearTimeout(timeoutId);
  }
}

export async function login(email, password) {
  const res = await fetch('/api/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password }),
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || 'Erreur de connexion');
  return data;
}

// Connexion sans mot de passe (lien secret) : pas de session existante à ce
// stade, fetch() simple comme login() — voir api/login.js handleAutologin.
export async function autologin(token) {
  const res = await fetch(`/api/login?action=autologin&token=${encodeURIComponent(token)}`);
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || 'Lien invalide');
  return data;
}

// ===== FACE ID / TOUCH ID (WebAuthn) =====
// Les 5 opérations sont regroupées derrière /api/webauthn?action=... dans un
// seul fichier côté serveur (voir api/webauthn.js) pour rester sous la
// limite de fonctions serverless du plan Vercel Hobby.
export async function webauthnRegisterOptions() {
  const res = await authedFetch('/api/webauthn?action=register-options', { method: 'POST' });
  if (!res.ok) throw new Error('Impossible de préparer l\'inscription Face ID/Touch ID');
  return res.json();
}

export async function webauthnRegisterVerify(attestationResponse, deviceName) {
  const res = await authedFetch('/api/webauthn?action=register-verify', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...attestationResponse, deviceName }),
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || 'Inscription Face ID/Touch ID refusée');
  return data;
}

export async function webauthnListCredentials() {
  const res = await authedFetch('/api/webauthn?action=credentials');
  if (!res.ok) return [];
  const data = await res.json();
  return data.credentials || [];
}

export async function webauthnRemoveCredential(id) {
  const res = await authedFetch('/api/webauthn?action=credentials', {
    method: 'DELETE',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ id }),
  });
  if (!res.ok) throw new Error('Suppression impossible');
}

// Pas de session existante à ce stade (écran de connexion) : fetch() simple,
// pas authedFetch().
export async function webauthnLoginOptions() {
  const res = await fetch('/api/webauthn?action=login-options', { method: 'POST' });
  if (!res.ok) throw new Error('Face ID/Touch ID indisponible pour l\'instant');
  return res.json();
}

export async function webauthnLoginVerify(challengeId, assertionResponse) {
  const res = await fetch('/api/webauthn?action=login-verify', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ challengeId, response: assertionResponse }),
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || 'Connexion refusée');
  return data;
}

export async function verifyToken() {
  const res = await authedFetch('/api/verify');
  if (!res.ok) return null;
  const data = await res.json();
  return data.user;
}

export async function fetchSubstations() {
  const res = await authedFetch('/api/substations');
  if (!res.ok) throw new Error('Impossible de récupérer les sous-stations');
  const data = await res.json();
  return data.substations;
}

// Détail d'un site (avec ses photos) — chargé à la demande, séparément de la
// liste globale qui ne contient pas les photos (voir api/substations.js).
export async function fetchSubstationDetail(id) {
  const res = await authedFetch(`/api/substations?id=${encodeURIComponent(id)}`);
  if (!res.ok) throw new Error('Impossible de récupérer le détail du site');
  const data = await res.json();
  return data.substation;
}

// Plan global du réseau d'eau chaude/froide (pas rattaché à un site).
export async function fetchNetworkPlan() {
  const res = await authedFetch('/api/network-plan');
  if (!res.ok) throw new Error('Impossible de récupérer le plan du réseau');
  const data = await res.json();
  return data.networkPlan;
}

// Agenda d'équipe (Google Calendar, via adresse secrète iCal côté serveur).
export async function fetchTeamCalendar() {
  const res = await authedFetch('/api/network-plan?resource=team-calendar');
  if (!res.ok) throw new Error("Impossible de récupérer l'agenda d'équipe");
  return res.json();
}

export async function fetchFiches() {
  const res = await authedFetch('/api/fiches');
  if (!res.ok) throw new Error('Impossible de récupérer les fiches');
  const data = await res.json();
  return data.fiches;
}

// `since` (optionnel, date ISO) : ne récupère que les enregistrements créés
// après cette date — voir loadAppData() côté client pour quand/pourquoi.
export async function fetchRondes(since) {
  const url = since ? `/api/rondes?since=${encodeURIComponent(since)}` : '/api/rondes';
  const res = await authedFetch(url);
  if (!res.ok) throw new Error('Impossible de récupérer les rondes');
  const data = await res.json();
  return data.rondes;
}

export async function fetchActions(since) {
  const url = since ? `/api/actions?since=${encodeURIComponent(since)}` : '/api/actions';
  const res = await authedFetch(url);
  if (!res.ok) throw new Error('Impossible de récupérer les actions');
  const data = await res.json();
  return data.actions;
}

export async function fetchMesSessions(since) {
  const url = since ? `/api/mes-sessions?since=${encodeURIComponent(since)}` : '/api/mes-sessions';
  const res = await authedFetch(url);
  if (!res.ok) throw new Error('Impossible de récupérer les sessions MES');
  const data = await res.json();
  return data.sessions;
}

export async function pushSyncQueue(queue) {
  const res = await authedFetch('/api/sync', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ queue }),
  });
  if (res.status === 401) {
    // Session expirée (token de plus de 7 jours) : retenter tel quel
    // échouerait indéfiniment tant que le technicien ne se reconnecte pas —
    // ne jamais confondre ça avec un simple "en attente de réseau".
    const err = new Error('Session expirée');
    err.code = 'UNAUTHORIZED';
    throw err;
  }
  if (!res.ok) throw new Error('Échec de synchronisation');
  return res.json();
}

// Correction ponctuelle des positions GPS par corrélation de nom (réservée
// à Axel, vérifié côté serveur — voir api/substations.js).
export async function requestGpsBackfill() {
  const res = await authedFetch('/api/substations?action=backfill-gps-correlation', { method: 'POST' });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || 'Correction impossible');
  return data;
}

// Ajoute les colonnes compteur_volume/compteur_energie à la table rondes si
// elles n'existent pas encore (réservé à Axel, vérifié côté serveur — voir
// api/rondes.js). Appelé automatiquement et silencieusement à la connexion
// d'Axel (voir enterApp() dans app.js), jamais par les autres techniciens.
export async function requestAddMeterValueColumns() {
  const res = await authedFetch('/api/rondes?action=add-meter-value-columns', { method: 'POST' });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || 'Migration impossible');
  return data;
}

// Ajoute les colonnes de preuve de clôture (closed_photo/closed_comment/
// closed_by/closed_at) à la table actions si elles n'existent pas encore
// (réservé à Axel, vérifié côté serveur — voir api/actions.js). Même
// mécanisme que requestAddMeterValueColumns().
export async function requestAddActionClosureColumns() {
  const res = await authedFetch('/api/actions?action=add-closure-columns', { method: 'POST' });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || 'Migration impossible');
  return data;
}

// ===== GESTION DES COMPTES (réservé à Axel, vérifié côté serveur — voir
// api/verify.js, qui regroupe ces actions pour rester sous la limite de
// fonctions serverless du plan Vercel Hobby). =====

// Ajoute la colonne allowed_tabs à `users` si elle n'existe pas encore.
// Appelée automatiquement et silencieusement à la connexion d'Axel, même
// mécanisme que requestAddMeterValueColumns().
export async function requestAddPermissionColumn() {
  const res = await authedFetch('/api/verify?action=add-permission-column', { method: 'POST' });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || 'Migration impossible');
  return data;
}

export async function fetchAdminUsers() {
  const res = await authedFetch('/api/verify?action=list-users');
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || 'Impossible de récupérer les comptes');
  return data.users;
}

export async function createUserAccount({ email, password, prenom, nom }) {
  const res = await authedFetch('/api/verify?action=create-user', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password, prenom, nom }),
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || 'Création du compte impossible');
  return data.user;
}

// `fields` : { prenom?, nom?, email?, password? } — seuls les champs fournis
// changent (voir handleUpdateUser côté serveur). Un mot de passe vide ou
// absent ne change pas le mot de passe existant.
export async function updateUserAccount(userId, fields) {
  const res = await authedFetch('/api/verify?action=update-user', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ userId, ...fields }),
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || 'Mise à jour impossible');
  return data;
}

// `allowedTabs` : tableau d'ids d'onglets, ou null pour un accès complet.
export async function setUserAllowedTabs(userId, allowedTabs) {
  const res = await authedFetch('/api/verify?action=set-allowed-tabs', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ userId, allowedTabs }),
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || 'Mise à jour impossible');
  return data;
}

// Génère (ou régénère) le lien de connexion sans mot de passe d'un compte —
// voir handleGenerateAutologin côté serveur.
export async function generateAutologinLink(userId) {
  const res = await authedFetch('/api/verify?action=generate-autologin', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ userId }),
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || 'Génération impossible');
  return data.token;
}

export async function revokeAutologinLink(userId) {
  const res = await authedFetch('/api/verify?action=revoke-autologin', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ userId }),
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || 'Suppression impossible');
  return data;
}

export async function requestDiagnostic(substation_name, anomalies) {
  const res = await authedFetch('/api/diagnostic', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ substation_name, anomalies }),
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || 'Diagnostic indisponible');
  return data;
}
