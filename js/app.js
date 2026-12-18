import { state, resetControls, clearControlsForType, controlsDefForType, resetMesChecks, emptyEchangeur, CONTROL_PROBLEM_LABEL, RONDE_TYPES } from './state.js';
import * as api from './api.js';
import * as dbLayer from './db.js';
import * as ui from './ui.js';
import {
  initMap,
  renderMarkers,
  focusSubstation,
  invalidateMapSize,
  isMapAvailable,
  initReseauMap,
  getReseauMap,
  renderReseauMarkers,
  invalidateReseauMapSize,
} from './map.js';
import { prefetchTilesAround, downloadOfflineMap } from './tiles.js';
import { refreshSyncStatus, syncNow, setSyncStatusListener, setSyncErrorListener, setSyncProgressListener } from './sync.js';

// Horodatage affiché (action/fiche/MES créée, action clôturée...) sans les
// secondes : "15:05:38" sur une simple action donnait une impression de
// flicage au seconde près, remonté par Axel. Les minutes suffisent large-
// ment ; le tri, lui, continue d'utiliser ts (Date.now(), en millisecondes),
// inchangé et non affiché tel quel.
function nowDateFr() {
  return new Date().toLocaleString('fr-FR', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });
}

// ===== CHARGEMENT PARESSEUX DES LIBRAIRIES EXTERNES =====
// Leaflet/xlsx/html2pdf ne servent qu'à des fonctionnalités ponctuelles
// (carte, export Excel, export PDF). Les charger via des <script> classiques
// dans le HTML (comme avant) les rendait bloquants : le navigateur devait
// finir de les télécharger et exécuter avant même de commencer à afficher
// l'appli, à chaque ouverture, que le technicien s'en serve ou non dans la
// session. Chargées à la demande à la place — jamais pour rien.
const scriptPromises = new Map();
function loadScript(src) {
  if (!scriptPromises.has(src)) {
    scriptPromises.set(
      src,
      new Promise((resolve, reject) => {
        const el = document.createElement('script');
        el.src = src;
        el.onload = () => resolve();
        el.onerror = () => reject(new Error(`Échec du chargement de ${src}`));
        document.head.appendChild(el);
      })
    );
  }
  return scriptPromises.get(src);
}

const LEAFLET_URL = 'https://cdnjs.cloudflare.com/ajax/libs/leaflet/1.9.4/leaflet.min.js';
const LEAFLET_MARKERCLUSTER_URL = 'https://cdnjs.cloudflare.com/ajax/libs/leaflet.markercluster/1.5.3/leaflet.markercluster.js';
const XLSX_URL = 'https://cdnjs.cloudflare.com/ajax/libs/xlsx/0.18.5/xlsx.full.min.js';
const HTML2PDF_URL = 'https://cdnjs.cloudflare.com/ajax/libs/html2pdf.js/0.10.1/html2pdf.bundle.min.js';

// Démarrée en tâche de fond dès l'entrée dans l'appli (la carte est sur
// l'onglet Ronde, affiché dès l'ouverture) mais sans jamais bloquer le
// reste : initMap()/renderMarkers() (voir map.js) ne font rien tant que
// Leaflet n'est pas prêt, il suffit de les rappeler une fois chargé. Le
// plugin de regroupement de marqueurs (~140 sites concentrés sur La
// Défense, illisibles en punaises individuelles) étend le namespace L : il
// doit être chargé APRÈS Leaflet, jamais avant ni en parallèle.
async function ensureLeaflet() {
  await loadScript(LEAFLET_URL);
  // Non-bloquant : si le plugin de regroupement échoue à charger, la carte
  // doit quand même s'afficher (avec des marqueurs individuels, voir
  // hasClustering() dans map.js) plutôt que de passer pour "indisponible"
  // à cause d'un plugin secondaire.
  await loadScript(LEAFLET_MARKERCLUSTER_URL).catch(() => {});
}
async function ensureXlsx() {
  if (typeof XLSX === 'undefined') await loadScript(XLSX_URL);
}
async function ensureHtml2pdf() {
  if (typeof html2pdf === 'undefined') await loadScript(HTML2PDF_URL);
}

// Détection de mise à jour : sans ça, un technicien qui garde l'appli
// ouverte (ou la rouvre sans la fermer complètement d'abord) continue de
// tourner sur le JS mis en cache avant un déploiement — les nouvelles
// fonctionnalités "n'existent pas" pour lui tant qu'il n'a pas rechargé.
// On ne recharge JAMAIS automatiquement (il peut être en train de remplir
// une ronde), on affiche juste un bandeau qu'il touche quand il est prêt.
if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js').then((reg) => {
      if (reg.waiting) showUpdateBanner();
      reg.addEventListener('updatefound', () => {
        const installing = reg.installing;
        if (!installing) return;
        installing.addEventListener('statechange', () => {
          if (installing.state === 'installed' && navigator.serviceWorker.controller) showUpdateBanner();
        });
      });
      // Le navigateur ne revérifie pas systématiquement à chaque réouverture
      // (surtout si l'appli n'a pas été complètement fermée entre-temps) :
      // sans ça, un technicien qui rouvre l'appli juste après un déploiement
      // peut encore tourner un moment sur l'ancienne version avant que le
      // navigateur ne fasse sa propre vérification. On la force nous-mêmes
      // à chaque fois que l'appli redevient visible.
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible') reg.update().catch(() => {});
      });
    }).catch(() => {});
  });
}

function showUpdateBanner() {
  const banner = document.getElementById('updateBanner');
  banner.hidden = false;
  banner.addEventListener('click', () => window.location.reload(), { once: true });
}

const loginScreen = document.getElementById('loginScreen');
const appEl = document.getElementById('app');
const loginForm = document.getElementById('loginForm');
const loginError = document.getElementById('loginError');

// ===== FACE ID / TOUCH ID (WebAuthn) =====
// navigator.credentials attend des ArrayBuffer, alors que le serveur envoie/
// reçoit du JSON (base64url) — ces deux conversions font le lien, évitant
// de dépendre d'une librairie cliente supplémentaire (@simplewebauthn/browser)
// juste pour ça.
function b64urlToBuffer(b64url) {
  const b64 = b64url.replace(/-/g, '+').replace(/_/g, '/');
  const pad = b64.length % 4 === 0 ? '' : '='.repeat(4 - (b64.length % 4));
  const binary = atob(b64 + pad);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes.buffer;
}

function bufferToB64url(buf) {
  const bytes = new Uint8Array(buf);
  let binary = '';
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

async function webauthnPlatformAvailable() {
  return !!(
    window.PublicKeyCredential &&
    typeof PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable === 'function' &&
    (await PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable())
  );
}

async function webauthnLogin() {
  const optionsJSON = await api.webauthnLoginOptions();
  const publicKey = {
    ...optionsJSON,
    challenge: b64urlToBuffer(optionsJSON.challenge),
    allowCredentials: undefined,
  };
  const assertion = await navigator.credentials.get({ publicKey });
  const responseJSON = {
    id: assertion.id,
    rawId: assertion.id,
    type: assertion.type,
    response: {
      clientDataJSON: bufferToB64url(assertion.response.clientDataJSON),
      authenticatorData: bufferToB64url(assertion.response.authenticatorData),
      signature: bufferToB64url(assertion.response.signature),
      userHandle: assertion.response.userHandle ? bufferToB64url(assertion.response.userHandle) : undefined,
    },
    clientExtensionResults: assertion.getClientExtensionResults(),
  };
  const data = await api.webauthnLoginVerify(optionsJSON.challengeId, responseJSON);
  api.setSession(data.token, data.user);
  state.user = data.user;
  await enterApp();
}

async function webauthnRegister() {
  const optionsJSON = await api.webauthnRegisterOptions();
  const publicKey = {
    ...optionsJSON,
    challenge: b64urlToBuffer(optionsJSON.challenge),
    user: { ...optionsJSON.user, id: b64urlToBuffer(optionsJSON.user.id) },
    excludeCredentials: (optionsJSON.excludeCredentials || []).map((c) => ({ ...c, id: b64urlToBuffer(c.id) })),
  };
  const cred = await navigator.credentials.create({ publicKey });
  const attestationResponse = {
    id: cred.id,
    rawId: cred.id,
    type: cred.type,
    response: {
      clientDataJSON: bufferToB64url(cred.response.clientDataJSON),
      attestationObject: bufferToB64url(cred.response.attestationObject),
      transports: cred.response.getTransports ? cred.response.getTransports() : [],
    },
    clientExtensionResults: cred.getClientExtensionResults(),
  };
  const deviceName = navigator.userAgentData?.platform || navigator.platform || 'Cet appareil';
  await api.webauthnRegisterVerify(attestationResponse, deviceName);
}

async function renderWebauthnCredentialsList() {
  const list = document.getElementById('webauthnCredentialsList');
  if (!list) return;
  const credentials = await api.webauthnListCredentials();
  if (credentials.length === 0) {
    list.innerHTML = '';
    return;
  }
  list.innerHTML = credentials
    .map(
      (c) => `<div class="item" style="margin-top:10px;">
      <div class="item-row">
        <div style="flex:1;">
          <div class="item-title">${ui.escapeHtml(c.device_name || 'Appareil')}</div>
          <div class="item-meta">Activé le ${ui.escapeHtml((c.created_at || '').slice(0, 10))}</div>
        </div>
        <button class="btn-ghost" data-action="remove-webauthn-credential" data-id="${c.id}">✕</button>
      </div>
    </div>`
    )
    .join('');
}

document.getElementById('webauthnCredentialsList').addEventListener('click', async (e) => {
  const btn = e.target.closest('[data-action="remove-webauthn-credential"]');
  if (!btn) return;
  await api.webauthnRemoveCredential(btn.dataset.id);
  await renderWebauthnCredentialsList();
});

document.getElementById('webauthnRegisterBtn').addEventListener('click', async () => {
  try {
    await webauthnRegister();
    ui.showToast('Face ID / Touch ID activé sur cet appareil');
    await renderWebauthnCredentialsList();
  } catch (err) {
    if (err.name === 'NotAllowedError') return; // annulé par le technicien, rien à dire
    ui.showToast('Impossible d\'activer Face ID / Touch ID sur cet appareil');
  }
});

document.getElementById('webauthnLoginBtn').addEventListener('click', async () => {
  try {
    await webauthnLogin();
  } catch (err) {
    if (err.name === 'NotAllowedError') return; // annulé ou aucun identifiant disponible
    loginError.textContent = 'Connexion Face ID/Touch ID impossible, utilise ton mot de passe.';
    loginError.style.display = 'block';
  }
});

webauthnPlatformAvailable().then((available) => {
  document.getElementById('webauthnLoginBtn').hidden = !available;
  document.getElementById('webauthnLoginDivider').hidden = !available;
});

// ===== COMPTES (page admin "Comptes", réservée à Axel) =====
async function loadAdminUsers() {
  try {
    state.adminUsers = await api.fetchAdminUsers();
  } catch {
    state.adminUsers = [];
  }
  ui.renderAdminUsersList();
}

document.getElementById('createUserBtn').addEventListener('click', async () => {
  const prenom = document.getElementById('newUserPrenom').value.trim();
  const nom = document.getElementById('newUserNom').value.trim();
  const email = document.getElementById('newUserEmail').value.trim();
  const password = document.getElementById('newUserPassword').value;
  // Seul le mot de passe est bloquant (voir handleCreateUser côté serveur) :
  // prénom/nom/email se complètent après coup via "Modifier" sur la fiche
  // du compte — Axel veut pouvoir créer un compte avec juste un nom et un
  // mot de passe sans être forcé de renseigner un email tout de suite (le
  // compte ne pourra simplement pas se connecter tant que ce n'est pas fait).
  if (!password) {
    ui.showToast('Mot de passe requis');
    return;
  }
  try {
    await api.createUserAccount({ email, password, prenom, nom });
    document.getElementById('newUserPrenom').value = '';
    document.getElementById('newUserNom').value = '';
    document.getElementById('newUserEmail').value = '';
    document.getElementById('newUserPassword').value = '';
    ui.showToast(
      `Compte créé${prenom ? ` pour ${prenom}` : ''}${email ? '' : ' — ajoute un email via "Modifier" pour qu\'il puisse se connecter'}`,
      { sticky: !email }
    );
    await loadAdminUsers();
  } catch (err) {
    ui.showToast(err.message || 'Création du compte impossible');
  }
});

document.getElementById('adminUsersList').addEventListener('change', (e) => {
  if (e.target.dataset.action !== 'admin-full-access') return;
  const row = e.target.closest('.admin-user-row');
  row.querySelector('.admin-tabs-grid').hidden = e.target.checked;
});

document.getElementById('adminUsersList').addEventListener('click', async (e) => {
  const toggleBtn = e.target.closest('[data-action="admin-toggle-edit"]');
  if (toggleBtn) {
    const form = toggleBtn.closest('.admin-user-row').querySelector('.admin-edit-form');
    form.hidden = !form.hidden;
    return;
  }

  const profileBtn = e.target.closest('[data-action="admin-save-profile"]');
  if (profileBtn) {
    const row = profileBtn.closest('.admin-user-row');
    const userId = row.dataset.userId;
    const field = (name) => row.querySelector(`.admin-edit-form [data-field="${name}"]`).value.trim();
    const password = field('password');
    try {
      await api.updateUserAccount(userId, {
        prenom: field('prenom'),
        nom: field('nom'),
        email: field('email'),
        ...(password ? { password } : {}),
      });
      ui.showToast('Profil mis à jour');
      await loadAdminUsers();
    } catch (err) {
      ui.showToast(err.message || 'Mise à jour impossible');
    }
    return;
  }

  const accessBtn = e.target.closest('[data-action="admin-save-access"]');
  if (accessBtn) {
    const row = accessBtn.closest('.admin-user-row');
    const userId = row.dataset.userId;
    const fullAccess = row.querySelector('[data-action="admin-full-access"]').checked;
    const allowedTabs = fullAccess
      ? null
      : Array.from(row.querySelectorAll('.admin-tabs-grid input:checked')).map((i) => i.value);
    try {
      await api.setUserAllowedTabs(userId, allowedTabs);
      ui.showToast('Accès mis à jour');
      await loadAdminUsers();
    } catch (err) {
      ui.showToast(err.message || 'Mise à jour impossible');
    }
    return;
  }

  const generateBtn = e.target.closest('[data-action="admin-generate-autologin"]');
  if (generateBtn) {
    const row = generateBtn.closest('.admin-user-row');
    const userId = row.dataset.userId;
    try {
      const token = await api.generateAutologinLink(userId);
      const url = `${location.origin}${location.pathname}?auto=${token}`;
      // Pas de loadAdminUsers() ici : le jeton n'est renvoyé qu'à la
      // génération (jamais par la liste, voir handleListUsers côté serveur)
      // — un rechargement de la liste maintenant le ferait disparaître
      // avant qu'Axel ait pu le copier.
      const linkBox = row.querySelector('.admin-autologin-link');
      linkBox.hidden = false;
      linkBox.innerHTML = `<input type="text" readonly value="${ui.escapeHtml(url)}" onclick="this.select()">`;
      ui.showToast('Lien généré — copie-le pour le donner à la personne concernée');
    } catch (err) {
      ui.showToast(err.message || 'Génération impossible');
    }
    return;
  }

  const revokeBtn = e.target.closest('[data-action="admin-revoke-autologin"]');
  if (revokeBtn) {
    const row = revokeBtn.closest('.admin-user-row');
    const userId = row.dataset.userId;
    try {
      await api.revokeAutologinLink(userId);
      ui.showToast('Lien désactivé');
      await loadAdminUsers();
    } catch (err) {
      ui.showToast(err.message || 'Suppression impossible');
    }
  }
});

// ===== THEME =====
// data-theme="dark"/"light" force un choix manuel (mémorisé) ; sans ça,
// --prefers-color-scheme du système décide. L'habillage "glassy" (halo +
// verre dépoli) ne s'applique qu'en mode sombre — voir style.css.
function syncThemeColorMeta() {
  const isDark = document.documentElement.getAttribute('data-theme') === 'dark'
    || (!document.documentElement.getAttribute('data-theme') && window.matchMedia('(prefers-color-scheme: dark)').matches);
  document.querySelector('meta[name="theme-color"]').setAttribute('content', isDark ? '#0A0A0E' : '#FFFFFF');
}
function initTheme() {
  const saved = localStorage.getItem('theme_v6');
  if (saved) document.documentElement.setAttribute('data-theme', saved);
  syncThemeColorMeta();
  window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => {
    if (!document.documentElement.getAttribute('data-theme')) syncThemeColorMeta();
  });
}
document.getElementById('themeToggle').addEventListener('click', () => {
  const isDark = document.documentElement.getAttribute('data-theme') === 'dark'
    || (!document.documentElement.getAttribute('data-theme') && window.matchMedia('(prefers-color-scheme: dark)').matches);
  const next = isDark ? 'light' : 'dark';
  document.documentElement.setAttribute('data-theme', next);
  localStorage.setItem('theme_v6', next);
  syncThemeColorMeta();
});

// ===== ACCESSIBILITÉ CLAVIER : fermeture Échap + retour du focus =====
// Un clavier/lecteur d'écran qui ouvre une des fenêtres superposées (menu
// "Plus", recherche, nouvelle action, photo) doit pouvoir la refermer sans
// souris (Échap) et retrouver le focus là où il était avant l'ouverture
// plutôt que de le perdre sur <body>. overlayTriggers mémorise, par overlay,
// l'élément qui avait le focus juste avant l'ouverture.
const overlayTriggers = {};
function returnFocusAfterOverlay(overlayId) {
  const trigger = overlayTriggers[overlayId];
  if (trigger && document.body.contains(trigger)) trigger.focus();
  overlayTriggers[overlayId] = null;
}
// Un seul overlay de ce type est visible à la fois en pratique : sur Échap,
// on ferme le premier non masqué trouvé dans cet ordre.
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape') return;
  if (!document.getElementById('welcomeOverlay').hidden) {
    closeWelcome();
  } else if (!document.getElementById('photoLightbox').hidden) {
    ui.closePhotoLightbox();
  } else if (!document.getElementById('moreMenuOverlay').hidden) {
    closeMoreMenu();
  } else if (!document.getElementById('newActionOverlay').hidden) {
    closeNewActionModal();
  } else if (!document.getElementById('closeActionOverlay').hidden) {
    closeCloseActionModal();
  } else if (!document.getElementById('globalSearchOverlay').hidden) {
    closeGlobalSearch();
  } else if (!document.getElementById('reportPreviewOverlay').hidden) {
    document.getElementById('reportPreviewOverlay').hidden = true;
  } else if (networkDrawActive) {
    stopNetworkDraw();
  }
});

// ===== CLAVIER MOBILE : masque la barre du bas / le bouton flottant =====
// Safari iOS ne repositionne pas fiablement les éléments position:fixed
// quand le clavier virtuel apparaît (ex. en tapant le nom d'une sous-station
// avec les suggestions) — ils peuvent se retrouver au milieu de l'écran ou
// superposés au champ en cours de saisie. On les masque simplement tant
// qu'un champ texte a le focus plutôt que d'essayer de recalculer leur
// position en direct (voir la classe body.keyboard-open dans style.css).
const KEYBOARD_INPUT_SELECTOR = 'input[type="text"], input[type="search"], input[type="email"], input[type="password"], input[type="number"], input[type="date"], input[type="time"], input:not([type]), textarea';
document.addEventListener('focusin', (e) => {
  if (e.target.matches?.(KEYBOARD_INPUT_SELECTOR)) document.body.classList.add('keyboard-open');
});
document.addEventListener('focusout', (e) => {
  if (e.target.matches?.(KEYBOARD_INPUT_SELECTOR)) document.body.classList.remove('keyboard-open');
});
// Filet de sécurité : un champ retiré du DOM pendant qu'il a le focus (ex.
// un bouton "Enregistrer" qui redessine toute la carte via innerHTML) ne
// déclenche pas toujours focusout de façon fiable sur Safari — sans ça, la
// barre restait cachée indéfiniment après un enregistrement. N'importe quel
// tap ailleurs que dans un champ texte force la classe à disparaître.
document.addEventListener('click', (e) => {
  if (!e.target.matches?.(KEYBOARD_INPUT_SELECTOR)) document.body.classList.remove('keyboard-open');
}, true);
// 2e filet de sécurité, indépendant du précédent : fermer le clavier avec le
// bouton dédié du clavier iOS (chevron "masquer le clavier") ne déclenche
// pas toujours focusout/click sur l'appli (bug connu de WebKit — rapporté en
// usage réel : la barre du bas restait invisible, aucun tap n'étant reçu là
// où elle devrait être puisqu'elle a pointer-events:none tant que
// keyboard-open est posée). L'événement resize de visualViewport, lui, se
// déclenche de façon fiable à chaque ouverture/fermeture du clavier virtuel,
// quel que soit le geste qui l'a fermé — on s'en sert pour resynchroniser la
// classe sur l'état réel du focus plutôt que de deviner depuis un événement
// de clic qui a pu ne jamais arriver.
window.visualViewport?.addEventListener('resize', () => {
  const active = document.activeElement;
  if (!active?.matches?.(KEYBOARD_INPUT_SELECTOR)) {
    document.body.classList.remove('keyboard-open');
    return;
  }
  // Bug connu de Safari iOS en PWA "standalone" (voir manifest.json) : au lieu
  // de simplement faire apparaître le clavier au-dessus du champ, la page
  // entière se retrouve parfois scrollée jusqu'à son maximum, laissant le
  // champ en cours de saisie caché en haut de l'écran ou sous le clavier.
  // L'événement resize de visualViewport se déclenche une fois le clavier
  // stabilisé (ouverture comme fermeture) : on recadre nous-même le champ
  // actif sur ce qu'a réellement décidé Safari, plutôt que de lui faire
  // confiance.
  active.scrollIntoView({ block: 'center', behavior: 'smooth' });
});
// 3e filet : revenir sur l'appli (changement d'app, verrouillage de l'écran
// pendant une saisie...) ferme forcément le clavier entre-temps, même si
// aucun des événements ci-dessus n'a pu se déclencher pendant l'absence.
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && !document.activeElement?.matches?.(KEYBOARD_INPUT_SELECTOR)) {
    document.body.classList.remove('keyboard-open');
  }
});

// ===== TIRER POUR ACTUALISER =====
// Geste standard : tirer vers le bas tout en haut de l'écran relance un
// chargement complet. Réutilise loadAppData() (déjà appelé au démarrage et
// après restauration de sauvegarde) : cache local réaffiché instantanément,
// puis rafraîchi depuis le serveur en arrière-plan — jamais de double appel
// pendant qu'un rafraîchissement est déjà en cours. Ignoré si le geste
// démarre sur la carte (Leaflet a besoin de ses propres gestes tactiles) ou
// dans une fenêtre superposée (menu, recherche, visionneuse photo).
const PULL_REFRESH_THRESHOLD = 70;
// Marge avant de considérer le geste comme un "tirer pour actualiser" : sans
// elle, le moindre micro-mouvement du doigt pendant un tap tout en haut d'une
// page (ex. le bouton "Générer rapport hebdomadaire", premier élément de
// l'onglet Bilan) était intercepté comme un début de pull-to-refresh — le
// preventDefault() qui suit annule alors le tap avant qu'il n'atteigne le
// bouton.
const PULL_REFRESH_DEAD_ZONE = 10;
const pullRefreshEl = document.getElementById('pullRefreshIndicator');
let pullRefreshStartY = null;
let pullRefreshActive = false;

function pullRefreshShouldArm(target) {
  return (
    !pullRefreshActive &&
    window.scrollY === 0 &&
    document.getElementById('app').classList.contains('visible') &&
    !target.closest?.('#map, .modal-overlay, .lightbox, .search-overlay')
  );
}

document.addEventListener('touchstart', (e) => {
  pullRefreshStartY = pullRefreshShouldArm(e.target) ? e.touches[0].clientY : null;
}, { passive: true });

document.addEventListener('touchmove', (e) => {
  if (pullRefreshStartY === null || pullRefreshActive) return;
  const delta = e.touches[0].clientY - pullRefreshStartY;
  if (delta <= 0 || window.scrollY > 0) {
    pullRefreshEl.style.height = '0px';
    pullRefreshEl.classList.remove('ready');
    return;
  }
  if (delta < PULL_REFRESH_DEAD_ZONE) return;
  e.preventDefault();
  const height = Math.min((delta - PULL_REFRESH_DEAD_ZONE) * 0.5, 90);
  pullRefreshEl.style.height = `${height}px`;
  pullRefreshEl.classList.toggle('ready', height >= PULL_REFRESH_THRESHOLD);
}, { passive: false });

document.addEventListener('touchend', async () => {
  if (pullRefreshStartY === null || pullRefreshActive) { pullRefreshStartY = null; return; }
  pullRefreshStartY = null;
  const shouldRefresh = pullRefreshEl.classList.contains('ready');
  if (!shouldRefresh) {
    pullRefreshEl.style.height = '0px';
    return;
  }
  pullRefreshActive = true;
  pullRefreshEl.style.height = '48px';
  pullRefreshEl.classList.remove('ready');
  pullRefreshEl.classList.add('refreshing');
  try {
    await loadAppData();
    ui.showToast('Actualisé');
  } finally {
    pullRefreshEl.classList.remove('refreshing');
    pullRefreshEl.style.height = '0px';
    pullRefreshActive = false;
  }
});

// ===== RECHERCHE UNIFIÉE =====
document.getElementById('globalSearchBtn').addEventListener('click', () => {
  overlayTriggers.globalSearchOverlay = document.activeElement;
  document.getElementById('globalSearchOverlay').hidden = false;
  document.getElementById('globalSearchInput').value = '';
  document.getElementById('globalSearchResults').innerHTML = '';
  document.getElementById('globalSearchInput').focus();
});

function closeGlobalSearch() {
  document.getElementById('globalSearchOverlay').hidden = true;
  returnFocusAfterOverlay('globalSearchOverlay');
}
document.getElementById('closeGlobalSearchBtn').addEventListener('click', closeGlobalSearch);

document.getElementById('globalSearchInput').addEventListener('input', (e) => {
  ui.renderGlobalSearchResults(e.target.value);
});

document.getElementById('globalSearchResults').addEventListener('click', (e) => {
  const siteItem = e.target.closest('[data-action="goto-search-site"]');
  const ficheItem = e.target.closest('[data-action="goto-search-fiche"]');
  const histItem = e.target.closest('[data-action="goto-search-hist"]');
  const query = document.getElementById('globalSearchInput').value;

  if (siteItem) {
    closeGlobalSearch();
    ui.switchTab('sites');
    ui.selectSite(siteItem.dataset.id);
    loadSiteDetailIfNeeded(siteItem.dataset.id);
  } else if (ficheItem) {
    closeGlobalSearch();
    ui.switchTab('fiches');
    document.getElementById('ficheSearch').value = query;
    ui.renderFiches(query);
  } else if (histItem) {
    closeGlobalSearch();
    ui.switchTab('historique');
    document.getElementById('histSearch').value = query;
    ui.renderHistorique(histFilter, query);
  }
});

// ===== SYNC PILL =====
let errorToastShown = false;

// Met à jour state.syncQueueKeys immédiatement après avoir mis un élément en
// file d'attente (ronde/action/fiche/session MES), pour que le repère "en
// attente" (ui.syncPendingMark) soit juste dès l'ajout — sinon il ne
// deviendrait correct qu'au prochain passage de refreshSyncPendingKeys(),
// potentiellement 5 minutes plus tard (minuteur périodique).
async function queueSyncTracked(entityType, action, payload) {
  await dbLayer.queueSync(entityType, action, payload);
  const id = payload.id ?? payload.substation_id;
  if (id) state.syncQueueKeys.add(`${entityType}:${id}`);
}

// Le badge global "en attente (N)" ne dit pas LEQUEL des N éléments bloque —
// pile ce qui rendait la file d'Axel incompréhensible. On recalcule ici les
// ids précis encore dans la file locale, pour un repère par élément dans les
// listes (voir syncPendingMark() dans ui.js) plutôt qu'un chiffre global.
async function refreshSyncPendingKeys() {
  const queue = await dbLayer.getSyncQueue();
  const keys = new Set();
  for (const item of queue) {
    const id = item.payload?.id ?? item.payload?.substation_id;
    if (id) keys.add(`${item.entity_type}:${id}`);
  }
  state.syncQueueKeys = keys;
  if (state.currentTab === 'actions') ui.renderActions();
  else if (state.currentTab === 'fiches') ui.renderFiches(document.getElementById('ficheSearch').value);
  else if (state.currentTab === 'mes') ui.renderMesHistory();
  else if (state.currentTab === 'historique') ui.renderHistorique(histFilter, document.getElementById('histSearch').value);
}

setSyncStatusListener((status, count, error) => {
  refreshSyncPendingKeys();
  const pill = document.getElementById('syncPill');
  const label = document.getElementById('syncLabel');
  pill.className = `sync-pill ${status === 'synced' ? '' : status}`;
  if (status === 'synced') label.textContent = 'à jour';
  else if (status === 'offline') label.textContent = `hors-ligne (${count})`;
  else if (status === 'error') {
    label.textContent = error?.code === 'UNAUTHORIZED' ? `session expirée (${count})` : `échec de synchro (${count})`;
    // Un seul toast à l'entrée dans cet état, pas un à chaque nouvelle
    // tentative ratée (toutes les 5 min) : sinon ça spamme le technicien
    // sans rien lui apprendre de plus après le premier.
    if (!errorToastShown) {
      errorToastShown = true;
      ui.showToast(
        error?.code === 'UNAUTHORIZED'
          ? `Session expirée : déconnecte-toi puis reconnecte-toi pour synchroniser t${count > 1 ? 'es' : 'on'} ${count} élément${count > 1 ? 's' : ''} en attente. Rien n'est perdu, ils sont toujours sur ce téléphone.`
          : `Impossible de synchroniser t${count > 1 ? 'es' : 'on'} ${count} élément${count > 1 ? 's' : ''} en attente. Touche le badge "${label.textContent}" en haut pour réessayer.`
      );
    }
  } else {
    errorToastShown = false;
    label.textContent = `en attente (${count})`;
  }
});

document.getElementById('syncPill').addEventListener('click', async () => {
  ui.showToast('Tentative de synchronisation...');
  try {
    const result = await syncNow();
    if (result.skipped) ui.showToast('Toujours hors-ligne — réessaie quand tu as du réseau');
    else if ((result.errors || []).length === 0) ui.showToast('Synchronisation réussie');
  } catch (err) {
    ui.showToast(err.code === 'UNAUTHORIZED' ? 'Session expirée : déconnecte-toi puis reconnecte-toi' : 'Échec de synchronisation, nouvelle tentative dans quelques minutes');
  }
});

// Le serveur a rejeté certaines entrées : soit une donnée invalide (reste en
// file, sera retentée), soit un conflit d'édition sur une fiche (deux
// techniciens l'ont modifiée hors ligne en même temps) — dans ce cas on ne
// retente jamais l'envoi tel quel (il échouerait indéfiniment). Les deux
// versions sont mises de côté pour que le technicien les compare et
// choisisse lui-même quoi garder, champ par champ — jamais un écrasement
// automatique et jamais une perte silencieuse.
// Persisté (pas juste un Set en mémoire) : un élément qui échoue à chaque
// tentative (ex: contrainte FOREIGN KEY) resynchronise en boucle toutes les
// 5 minutes, y compris à chaque réouverture de l'appli — sans survivre au
// rechargement de page, le dédoublonnage en mémoire seul laissait réafficher
// un nouveau toast à chaque ouverture, indéfiniment, pour la même cause déjà
// vue. Montré une fois pour de bon tant que l'erreur ne change pas.
const SHOWN_SYNC_ERRORS_KEY = 'shown_sync_error_keys_v1';
function loadShownSyncErrorKeys() {
  try {
    return new Set(JSON.parse(localStorage.getItem(SHOWN_SYNC_ERRORS_KEY) || '[]'));
  } catch {
    return new Set();
  }
}
// api/sync.js renvoie certains rejets sous forme de code anglais en
// MAJUSCULES plutôt qu'un message déjà traduit (FORBIDDEN_NOT_AXEL,
// FORBIDDEN_NOT_OWNER, CONFLICT) — sans ça, le toast ci-dessous affichait ce
// code brut tel quel ("Échec de synchro (substation) : FORBIDDEN_NOT_AXEL"),
// incompréhensible pour un technicien. Les autres messages du serveur (ex.
// "Site introuvable") sont déjà en français et passent inchangés.
const SYNC_ERROR_LABELS = {
  FORBIDDEN_NOT_AXEL: 'action réservée à Axel',
  FORBIDDEN_NOT_OWNER: "tu n'es pas à l'origine de cet élément",
  CONFLICT: 'modifié entre-temps par quelqu\'un d\'autre',
};

const shownSyncErrorKeys = loadShownSyncErrorKeys();
function saveShownSyncErrorKeys() {
  try {
    localStorage.setItem(SHOWN_SYNC_ERRORS_KEY, JSON.stringify([...shownSyncErrorKeys]));
  } catch {
    // Pas grave : au pire un toast déjà vu se réaffiche une fois de plus.
  }
}
setSyncErrorListener(async (failedItems, errors) => {
  const errorById = new Map(errors.map((e) => [e.id, e.error]));
  const other = [];
  for (const item of failedItems) {
    const code = errorById.get(item.id);
    if (item.entity_type === 'fiche' && code === 'CONFLICT') {
      await captureFicheConflict(item);
    } else if (item.entity_type === 'fiche' && code === 'FORBIDDEN_NOT_OWNER') {
      await rejectNonOwnedFicheEdit(item);
    } else {
      other.push(item);
    }
  }
  if (other.length > 0) {
    // Le message précis du serveur est affiché quand il y a peu d'éléments
    // concernés (typiquement un ou deux) : un rejet répété (pas un simple
    // aléa réseau) reste sinon invisible derrière un message générique,
    // impossible à diagnostiquer sans ça. Affiché en "sticky" (ne disparaît
    // qu'au clic) pour laisser le temps de le lire ou d'en faire une capture
    // d'écran, plutôt qu'un toast classique qui s'efface après 2,6s. Montré
    // une seule fois par élément+raison — sinon la même tentative automatique
    // toutes les 5 minutes en réafficherait un nouveau indéfiniment.
    if (other.length <= 3) {
      other.forEach((item) => {
        const code = errorById.get(item.id) || 'raison inconnue';
        const key = `${item.id}:${code}`;
        if (shownSyncErrorKeys.has(key)) return;
        shownSyncErrorKeys.add(key);
        saveShownSyncErrorKeys();
        ui.showToast(`Échec de synchro (${item.entity_type}) : ${SYNC_ERROR_LABELS[code] || code}`, { sticky: true });
      });
    } else {
      ui.showToast(`${other.length} éléments n'ont pas pu être synchronisés, nouvelle tentative automatique`);
    }
  }
});

// Affiche une progression pendant l'envoi (utile surtout avec des photos,
// où la synchro peut prendre plusieurs dizaines de secondes) : sans ça, le
// badge reste figé sur "en attente" tout du long, sans aucun signe que ça
// avance réellement. Le statut final (à jour / en attente / échec) reprend
// la main dès que syncNow() se termine, via refreshSyncStatus() plus haut.
setSyncProgressListener((processed, total) => {
  if (total === 0 || processed >= total) return;
  const pill = document.getElementById('syncPill');
  const label = document.getElementById('syncLabel');
  pill.className = 'sync-pill pending';
  label.textContent = `synchro… ${Math.round((processed / total) * 100)}%`;
});

async function captureFicheConflict(item) {
  const localFiche = item.payload;
  // Cette version précise n'existe plus côté serveur : retenter l'envoi tel
  // quel échouerait indéfiniment (le toast reviendrait à chaque synchro).
  await dbLayer.clearSyncQueueItems([item.id]);

  let serverFiche = null;
  try {
    const fresh = await api.fetchFiches();
    serverFiche = fresh.find((f) => f.id === localFiche.id) || null;
  } catch {
    // Hors-ligne : on retentera de récupérer la version serveur au prochain
    // cycle de synchro (le conflit reste affiché en attendant).
  }
  if (!serverFiche) return;

  // La liste affichée doit refléter la vraie version en base tant que le
  // conflit n'est pas résolu (jamais la tentative locale rejetée).
  state.fiches = state.fiches.map((f) => (f.id === serverFiche.id ? serverFiche : f));
  await dbLayer.put('fiches', serverFiche);

  const conflict = { id: `CONFLICT_${localFiche.id}_${Date.now()}`, ficheId: localFiche.id, localFiche, serverFiche, detectedAt: Date.now() };
  await dbLayer.addFicheConflict(conflict);
  state.ficheConflicts.push(conflict);

  // Le conteneur du bandeau de conflit existe toujours dans le DOM (même
  // onglet caché) : le remettre à jour tout de suite, pas seulement si
  // l'onglet Fiches est déjà ouvert, sinon le technicien ne le verrait
  // qu'après un rechargement complet de l'appli.
  ui.renderFicheConflicts();
  if (state.currentTab === 'fiches') ui.renderFiches(document.getElementById('ficheSearch').value);
  ui.renderHistorique(histFilter, document.getElementById('histSearch').value);
  ui.showToast(`${serverFiche.tech || 'Un collègue'} a modifié "${serverFiche.title}" en même temps que toi — va dans l'onglet Fiches pour comparer et fusionner.`);
}

// Seul l'auteur d'une fiche terrain peut la modifier (voir api/sync.js). Le
// bouton "Modifier" est déjà caché côté UI pour une fiche qui n'appartient
// pas au technicien connecté ; ce cas ne devrait donc arriver qu'en cas
// d'état local périmé (ex : la fiche a changé de propriétaire entre-temps,
// improbable, ou une modification restée en file depuis avant ce
// changement de règle). On n'insiste jamais : pas de nouvelle tentative,
// on resynchronise la vraie version et on prévient.
async function rejectNonOwnedFicheEdit(item) {
  await dbLayer.clearSyncQueueItems([item.id]);
  let title = item.payload.title;
  try {
    const fresh = await api.fetchFiches();
    const serverFiche = fresh.find((f) => f.id === item.payload.id);
    if (serverFiche) {
      title = serverFiche.title;
      // Pour un "delete" rejeté, la fiche avait déjà été retirée de
      // state.fiches par softDelete() avant l'échec de synchro (voir
      // onCommit) : un simple .map() ne la réinsère pas puisqu'elle n'a plus
      // d'entrée à remplacer, elle resterait invisible jusqu'au prochain
      // rechargement complet malgré son existence bien réelle côté serveur.
      const exists = state.fiches.some((f) => f.id === serverFiche.id);
      state.fiches = exists ? state.fiches.map((f) => (f.id === serverFiche.id ? serverFiche : f)) : [...state.fiches, serverFiche];
      await dbLayer.put('fiches', serverFiche);
    }
  } catch {
    // Hors-ligne : la version correcte reviendra au prochain chargement de l'appli.
  }
  if (state.currentTab === 'fiches') ui.renderFiches(document.getElementById('ficheSearch').value);
  ui.renderHistorique(histFilter, document.getElementById('histSearch').value);
  const verb = item.action === 'delete' ? 'supprimer' : 'modifier';
  ui.showToast(`Tu ne peux ${verb} que les fiches que tu as créées${title ? ` ("${title}")` : ''} — elle appartient à un autre technicien.`);
}

document.getElementById('ficheConflicts').addEventListener('click', async (e) => {
  const openBtn = e.target.closest('[data-action="open-fiche-conflict"]');
  if (openBtn) {
    ui.openFicheConflict(openBtn.dataset.id);
    return;
  }
  const closeBtn = e.target.closest('[data-action="close-fiche-conflict"]');
  if (closeBtn) {
    ui.closeFicheConflict();
    return;
  }
  const confirmBtn = e.target.closest('[data-action="confirm-fiche-conflict"]');
  if (confirmBtn) {
    const conflict = state.ficheConflicts.find((c) => c.id === confirmBtn.dataset.id);
    if (!conflict) return;

    // Reconstitue le champ choisi (local/serveur) pour chaque champ affiché,
    // en partant de la version serveur à jour (donc son .version courant,
    // indispensable pour que la synchro qui suit soit acceptée).
    const merged = { ...conflict.serverFiche };
    for (const { field } of ui.FICHE_CONFLICT_FIELDS) {
      const picked = document.querySelector(`input[name="conflict-${conflict.id}-${field}"]:checked`);
      if (picked && picked.value === 'local') merged[field] = conflict.localFiche[field];
    }
    // Photos : fusionnées (les deux techniciens ont pu en ajouter chacun de leur côté).
    const serverPhotos = conflict.serverFiche.photos || [];
    const localPhotos = conflict.localFiche.photos || [];
    const byId = new Map(serverPhotos.map((p) => [p.id, p]));
    for (const p of localPhotos) if (!byId.has(p.id)) byId.set(p.id, p);
    merged.photos = Array.from(byId.values());

    await dbLayer.put('fiches', merged);
    await queueSyncTracked('fiche', 'upsert', merged);
    state.fiches = state.fiches.map((f) => (f.id === merged.id ? merged : f));

    await dbLayer.removeFicheConflict(conflict.id);
    state.ficheConflicts = state.ficheConflicts.filter((c) => c.id !== conflict.id);
    ui.closeFicheConflict();
    ui.renderFiches(document.getElementById('ficheSearch').value);
    ui.showToast('Fusion enregistrée, en cours de synchronisation');
    syncNow().catch(() => {});
  }
});

// ===== LOGIN =====
// Connexion sans mot de passe via un lien secret (?auto=<jeton>) — demandé
// par Axel pour le compte de Mohamed Ali, prévenu que quiconque possède ce
// lien précis entre directement sans rien taper. Le jeton est retiré de
// l'URL tout de suite après usage (history.replaceState) pour ne pas
// traîner dans l'historique du navigateur plus longtemps que nécessaire.
async function tryAutologin() {
  const params = new URLSearchParams(location.search);
  const token = params.get('auto');
  if (!token) return false;
  params.delete('auto');
  const clean = location.pathname + (params.toString() ? `?${params}` : '') + location.hash;
  history.replaceState(null, '', clean);
  try {
    const data = await api.autologin(token);
    api.setSession(data.token, data.user);
    state.user = data.user;
    await enterApp();
    return true;
  } catch {
    return false;
  }
}

window.addEventListener('load', async () => {
  initTheme();
  if (await tryAutologin()) return;
  const token = api.getToken();
  const cachedUser = api.getStoredUser();
  if (token && cachedUser) {
    try {
      const user = await api.verifyToken();
      if (user === null) {
        api.clearSession();
        return;
      }
      state.user = user;
    } catch {
      state.user = cachedUser;
    }
    await enterApp();
  }
});

loginForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  loginError.style.display = 'none';
  const email = document.getElementById('loginEmail').value;
  const password = document.getElementById('loginPassword').value;
  try {
    const data = await api.login(email, password);
    api.setSession(data.token, data.user);
    state.user = data.user;
    await enterApp();
  } catch (err) {
    loginError.textContent = err.message || 'Erreur réseau';
    loginError.style.display = 'block';
  }
});

// Ferme au tap n'importe où sauf sur la photo elle-même (fond ou bouton croix).
document.getElementById('photoLightbox').addEventListener('click', (e) => {
  if (e.target.id === 'lightboxImg') return;
  ui.closePhotoLightbox();
});

document.getElementById('logoutBtn').addEventListener('click', async () => {
  await api.logout();
  api.clearSession();
  state.user = null;
  appEl.classList.remove('visible');
  loginScreen.style.display = 'flex';
  loginForm.reset();
});

// Montré une seule fois par appareil, à la toute première ouverture de
// l'appli (rien n'orientait un nouveau technicien avant ça) — jamais
// reproposé ensuite, même après une déconnexion/reconnexion ou une mise à
// jour, pour ne pas gêner l'usage quotidien d'un technicien qui connaît
// déjà l'appli.
// v2 : re-déclenché volontairement une fois pour tout le monde suite au
// changement de barre d'onglets (ajout d'Aujourd'hui, Historique déplacé
// dans Plus) — ceux qui avaient déjà vu la v1 ont besoin de l'explication
// mise à jour, pas seulement les nouveaux arrivants.
const WELCOME_SEEN_KEY = 'welcome_seen_v2';
function showWelcomeIfFirstTime() {
  if (localStorage.getItem(WELCOME_SEEN_KEY)) return;
  overlayTriggers.welcomeOverlay = document.activeElement;
  document.getElementById('welcomeOverlay').hidden = false;
  document.getElementById('closeWelcomeBtn').focus();
}
function closeWelcome() {
  localStorage.setItem(WELCOME_SEEN_KEY, '1');
  document.getElementById('welcomeOverlay').hidden = true;
  returnFocusAfterOverlay('welcomeOverlay');
}
document.getElementById('closeWelcomeBtn').addEventListener('click', closeWelcome);
document.getElementById('welcomeOverlay').addEventListener('click', (e) => {
  if (e.target.id === 'welcomeOverlay') closeWelcome();
});

async function enterApp() {
  loginScreen.style.display = 'none';
  appEl.classList.add('visible');
  document.getElementById('userLabel').textContent = `${state.user.prenom} ${state.user.nom}`.trim();
  showWelcomeIfFirstTime();
  webauthnPlatformAvailable().then((available) => {
    document.getElementById('webauthnAccountCard').hidden = !available;
    if (available) renderWebauthnCredentialsList();
  });
  document.getElementById('startNetworkDrawBtn').hidden = !ui.isAxel();
  document.getElementById('gpsBackfillBtn').hidden = !ui.isAxel() || !!localStorage.getItem('gps_backfill_done_v1');
  // Cache les onglets non autorisés pour ce compte (voir allowedTabs côté
  // serveur) et la page admin "Comptes" pour tout le monde sauf Axel.
  ui.applyTabVisibility();
  // Silencieux (pas de bouton ni de toast) : juste une migration de schéma,
  // sans rien à décider ni à montrer. Protégé par un flag local pour ne pas
  // réessayer à chaque connexion une fois fait ; en cas d'échec (hors-ligne,
  // etc.) le flag n'est pas posé et on retentera à la prochaine connexion.
  if (ui.isAxel() && !localStorage.getItem('meter_columns_migrated_v1')) {
    api
      .requestAddMeterValueColumns()
      .then(() => localStorage.setItem('meter_columns_migrated_v1', '1'))
      .catch(() => {});
  }
  if (ui.isAxel() && !localStorage.getItem('action_closure_columns_migrated_v1')) {
    api
      .requestAddActionClosureColumns()
      .then(() => localStorage.setItem('action_closure_columns_migrated_v1', '1'))
      .catch(() => {});
  }
  if (ui.isAxel() && !localStorage.getItem('permission_column_migrated_v1')) {
    api
      .requestAddPermissionColumn()
      .then(() => localStorage.setItem('permission_column_migrated_v1', '1'))
      .catch(() => {});
  }
  // requestAddPermissionColumn() a été élargie après coup pour ajouter aussi
  // autologin_token (voir addAccountColumns() côté serveur) — mais le drapeau
  // ci-dessus avait déjà tourné une fois sur l'appareil d'Axel avant cet
  // ajout, donc il ne se redéclencherait jamais pour cette nouvelle colonne
  // sans un drapeau à part ("Erreur serveur" au clic sur "Générer" tant que
  // la colonne n'existe pas). Nouveau drapeau dédié, même fonction serveur
  // (déjà idempotente, elle revérifie chaque colonne avant de l'ajouter).
  if (ui.isAxel() && !localStorage.getItem('autologin_column_migrated_v1')) {
    api
      .requestAddPermissionColumn()
      .then(() => localStorage.setItem('autologin_column_migrated_v1', '1'))
      .catch(() => {});
  }
  // Démarrée en parallèle de loadAppData(), jamais attendue : la carte
  // apparaîtra dès que Leaflet est prêt, sans retarder le reste de l'appli.
  ensureLeaflet()
    .then(() => {
      initMap();
      renderSiteMarkers();
      invalidateMapSize();
      const reseauMap = initReseauMap();
      if (reseauMap) initNetworkDrawHandlers(reseauMap);
      refreshReseauMap();
    })
    .catch(() => {
      const mapEl = document.getElementById('map');
      if (mapEl && !isMapAvailable()) {
        mapEl.innerHTML =
          '<div class="map-offline-note">Carte indisponible hors-ligne pour l\'instant — elle se chargera au prochain accès réseau, puis restera disponible hors-ligne.</div>';
      }
      const reseauMapEl = document.getElementById('reseauMap');
      if (reseauMapEl && !isMapAvailable()) {
        reseauMapEl.innerHTML =
          '<div class="map-offline-note">Carte indisponible hors-ligne pour l\'instant — elle se chargera au prochain accès réseau, puis restera disponible hors-ligne.</div>';
      }
    });
  await loadAppData();
}

// ===== FUSION LOCAL / SERVEUR (offline-first) =====
// Le serveur écrase les entrées connues, mais on garde les entrées créées
// localement (hors-ligne) qui n'ont pas encore été synchronisées. On garde
// aussi telles quelles les entrées qui ont une modification encore en file
// d'attente (pendingIds) : sinon un rechargement de l'appli avant que cette
// modification n'ait fini de synchroniser affiche la version serveur
// (encore ancienne) à la place de la modification du technicien — pas une
// perte de données (la file la renverra), mais une régression d'affichage
// trompeuse le temps que ça synchronise.
function mergeById(local, server, pendingIds) {
  const map = new Map(local.map((item) => [item.id, item]));
  server.forEach((item) => {
    if (pendingIds && pendingIds.has(item.id)) return;
    map.set(item.id, item);
  });
  return Array.from(map.values());
}

let histFilter = 'tous';
let siteSectorFilter = 'tous';
// Centralise les (nombreux) points de rafraîchissement de la liste des
// sites : chacun doit repasser par la recherche ET le filtre de secteur en
// cours, sans quoi un rafraîchissement déclenché depuis ailleurs (Bilan,
// Actions...) écraserait silencieusement le filtre actif de l'utilisateur.
function refreshSiteList() {
  ui.renderSiteList(document.getElementById('siteSearch').value, siteSectorFilter);
}

// true tant que la toute première récupération réseau (premier lancement,
// cache local vide) n'est pas terminée — permet de continuer à afficher le
// squelette de chargement de la liste des sites même si le technicien
// change d'onglet avant que les données ne soient arrivées, au lieu que le
// gestionnaire de clic sur l'onglet n'écrase le squelette par la liste
// (encore vide à ce moment-là) et son message "Aucun site trouvé".
let firstLoadInFlight = false;

// Suppression différée avec "Annuler" (fiches/actions/MES/rondes) : l'élément
// disparaît immédiatement de toutes les listes (state.pendingDeleteIds, lu
// par les fonctions de rendu concernées) mais n'est réellement supprimé de
// la base locale ni de la file de synchro qu'après le délai du toast, sans
// clic sur "Annuler" — jusqu'ici la suppression individuelle était instantanée
// et définitive, sans confirmation ni retour possible.
function softDelete(id, message, { onCommit, refresh }) {
  state.pendingDeleteIds.add(id);
  refresh();
  ui.showUndoToast(message, {
    onUndo: () => {
      state.pendingDeleteIds.delete(id);
      refresh();
    },
    onCommit: async () => {
      state.pendingDeleteIds.delete(id);
      await onCommit();
      refresh();
    },
  });
}

function getSiteThreshold() {
  return Number(localStorage.getItem('site_threshold_days_v6')) || 30;
}

function checkOverdueReminders() {
  if (localStorage.getItem('reminders_enabled_v6') !== '1') return;
  if (!('Notification' in window) || Notification.permission !== 'granted') return;
  const lastVisit = {};
  state.rondes.forEach((r) => {
    if (!r.date) return;
    const t = new Date(r.date).getTime();
    if (!lastVisit[r.substation_id] || t > lastVisit[r.substation_id]) lastVisit[r.substation_id] = t;
  });
  const threshold = getSiteThreshold();
  const now = Date.now();
  const overdueCount = state.substations.filter((s) => {
    const last = lastVisit[s.id];
    const days = last ? (now - last) / 86400000 : Infinity;
    return days > threshold;
  }).length;

  const lastNotif = Number(localStorage.getItem('reminders_last_notif_v6') || 0);
  if (overdueCount > 0 && now - lastNotif > 12 * 60 * 60 * 1000) {
    new Notification('Ronde V6 — Sites en retard', {
      body: `${overdueCount} site${overdueCount > 1 ? 's' : ''} non visité${overdueCount > 1 ? 's' : ''} depuis plus de ${threshold} jours.`,
    });
    localStorage.setItem('reminders_last_notif_v6', String(now));
  }
}

// ===== DÉTECTION D'ARRIVÉE SUR SITE (géolocalisation) =====
// Demandé par Axel : être notifié et pouvoir démarrer la ronde dès qu'il
// arrive près d'un site connu. Même limite que checkOverdueReminders()
// ci-dessus : fonctionne tant que l'appli est ouverte ou vient d'être
// utilisée (le navigateur suspend la géolocalisation en arrière-plan,
// surtout sur iPhone) — pas une vraie détection en tâche de fond.
const ARRIVAL_RADIUS_M = 150;
// Une fois notifié pour un site, on ne renotifie pas tant qu'on reste dans
// les parages (éviterait un rappel toutes les 2 minutes pendant toute la
// ronde) — mais on redevient notifiable après ce délai, au cas où on revient
// un autre jour.
const ARRIVAL_COOLDOWN_MS = 4 * 60 * 60 * 1000;
const ARRIVAL_CHECK_INTERVAL_MS = 2 * 60 * 1000;

function haversineMeters(lat1, lon1, lat2, lon2) {
  const R = 6371000;
  const toRad = (d) => (d * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(a));
}

function loadArrivalNotified() {
  try {
    return JSON.parse(localStorage.getItem('arrival_notified_v6') || '{}');
  } catch {
    return {};
  }
}

function saveArrivalNotified(map) {
  try {
    localStorage.setItem('arrival_notified_v6', JSON.stringify(map));
  } catch {
    // Pas grave : au pire une notification déjà vue se redéclenche une fois.
  }
}

// Sélectionne le site dans l'onglet Ronde exactement comme si le technicien
// l'avait choisi dans les suggestions (voir pickRondeSubstation ci-dessous
// dans ce fichier) — pas juste remplir le champ texte, pour que notes
// d'accès/alertes de site/centrage carte suivent aussi.
function startRondeOnSite(substation) {
  ui.switchTab('ronde');
  pickRondeSubstation(substation);
}

function notifySiteArrival(substation) {
  ui.showToast(`Tu es sur ${substation.name} — touche pour démarrer la ronde`, { sticky: true });
  try {
    const notif = new Notification('Ronde V6', {
      body: `Tu es sur ${substation.name} — toucher pour démarrer la ronde.`,
      tag: `arrival-${substation.id}`,
    });
    notif.onclick = () => {
      window.focus();
      startRondeOnSite(substation);
    };
  } catch {
    // Notification peut échouer silencieusement sur certains navigateurs
    // (ex. non supportée) — le toast ci-dessus suffit alors à prévenir.
  }
}

function checkSiteArrival() {
  if (localStorage.getItem('geofence_enabled_v6') !== '1') return;
  if (!('Notification' in window) || Notification.permission !== 'granted') return;
  if (!navigator.geolocation) return;

  navigator.geolocation.getCurrentPosition(
    (pos) => {
      const { latitude, longitude } = pos.coords;
      const notified = loadArrivalNotified();
      const now = Date.now();
      Object.keys(notified).forEach((id) => {
        if (now - notified[id] > ARRIVAL_COOLDOWN_MS) delete notified[id];
      });

      let nearest = null;
      let nearestDist = Infinity;
      state.substations.forEach((s) => {
        if (s.lat == null || s.lon == null) return;
        const d = haversineMeters(latitude, longitude, s.lat, s.lon);
        if (d < nearestDist) {
          nearestDist = d;
          nearest = s;
        }
      });

      if (nearest && nearestDist <= ARRIVAL_RADIUS_M && !notified[nearest.id]) {
        notified[nearest.id] = now;
        notifySiteArrival(nearest);
      }
      saveArrivalNotified(notified);
    },
    () => {}, // échec silencieux (hors-ligne, position indisponible/refusée, timeout) : on retentera au prochain intervalle
    { maximumAge: 60000, timeout: 20000 }
  );
}

// Suspendu quand l'onglet n'est pas visible (économie de batterie/data) et
// relancé au retour — voir le visibilitychange plus bas.
let geofenceIntervalId = null;
function startGeofenceWatch() {
  if (geofenceIntervalId || localStorage.getItem('geofence_enabled_v6') !== '1') return;
  checkSiteArrival();
  geofenceIntervalId = setInterval(checkSiteArrival, ARRIVAL_CHECK_INTERVAL_MS);
}
function stopGeofenceWatch() {
  if (geofenceIntervalId) clearInterval(geofenceIntervalId);
  geofenceIntervalId = null;
}
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') startGeofenceWatch();
  else stopGeofenceWatch();
});

// Date et heure "maintenant" sur la ronde : appelé au chargement de l'appli,
// à chaque retour sur l'onglet Ronde, et après l'archivage d'une ronde —
// sans ça, un technicien qui enchaîne plusieurs rondes dans la même session
// (sans recharger l'appli entre chacune) se retrouvait avec l'horodatage de
// la toute première ronde encore affiché pour la suivante, obligé de le
// corriger à la main à chaque fois.
function refreshRondeDateTime() {
  document.getElementById('rondeDate').value = new Date().toISOString().split('T')[0];
  document.getElementById('rondeHeure').value = new Date().toTimeString().slice(0, 5);
}

// Regroupe tous les rendus dépendant des données (substations/fiches/
// rondes/actions/mes) : appelée deux fois par loadAppData() — une première
// fois immédiatement avec le cache local, une seconde fois une fois le
// réseau revenu avec les données fraîches. Chaque appel doit être sûr sans
// effet de bord cumulatif : ce sont les mêmes fonctions déjà utilisées
// partout ailleurs dans l'appli après chaque sauvegarde.
function renderAllData() {
  ui.renderAujourdhui();
  refreshSiteList();
  ui.renderControls();
  ui.renderRondeStatut();
  ui.renderRondeType();
  ui.renderBilan();
  ui.renderBilanStats();
  ui.renderBilanTrend();
  ui.renderBilanStatusChart();
  ui.renderSitesNonVisites(getSiteThreshold());
  ui.renderPointsRecurrents();
  ui.renderSitesASurveiller();
  ui.renderActionsRetardSite();
  ui.renderFiches(document.getElementById('ficheSearch').value);
  ui.renderFicheConflicts();
  ui.renderActions();
  ui.renderMesCasPosteSelect();
  ui.renderMesEchangeurs();
  ui.renderMesNominalRecap();
  ui.renderMesChecks();
  ui.renderMesHistory();
  ui.renderHistorique(histFilter, document.getElementById('histSearch').value);
  ui.renderStorageUsage();
  refreshReseauMap();
}

function renderSiteMarkers() {
  renderMarkers(state.substations, (id) => {
    const s = state.substations.find((x) => x.id === id);
    if (s) {
      document.getElementById('rondeSubstation').value = s.name;
      onSubstationInput();
    }
  });
}

// ===== CHARGEMENT DES DONNÉES =====
async function loadAppData() {
  const queue = await dbLayer.getSyncQueue();
  const pendingIdsFor = (entityType) =>
    new Set(queue.filter((q) => q.entity_type === entityType && q.action === 'upsert').map((q) => q.payload.id));

  const [cachedSubstations, cachedFiches, cachedRondes, cachedActions, cachedMes, cachedNetworkPlan] = await Promise.all([
    dbLayer.getAll('substations'),
    dbLayer.getAll('fiches'),
    dbLayer.getAll('rondes'),
    dbLayer.getAll('actions'),
    dbLayer.getAll('mes'),
    dbLayer.getAll('network_plan'),
  ]);

  // ===== AFFICHAGE IMMÉDIAT DEPUIS LE CACHE LOCAL =====
  // Avant, l'appli attendait que les 5 requêtes réseau (même en parallèle)
  // aient toutes répondu avant d'afficher quoi que ce soit à l'écran — sur
  // un réseau de sous-sol lent ou une fonction serverless qui démarre à
  // froid, ça pouvait faire plusieurs secondes d'écran vide à chaque
  // ouverture. Le cache local (IndexedDB) contient déjà la quasi-totalité
  // des données d'une visite à l'autre : on l'affiche tout de suite —
  // l'attente perçue devient quasi nulle — puis on rafraîchit avec les
  // données fraîches dès que le réseau répond, sans jamais bloquer
  // l'affichage initial dessus.
  state.substations = cachedSubstations;
  state.fiches = cachedFiches;
  state.rondes = cachedRondes;
  state.actions = cachedActions;
  state.mesSessions = cachedMes;
  state.networkPlan = cachedNetworkPlan[0] ? { baseImage: cachedNetworkPlan[0].baseImage, strokes: cachedNetworkPlan[0].strokes } : null;
  state.ficheConflicts = await dbLayer.getFicheConflicts();

  renderAllData();
  // Première ouverture sur cet appareil (rien encore en cache) : la liste
  // des sites serait sinon affichée comme "vide" un instant, avant d'être
  // remplacée par les 140 sous-stations une fois le réseau revenu.
  firstLoadInFlight = cachedSubstations.length === 0;
  if (firstLoadInFlight) ui.renderSiteListSkeleton();

  refreshRondeDateTime();
  document.getElementById('rondeTech').value = `${state.user.prenom} ${state.user.nom}`.trim();
  document.getElementById('mesIntervenant').value = `${state.user.prenom} ${state.user.nom}`.trim();
  document.getElementById('siteThresholdDays').value = getSiteThreshold();
  updateGeofenceBtnLabel();
  // "Aujourd'hui" est l'onglet affiché à l'ouverture (voir index.html) : son
  // agenda d'équipe a besoin du même coup d'envoi explicite que
  // refreshRondeDateTime() juste au-dessus, puisque goToTab() — qui s'en
  // charge normalement — n'est pas appelé pour l'onglet déjà actif par défaut.
  refreshTeamCalendar();

  restoreRondeDraft();
  restoreMesDraft();
  restoreFicheDraft();

  checkOverdueReminders();
  startGeofenceWatch();

  // Leaflet est chargé à la demande (voir ensureLeaflet() dans enterApp()) :
  // à ce stade il n'est pas forcément encore prêt, initMap()/renderSiteMarkers()
  // ne font alors rien pour l'instant (voir map.js) — le message "carte
  // indisponible" n'est affiché que si le chargement échoue vraiment (voir
  // le .catch() d'ensureLeaflet() dans enterApp()), jamais juste parce qu'il
  // est encore en cours.
  initMap();
  renderSiteMarkers();
  invalidateMapSize();

  await refreshSyncStatus();
  syncNow().catch(() => {});

  // ===== RAFRAÎCHISSEMENT EN ARRIÈRE-PLAN DEPUIS LE SERVEUR =====
  // Les 5 entités sont récupérées EN PARALLÈLE plutôt que l'une après
  // l'autre (l'attente totale est celle de la requête la plus lente des 5,
  // pas leur somme), et ce bloc n'est plus attendu (await) par
  // loadAppData() : il continue en arrière-plan pendant que l'utilisateur
  // voit déjà l'écran rempli avec le cache. Chaque entité garde son propre
  // repli sur le cache local en cas d'échec individuel (une fiche
  // indisponible ne doit pas bloquer les rondes, par exemple).
  //
  // Rondes/actions/sessions MES : sur un appareil qui a déjà tout
  // l'historique en cache (mergeById() n'efface jamais une entrée locale
  // absente de la réponse serveur, il ne fait qu'ajouter/mettre à jour), on
  // ne redemande que ce qui a changé récemment plutôt que l'intégralité de
  // l'historique de toute l'équipe depuis le début — sans ça, ce poids ne
  // ferait que grossir à chaque ouverture au fil des mois. Un appareil qui
  // n'a encore rien en cache (première ouverture, appli réinstallée)
  // continue de tout récupérer d'un coup, comme avant.
  const RECENT_WINDOW_DAYS = 180;
  const sinceIso = new Date(Date.now() - RECENT_WINDOW_DAYS * 86400000).toISOString();
  Promise.all([
    (async () => {
      try {
        const fresh = await api.fetchSubstations();
        state.substations = mergeById(cachedSubstations, fresh, pendingIdsFor('substation'));
        // La liste globale n'inclut plus les photos ni les commentaires (voir
        // api/substations.js — chargés à la demande sur la fiche Site). Sans ça,
        // chaque rechargement de l'appli écraserait ce qui a déjà été récupéré
        // (ou ajouté localement hors-ligne, voir loadSiteDetailIfNeeded).
        const cachedById = new Map(cachedSubstations.map((s) => [s.id, s]));
        state.substations = state.substations.map((s) => {
          const cached = cachedById.get(s.id);
          return {
            ...s,
            photos: s.photos !== undefined ? s.photos : cached?.photos,
            comments: s.comments !== undefined ? s.comments : cached?.comments,
            detailLoaded: s.detailLoaded !== undefined ? s.detailLoaded : cached?.detailLoaded,
          };
        });
        await dbLayer.putAll('substations', state.substations);
      } catch {
        state.substations = cachedSubstations;
      }
    })(),
    (async () => {
      try {
        const fresh = await api.fetchFiches();
        state.fiches = mergeById(cachedFiches, fresh, pendingIdsFor('fiche'));
        await dbLayer.putAll('fiches', state.fiches);
      } catch {
        state.fiches = cachedFiches;
      }
    })(),
    (async () => {
      try {
        const fresh = await api.fetchRondes(cachedRondes.length > 0 ? sinceIso : undefined);
        state.rondes = mergeById(cachedRondes, fresh, pendingIdsFor('ronde'));
        await dbLayer.putAll('rondes', state.rondes);
      } catch {
        state.rondes = cachedRondes;
      }
    })(),
    (async () => {
      try {
        const fresh = await api.fetchActions(cachedActions.length > 0 ? sinceIso : undefined);
        state.actions = mergeById(cachedActions, fresh, pendingIdsFor('action'));
        await dbLayer.putAll('actions', state.actions);
      } catch {
        state.actions = cachedActions;
      }
    })(),
    (async () => {
      try {
        const fresh = await api.fetchNetworkPlan();
        // Un plan local pas encore synchronisé (dessiné hors-ligne) ne doit
        // jamais être écrasé par une version serveur plus ancienne — même
        // principe que les photos de site, adapté à un objet unique plutôt
        // qu'un tableau à fusionner.
        if (!pendingIdsFor('network_plan').has('global')) {
          state.networkPlan = fresh;
          await dbLayer.put('network_plan', { id: 'global', baseImage: fresh?.baseImage ?? null, strokes: fresh?.strokes ?? [] });
        }
      } catch {
        // garde la version en cache locale
      }
    })(),
  ]).then(() => {
    firstLoadInFlight = false;
    renderAllData();
    renderSiteMarkers();
  });
}

// ===== TABS =====
// Factorisé (au lieu d'être en ligne dans le seul gestionnaire de clic de la
// barre d'onglets) car il y a maintenant deux points d'entrée vers un onglet
// donné : un tap direct sur la barre du bas, ou un choix dans la feuille
// "Plus" (voir plus bas) pour les 4 onglets secondaires qui n'ont plus leur
// propre place dans la barre.
// Repliée par défaut (voir index.html) : Leaflet calcule sa taille au
// moment où son conteneur devient réellement visible, pas avant — tant que
// la carte reste repliée, invalidateMapSize() au changement d'onglet (plus
// bas) la trouve toujours cachée et ne peut rien faire. Ce listener prend
// le relais exactement au moment où elle se déplie pour de vrai.
document.getElementById('rondeLocalisationDetails').addEventListener('toggle', (e) => {
  if (e.target.open) invalidateMapSize();
});

function goToTab(tabName) {
  // Défensif : un onglet caché côté UI (voir applyTabVisibility()) ne
  // devrait jamais être atteignable, mais un lien/état resté en cache ne
  // doit pas pouvoir y naviguer quand même. "admin" suit sa propre règle
  // (isAxel(), jamais allowedTabs — voir RESTRICTABLE_TAB_DEFS dans ui.js).
  const allowed = tabName === 'admin' ? ui.isAxel() : ui.isTabAllowed(tabName);
  if (!allowed) tabName = 'aujourdhui';
  ui.switchTab(tabName);
  if (tabName === 'admin') loadAdminUsers();
  if (tabName === 'ronde') {
    invalidateMapSize();
    // Seulement si aucune ronde n'est en cours de saisie (sinon on écraserait
    // l'horodatage réel du début de l'intervention en cours). Le champ
    // sous-station n'est PAS un bon indicateur : il reste rempli après un
    // archivage (pour enchaîner plusieurs contrôles sur le même site sans
    // retaper son nom), donc c'est le brouillon réel qui fait foi.
    if (!localStorage.getItem(RONDE_DRAFT_KEY)) refreshRondeDateTime();
  }
  if (tabName === 'bilan') {
    ui.renderBilanStats();
    ui.renderBilanTrend();
    ui.renderBilanStatusChart();
    ui.renderSitesNonVisites(getSiteThreshold());
    ui.renderPointsRecurrents();
    ui.renderSitesASurveiller();
    ui.renderActionsRetardSite();
  }
  if (tabName === 'historique') ui.renderStorageUsage();
  if (tabName === 'sites') {
    if (firstLoadInFlight && state.substations.length === 0) ui.renderSiteListSkeleton();
    else refreshSiteList();
  }
  if (tabName === 'reseau') refreshReseauMap();
  if (tabName === 'aujourdhui') refreshTeamCalendar();
}

// ===== AGENDA D'ÉQUIPE (Google Calendar, page Actions) =====
// Pas de cache IndexedDB : c'est un enrichissement en lecture pure, inutile
// hors-ligne — on se contente de limiter les re-fetchs à chaque passage sur
// l'onglet (le planning d'équipe ne change pas d'une minute à l'autre).
let teamCalendarLastFetch = 0;
const TEAM_CALENDAR_REFRESH_MS = 5 * 60 * 1000;

async function refreshTeamCalendar() {
  if (state.teamCalendar && Date.now() - teamCalendarLastFetch < TEAM_CALENDAR_REFRESH_MS) {
    ui.renderTeamCalendar();
    return;
  }
  try {
    state.teamCalendar = await api.fetchTeamCalendar();
    teamCalendarLastFetch = Date.now();
  } catch {
    // Hors-ligne ou flux indisponible : on garde l'état précédent (y
    // compris null) plutôt que de faire planter la page Actions.
  }
  ui.renderTeamCalendar();
}

document.getElementById('tabs').addEventListener('click', (e) => {
  if (e.target.closest('#moreTabBtn')) {
    overlayTriggers.moreMenuOverlay = document.activeElement;
    document.getElementById('moreMenuOverlay').hidden = false;
    document.querySelector('#moreMenuList .more-menu-item').focus();
    return;
  }
  const tab = e.target.closest('.tab');
  if (!tab) return;
  goToTab(tab.dataset.tab);
});
// role="tab"/role="button" sur des <div> (voir index.html) ne réagit pas
// nativement à Entrée/Espace comme le ferait un vrai <button> — sans ça, la
// barre du bas et le menu "Plus" sont invisibles au clavier.
document.getElementById('tabs').addEventListener('keydown', (e) => {
  if (e.key !== 'Enter' && e.key !== ' ') return;
  const tab = e.target.closest('.tab');
  if (!tab) return;
  e.preventDefault();
  tab.click();
});

// ===== MENU "PLUS" (onglets secondaires : Fiches, Bilan, Diagnostic, MES) =====
// La barre du bas ne garde que 4 onglets + "Plus" plutôt que les 8 d'origine
// — au-delà de 5 entrées, une barre de navigation basse devient illisible
// (touch targets trop petits). Les 4 restants vivent dans cette feuille.
function closeMoreMenu() {
  document.getElementById('moreMenuOverlay').hidden = true;
  returnFocusAfterOverlay('moreMenuOverlay');
}
document.getElementById('closeMoreMenuBtn').addEventListener('click', closeMoreMenu);
document.getElementById('moreMenuOverlay').addEventListener('click', (e) => {
  if (e.target.id === 'moreMenuOverlay') closeMoreMenu();
});
document.getElementById('moreMenuList').addEventListener('click', (e) => {
  const item = e.target.closest('[data-tab]');
  if (!item) return;
  closeMoreMenu();
  goToTab(item.dataset.tab);
});
document.getElementById('moreMenuList').addEventListener('keydown', (e) => {
  if (e.key !== 'Enter' && e.key !== ' ') return;
  const item = e.target.closest('.more-menu-item');
  if (!item) return;
  e.preventDefault();
  item.click();
});

// ===== SITES (fiche technique) =====
document.getElementById('siteSearch').addEventListener('input', refreshSiteList);

document.getElementById('siteSectorChips').addEventListener('click', (e) => {
  const chip = e.target.closest('.chip');
  if (!chip) return;
  siteSectorFilter = chip.dataset.sector;
  document.querySelectorAll('#siteSectorChips .chip').forEach((c) => c.classList.toggle('active', c === chip));
  refreshSiteList();
});

document.getElementById('siteList').addEventListener('click', (e) => {
  const item = e.target.closest('[data-action="select-site"]');
  if (!item) return;
  ui.selectSite(item.dataset.id);
  loadSiteDetailIfNeeded(item.dataset.id);
});

document.getElementById('sitesASurveiller').addEventListener('click', (e) => {
  const item = e.target.closest('[data-action="goto-site-alert"]');
  if (!item) return;
  ui.switchTab('sites');
  refreshSiteList();
  ui.selectSite(item.dataset.id);
  loadSiteDetailIfNeeded(item.dataset.id);
});

// ===== AUJOURD'HUI (écran d'accueil) =====
document.getElementById('aujourdhuiTournee').addEventListener('click', (e) => {
  const item = e.target.closest('[data-action="select-site"]');
  if (!item) return;
  ui.switchTab('sites');
  refreshSiteList();
  ui.selectSite(item.dataset.id);
  loadSiteDetailIfNeeded(item.dataset.id);
});

document.getElementById('aujourdhuiActions').addEventListener('click', (e) => {
  const item = e.target.closest('[data-action="goto-aujourdhui-action"]');
  if (!item) return;
  ui.switchTab('actions');
  ui.expandAction(item.dataset.id);
});

// Les photos et commentaires ne sont pas inclus dans la liste globale des
// sous-stations (voir api/substations.js) : on les récupère au moment où le
// technicien ouvre réellement la fiche du site, pas à chaque chargement de
// l'appli.
//
// Le fait d'avoir déjà chargé le détail est suivi par site.detailLoaded
// (persisté), PAS par la simple présence de site.photos/comments : sur le
// terrain sans réseau, on ajoute quand même localement une photo ou un
// commentaire (voir plus bas) avant même d'avoir pu récupérer le détail
// serveur, donc photos/comments existent sans que detailLoaded soit vrai.
// Sans cette distinction, le premier ajout hors-ligne rendait "déjà chargé"
// pour de bon et l'appli n'essayait plus jamais de récupérer le vrai détail
// serveur une fois reconnectée (photos/commentaires des collègues jamais
// vus sur cet appareil).
function unionById(serverItems, localItems) {
  const map = new Map(serverItems.map((item) => [item.id, item]));
  (localItems || []).forEach((item) => {
    if (!map.has(item.id)) map.set(item.id, item);
  });
  return Array.from(map.values());
}

async function loadSiteDetailIfNeeded(id) {
  const site = state.substations.find((s) => s.id === id);
  if (!site || site.detailLoaded) return;
  try {
    const detail = await api.fetchSubstationDetail(id);
    site.photos = unionById(detail.photos || [], site.photos);
    site.comments = unionById(detail.comments || [], site.comments);
    site.detailLoaded = true;
    await dbLayer.put('substations', site);
    if (ui.getSelectedSite()?.id === id) ui.renderSiteDetail();
  } catch {
    // Hors-ligne : on garde ce qui est déjà en local (y compris les photos et
    // commentaires ajoutés hors-ligne) et on retentera le chargement complet
    // à la prochaine ouverture avec réseau.
  }
}

document.getElementById('siteDetail').addEventListener('click', async (e) => {
  const backBtn = e.target.closest('[data-action="back-to-sites"]');
  if (backBtn) {
    ui.backToSiteList();
    return;
  }
  const viewPhotoBtn = e.target.closest('[data-action="view-site-photo"]');
  if (viewPhotoBtn) {
    ui.openPhotoLightbox(viewPhotoBtn.dataset.url);
    return;
  }
  // Carte "Dernière configuration MES connue" (view-mes) et section
  // "Historique du site" en bas de page (réutilise renderHistoriqueItem(),
  // donc les mêmes data-action que l'onglet Historique) : même détail
  // accessible qu'ailleurs dans l'appli, demandé par Axel.
  const histItemBtn = e.target.closest(
    '[data-action="toggle-hist-detail"], [data-action="view-mes"], [data-action="view-ronde"], [data-action="delete-ronde"], [data-action="delete-fiche"], [data-action="delete-action"], [data-action="delete-mes"]'
  );
  if (histItemBtn) {
    handleHistoriqueItemAction(histItemBtn.dataset.action, histItemBtn.dataset.id, () => ui.renderSiteDetail());
    return;
  }
  const removeBtn = e.target.closest('[data-action="remove-site-photo"]');
  if (removeBtn) {
    const site = ui.getSelectedSite();
    if (!site || !site.photos) return;
    const photoId = removeBtn.dataset.photoId;
    site.photos = site.photos.filter((p) => p.id !== photoId);
    await dbLayer.put('substations', site);
    // Envoyée comme une opération ciblée (retirer CETTE photo), pas comme un
    // remplacement du tableau entier : si un collègue ajoute une photo sur ce
    // même site avant que ça ne synchronise, sa photo n'est pas perdue.
    await dbLayer.queueSync('substation_photo', 'remove', { substation_id: site.id, photo_id: photoId });
    ui.renderSiteDetail();
    return;
  }
  const removeCommentBtn = e.target.closest('[data-action="remove-site-comment"]');
  if (removeCommentBtn) {
    const site = ui.getSelectedSite();
    if (!site || !site.comments) return;
    const commentId = removeCommentBtn.dataset.commentId;
    site.comments = site.comments.filter((c) => c.id !== commentId);
    await dbLayer.put('substations', site);
    await dbLayer.queueSync('substation_comment', 'remove', { substation_id: site.id, comment_id: commentId });
    ui.renderSiteDetail();
    return;
  }
  const addCommentBtn = e.target.closest('[data-action="add-site-comment"]');
  if (addCommentBtn) {
    const site = ui.getSelectedSite();
    if (!site) return;
    const textarea = document.getElementById('siteCommentInput');
    const text = textarea.value.trim();
    if (!text) return;
    const comment = { id: `COMMENT_${Date.now()}`, text, user_id: state.user.id, tech: `${state.user.prenom} ${state.user.nom}`.trim(), date: new Date().toISOString() };
    site.comments = [...(site.comments || []), comment];
    await dbLayer.put('substations', site);
    // Même logique que les photos : opération d'ajout ciblée, pas un upsert
    // du site entier — deux techniciens qui commentent le même site hors
    // ligne se retrouvent bien tous les deux dans la liste.
    await dbLayer.queueSync('substation_comment', 'add', { substation_id: site.id, comment });
    textarea.value = '';
    ui.renderSiteDetail();
    return;
  }
  const editCommentBtn = e.target.closest('[data-action="edit-site-comment"]');
  if (editCommentBtn) {
    ui.setEditingComment(editCommentBtn.dataset.commentId);
    return;
  }
  const cancelCommentBtn = e.target.closest('[data-action="cancel-site-comment"]');
  if (cancelCommentBtn) {
    ui.setEditingComment(null);
    return;
  }
  const saveCommentBtn = e.target.closest('[data-action="save-site-comment"]');
  if (saveCommentBtn) {
    const site = ui.getSelectedSite();
    if (!site || !site.comments) return;
    const commentId = saveCommentBtn.dataset.commentId;
    const textarea = document.getElementById('editCommentInput');
    const text = textarea.value.trim();
    if (!text) {
      ui.showToast('Le commentaire ne peut pas être vide');
      return;
    }
    site.comments = site.comments.map((c) => (c.id === commentId ? { ...c, text, edited_at: new Date().toISOString() } : c));
    await dbLayer.put('substations', site);
    await dbLayer.queueSync('substation_comment', 'edit', { substation_id: site.id, comment_id: commentId, text });
    ui.setEditingComment(null);
    return;
  }
  const editInfoBtn = e.target.closest('[data-action="edit-site-info"]');
  if (editInfoBtn) {
    ui.toggleSiteInfoEdit(true);
    return;
  }
  const cancelInfoBtn = e.target.closest('[data-action="cancel-site-info"]');
  if (cancelInfoBtn) {
    ui.toggleSiteInfoEdit(false);
    return;
  }
  const editGeoBtn = e.target.closest('[data-action="edit-site-geo-btn"]');
  if (editGeoBtn) {
    if (!navigator.geolocation) {
      ui.showToast('Géolocalisation indisponible sur cet appareil');
      return;
    }
    navigator.geolocation.getCurrentPosition(
      (pos) => ui.setEditSiteGeoCoords(pos.coords.latitude, pos.coords.longitude),
      (err) => ui.showToast(`Position indisponible (${err.message})`),
      { enableHighAccuracy: true, timeout: 10000 }
    );
    return;
  }
  const saveInfoBtn = e.target.closest('[data-action="save-site-info"]');
  if (saveInfoBtn) {
    const site = ui.getSelectedSite();
    if (!site) return;
    const name = document.getElementById('editSiteName').value.trim();
    if (!name) {
      ui.showToast('Le nom du site ne peut pas être vide');
      return;
    }
    const existing = ui.findSubstationByName(name);
    if (existing && existing.id !== site.id) {
      ui.showToast('Un autre site porte déjà ce nom');
      return;
    }
    site.name = name;
    site.notes_acces = document.getElementById('editSiteNotes').value.trim();
    const newGeo = ui.getEditSiteGeoCoords();
    if (newGeo) {
      site.lat = newGeo.lat;
      site.lon = newGeo.lon;
      site.needs_review = false;
    }
    await dbLayer.put('substations', site);
    // Le nom et les notes d'accès sont des infos communes au site (pas
    // propres à un technicien), donc synchronisées comme le reste des
    // champs de base via l'upsert 'substation' habituel — jamais les
    // photos/commentaires, gérés à part (voir substation_photo/comment).
    await dbLayer.queueSync('substation', 'upsert', site);
    refreshSiteList();
    ui.toggleSiteInfoEdit(false);
    ui.showToast('Site mis à jour');
    if (newGeo) {
      prefetchTilesAround(newGeo.lat, newGeo.lon).catch(() => {});
      renderMarkers(state.substations, (id) => {
        const s = state.substations.find((x) => x.id === id);
        if (s) {
          document.getElementById('rondeSubstation').value = s.name;
          onSubstationInput();
        }
      });
    }
    return;
  }
  const deleteSiteBtn = e.target.closest('[data-action="delete-site"]');
  if (deleteSiteBtn) {
    // Bouton affiché uniquement pour Axel côté rendu (voir isAxel() dans
    // renderSiteDetail()), mais on revérifie ici : data-action="..." est un
    // attribut DOM, pas une barrière de sécurité. Le serveur revérifie aussi
    // (voir le cas 'substation' dans deleteItem(), api/sync.js) — c'est la
    // seule vérification qui compte vraiment.
    if (!ui.isAxel()) return;
    const site = ui.getSelectedSite();
    if (!site) return;
    const rondeCount = state.rondes.filter((r) => r.substation_id === site.id).length;
    const actionCount = state.actions.filter((a) => a.substation_id === site.id).length;
    const mesCount = state.mesSessions.filter((m) => m.substation_id === site.id).length;
    const ficheCount = state.fiches.filter((f) => f.substation_id === site.id).length;
    // Un site avec de l'historique n'est presque sûrement pas un doublon à
    // nettoyer mais le "vrai" site : on bloque plutôt que de tenter une
    // suppression qui échouerait de toute façon côté serveur (clé étrangère
    // NOT NULL sur rondes.substation_id) après avoir déjà retiré le site de
    // l'écran, ce qui aurait semblé marcher puis être revenu sans explication
    // au prochain rechargement.
    if (rondeCount || actionCount || mesCount || ficheCount) {
      const parts = [];
      if (rondeCount) parts.push(`${rondeCount} ronde${rondeCount > 1 ? 's' : ''}`);
      if (actionCount) parts.push(`${actionCount} action${actionCount > 1 ? 's' : ''}`);
      if (mesCount) parts.push(`${mesCount} session${mesCount > 1 ? 's' : ''} MES`);
      if (ficheCount) parts.push(`${ficheCount} fiche${ficheCount > 1 ? 's' : ''}`);
      ui.showToast(`Impossible : ${parts.join(', ')} encore rattachée(s) à ce site`);
      return;
    }
    if (!window.confirm(`Supprimer définitivement "${site.name}" ? Cette action est irréversible.`)) return;
    state.substations = state.substations.filter((s) => s.id !== site.id);
    await dbLayer.remove('substations', site.id);
    await dbLayer.queueSync('substation', 'delete', { id: site.id });
    ui.backToSiteList();
    refreshSiteList();
    ui.showToast('Site supprimé');
    syncNow().catch(() => {});
    return;
  }
});

// ===== RÉSEAU (carte réelle, dessin réservé à Axel — voir aussi la même
// vérification côté serveur dans api/sync.js, seule qui compte vraiment) =====
// Plan global (pas un par site) : des traits vectoriels en coordonnées GPS
// réelles [lat, lon] — tracés directement sur la vraie carte (plus de photo
// de fond à importer), affichés comme des L.polyline par-dessus les
// marqueurs des 140 sous-stations. Chaque trait garde sa catégorie
// (chaude/froide) ; ceux enregistrés avant son ajout retombent sur froide.
let networkDrawActive = false;
let networkPlanStrokes = [];
let networkPlanCurrentStroke = null;
let networkPlanCategory = 'chaude';
let networkStrokeLayers = [];
let networkCurrentLayer = null;

function networkPlanColor(category) {
  return category === 'chaude' ? '#DC2626' : '#2563EB';
}

function networkPlanSetCategory(category) {
  networkPlanCategory = category;
  document.querySelectorAll('.np-cat-btn').forEach((btn) => btn.classList.toggle('active', btn.dataset.category === category));
}
document.getElementById('networkPlanCatChaude').addEventListener('click', () => networkPlanSetCategory('chaude'));
document.getElementById('networkPlanCatFroide').addEventListener('click', () => networkPlanSetCategory('froide'));

function renderNetworkStrokeLayers() {
  const reseauMap = getReseauMap();
  if (!reseauMap) return;
  networkStrokeLayers.forEach((l) => reseauMap.removeLayer(l));
  networkStrokeLayers = networkPlanStrokes
    .filter((s) => s.points.length > 1)
    .map((s) => L.polyline(s.points, { color: networkPlanColor(s.category), weight: 4 }).addTo(reseauMap));
}

// Rappelée après chaque (re)chargement des sous-stations/du plan (cache
// local, puis rafraîchissement serveur) : la carte elle-même n'est créée
// qu'une fois (voir enterApp()), mais marqueurs et traits doivent suivre
// les données à chaque fois qu'elles changent.
function refreshReseauMap() {
  const reseauMap = getReseauMap();
  if (!reseauMap) return;
  renderReseauMarkers(state.substations, (id) => {
    ui.switchTab('sites');
    ui.selectSite(id);
    loadSiteDetailIfNeeded(id);
  });
  invalidateReseauMapSize();
  if (!networkDrawActive) {
    networkPlanStrokes = (state.networkPlan?.strokes || []).map((s) => ({ points: s.points.map((p) => [...p]), category: s.category || 'froide' }));
  }
  renderNetworkStrokeLayers();
}

// Écoute les événements de pointeur sur le CONTENEUR DOM de la carte (pas
// map.on('mousedown'/...)) et reprojette nous-mêmes chaque point en lat/lon
// via containerPointToLatLng() — plus fiable que de compter sur Leaflet
// pour abstraire souris/tactile en continu pendant un glissé (déjà le choix
// fait pour l'éditeur par-dessus une photo, avant que le plan ne devienne
// une vraie carte). Leaflet met déjà touch-action:none sur ce conteneur
// pour ses propres gestes : le navigateur ne nous vole donc pas le geste
// en scrollant la page à la place, qu'on désactive .dragging ou pas.
// Actifs en continu, mais ne font quoi que ce soit que si networkDrawActive
// est vrai (mode dessin armé par le bouton).
function initNetworkDrawHandlers(reseauMap) {
  const container = reseauMap.getContainer();

  function latLngFromEvent(e) {
    const rect = container.getBoundingClientRect();
    return reseauMap.containerPointToLatLng(L.point(e.clientX - rect.left, e.clientY - rect.top));
  }

  container.addEventListener('pointerdown', (e) => {
    if (!networkDrawActive) return;
    container.setPointerCapture(e.pointerId);
    const latlng = latLngFromEvent(e);
    networkPlanCurrentStroke = { points: [[latlng.lat, latlng.lng]], category: networkPlanCategory };
    networkCurrentLayer = L.polyline(networkPlanCurrentStroke.points, { color: networkPlanColor(networkPlanCategory), weight: 4, dashArray: '4,6' }).addTo(reseauMap);
  });
  container.addEventListener('pointermove', (e) => {
    if (!networkDrawActive || !networkPlanCurrentStroke) return;
    const latlng = latLngFromEvent(e);
    networkPlanCurrentStroke.points.push([latlng.lat, latlng.lng]);
    networkCurrentLayer.setLatLngs(networkPlanCurrentStroke.points);
  });
  function endStroke() {
    if (!networkDrawActive || !networkPlanCurrentStroke) return;
    if (networkPlanCurrentStroke.points.length > 1) networkPlanStrokes.push(networkPlanCurrentStroke);
    networkPlanCurrentStroke = null;
    if (networkCurrentLayer) {
      reseauMap.removeLayer(networkCurrentLayer);
      networkCurrentLayer = null;
    }
    renderNetworkStrokeLayers();
  }
  container.addEventListener('pointerup', endStroke);
  container.addEventListener('pointercancel', endStroke);
}

function startNetworkDraw() {
  const reseauMap = getReseauMap();
  if (!reseauMap) return;
  networkDrawActive = true;
  reseauMap.dragging.disable();
  if (reseauMap.tap) reseauMap.tap.disable();
  document.getElementById('startNetworkDrawBtn').hidden = true;
  document.getElementById('networkDrawControls').hidden = false;
  networkPlanSetCategory('chaude');
}

function stopNetworkDraw() {
  const reseauMap = getReseauMap();
  if (reseauMap) {
    reseauMap.dragging.enable();
    if (reseauMap.tap) reseauMap.tap.enable();
    if (networkCurrentLayer) {
      reseauMap.removeLayer(networkCurrentLayer);
      networkCurrentLayer = null;
    }
  }
  networkDrawActive = false;
  networkPlanCurrentStroke = null;
  document.getElementById('startNetworkDrawBtn').hidden = !ui.isAxel();
  document.getElementById('networkDrawControls').hidden = true;
}

document.getElementById('startNetworkDrawBtn').addEventListener('click', startNetworkDraw);

document.getElementById('cancelNetworkDrawBtn').addEventListener('click', () => {
  networkPlanStrokes = (state.networkPlan?.strokes || []).map((s) => ({ points: s.points.map((p) => [...p]), category: s.category || 'froide' }));
  renderNetworkStrokeLayers();
  stopNetworkDraw();
});

document.getElementById('networkPlanUndoBtn').addEventListener('click', () => {
  networkPlanStrokes.pop();
  renderNetworkStrokeLayers();
});

document.getElementById('networkPlanClearBtn').addEventListener('click', () => {
  networkPlanStrokes = [];
  renderNetworkStrokeLayers();
});

document.getElementById('saveNetworkPlanBtn').addEventListener('click', async () => {
  const networkPlan = { baseImage: null, strokes: networkPlanStrokes };
  state.networkPlan = networkPlan;
  await dbLayer.put('network_plan', { id: 'global', ...networkPlan });
  await dbLayer.queueSync('network_plan', 'upsert', { id: 'global', networkPlan });
  stopNetworkDraw();
  ui.showToast('Plan enregistré');
});

document.getElementById('siteDetail').addEventListener('change', async (e) => {
  const fileInput = e.target.closest('[data-action="add-site-photo"]');
  if (!fileInput || !fileInput.files[0]) return;
  const site = ui.getSelectedSite();
  if (!site) return;
  const dataUrl = await fileToDataUrl(fileInput.files[0]);
  const photo = { id: `PHOTO_${Date.now()}`, url: dataUrl };
  site.photos = [...(site.photos || []), photo];
  await dbLayer.put('substations', site);
  // Même logique : opération d'ajout ciblée plutôt qu'un upsert du site
  // entier, pour que deux techniciens puissent ajouter des photos au même
  // site hors ligne sans que l'un écrase l'ajout de l'autre à la synchro.
  await dbLayer.queueSync('substation_photo', 'add', { substation_id: site.id, photo });
  ui.renderSiteDetail();
});

// ===== SOUS-STATIONS =====
function onSubstationInput() {
  const name = document.getElementById('rondeSubstation').value;
  const substation = ui.findSubstationByName(name);
  ui.renderAccessNotes(substation);
  ui.renderRondeSiteAlert(substation);
  if (substation) {
    focusSubstation(substation);
    prefetchTilesAround(substation.lat, substation.lon).catch(() => {});
  }
}
function pickRondeSubstation(s) {
  document.getElementById('rondeSubstation').value = s.name;
  onSubstationInput();
  saveRondeDraft();
}
const rondeSubstationSuggest = document.getElementById('rondeSubstationSuggest');
document.getElementById('rondeSubstation').addEventListener('input', (e) => {
  onSubstationInput();
  saveRondeDraft();
  ui.renderSubstationSuggestions(rondeSubstationSuggest, e.target.value, pickRondeSubstation);
});
document.getElementById('rondeSubstation').addEventListener('focus', (e) => {
  if (e.target.value.trim()) ui.renderSubstationSuggestions(rondeSubstationSuggest, e.target.value, pickRondeSubstation);
});
document.getElementById('rondeSubstation').addEventListener('blur', () => {
  rondeSubstationSuggest.hidden = true;
});

// Le libellé d'un contrôle ("Absence de fuite", "Propreté du local"...) nomme
// ce qui est vérifié, pas ce qui a été constaté : repris tel quel comme titre
// d'action, "CB5 — Absence de fuite" se lit comme un état ("pas de fuite")
// alors que l'action existe justement PARCE QUE ce contrôle est en anomalie
// (donc, ici, qu'il y a bien une fuite) — même précédé d'"Anomalie :", la
// phrase reste équivoque. CONTROL_PROBLEM_LABEL donne le libellé du PROBLÈME
// réel ("Fuite", pas "Absence de fuite"), sans ambiguïté possible.
function buildAnomalyActionText(substationName, control) {
  const problem = CONTROL_PROBLEM_LABEL[control.id] || control.label;
  return `${substationName} — ${problem}${control.comment ? ' — ' + control.comment : ''}`;
}

// Best-effort, jamais bloquant au-delà de quelques secondes : si la
// position échoue ou n'arrive pas à temps (zone sans réception, GPS
// refusé...), on continue sans plutôt que de retarder l'enregistrement.
function tryGetCurrentPosition(timeoutMs = 5000) {
  return new Promise((resolve) => {
    if (!navigator.geolocation) {
      resolve(null);
      return;
    }
    navigator.geolocation.getCurrentPosition(
      (pos) => resolve({ lat: pos.coords.latitude, lon: pos.coords.longitude }),
      () => resolve(null),
      { enableHighAccuracy: false, timeout: timeoutMs }
    );
  });
}

// Un site créé juste en tapant son nom (sans passer par le bouton GPS dédié
// de la carte) finissait toujours sans position — et avec le temps, ça
// grossissait le groupe "Sans position GPS" de la liste des sites au point
// de la rendre illisible. Le technicien est généralement encore sur place
// au moment d'archiver la ronde/la session MES : on capture la position ici
// en best-effort plutôt que de compter sur le bouton dédié à chaque fois.
async function resolveOrCreateSubstation(name) {
  const trimmed = (name || '').trim();
  if (!trimmed) return null;
  let substation = ui.findSubstationByName(trimmed);
  if (substation) return substation;
  const pos = await tryGetCurrentPosition();
  substation = {
    id: `SUB_${Date.now()}`,
    name: trimmed,
    lat: pos?.lat ?? null,
    lon: pos?.lon ?? null,
    notes_acces: '',
    needs_review: false,
    photos: [],
    comments: [],
    detailLoaded: true,
  };
  state.substations.push(substation);
  await dbLayer.put('substations', substation);
  await dbLayer.queueSync('substation', 'upsert', substation);
  return substation;
}

async function upsertSubstationWithCoords(name, lat, lon) {
  let substation = ui.findSubstationByName(name);
  if (substation) {
    substation.lat = lat;
    substation.lon = lon;
  } else {
    substation = { id: `SUB_${Date.now()}`, name, lat, lon, notes_acces: '', needs_review: false, photos: [], comments: [], detailLoaded: true };
    state.substations.push(substation);
  }
  await dbLayer.put('substations', substation);
  await dbLayer.queueSync('substation', 'upsert', substation);
  prefetchTilesAround(lat, lon).catch(() => {});
  renderMarkers(state.substations, (id) => {
    const s = state.substations.find((x) => x.id === id);
    if (s) {
      document.getElementById('rondeSubstation').value = s.name;
      onSubstationInput();
    }
  });
  return substation;
}

document.getElementById('registerGeoBtn').addEventListener('click', () => {
  if (!navigator.geolocation) {
    ui.showToast('Géolocalisation indisponible sur cet appareil');
    return;
  }
  navigator.geolocation.getCurrentPosition(
    async (pos) => {
      const current = document.getElementById('rondeSubstation').value.trim();
      const name = window.prompt('Nom du site à enregistrer à cette position :', current);
      if (!name || !name.trim()) return;
      const substation = await upsertSubstationWithCoords(name.trim(), pos.coords.latitude, pos.coords.longitude);
      document.getElementById('rondeSubstation').value = substation.name;
      onSubstationInput();
      ui.showToast('Site enregistré avec sa position');
    },
    (err) => ui.showToast(`Position indisponible (${err.message})`),
    { enableHighAccuracy: true, timeout: 10000 }
  );
});

// ===== AJOUT MANUEL D'UNE SOUS-STATION (onglet Sites) =====
// Pour enregistrer un site sans avoir à démarrer une ronde ni attendre un
// signal GPS (armoire en sous-sol, technicien qui veut juste préparer la
// liste avant de partir sur site...). La position reste optionnelle : sans
// elle, le site est marqué "à vérifier" pour rappeler qu'il faudra la
// compléter plus tard (bouton GPS déjà utilisé côté Localisation).
let newSiteCoords = null;

document.getElementById('addSiteBtn').addEventListener('click', () => {
  document.getElementById('newSiteName').value = '';
  document.getElementById('newSiteNotes').value = '';
  newSiteCoords = null;
  document.getElementById('newSiteGeoStatus').textContent = 'Position GPS non renseignée — tu pourras la préciser plus tard.';
  document.getElementById('siteListCard').style.display = 'none';
  document.getElementById('addSiteForm').hidden = false;
});

// Téléchargement groupé des tuiles de carte sur toute la zone d'intervention
// (voir downloadOfflineMap() dans tiles.js) — pour que la carte (Ronde,
// Sites, trajet) reste utilisable même entre deux sites dans un secteur à
// mauvaise réception, pas seulement pile sur un pin déjà consulté.
const OFFLINE_MAP_STATUS_KEY = 'offline_map_downloaded_at_v1';

function renderOfflineMapStatus() {
  const el = document.getElementById('offlineMapStatus');
  const at = localStorage.getItem(OFFLINE_MAP_STATUS_KEY);
  el.textContent = at ? `Dernier téléchargement : ${new Date(Number(at)).toLocaleString('fr-FR')}` : 'Jamais téléchargée — utile avant d\'aller dans un secteur à mauvaise réception.';
}
renderOfflineMapStatus();

document.getElementById('downloadOfflineMapBtn').addEventListener('click', async () => {
  if (!navigator.onLine) {
    ui.showToast('Besoin de réseau pour télécharger la carte');
    return;
  }
  const btn = document.getElementById('downloadOfflineMapBtn');
  btn.disabled = true;
  const originalLabel = btn.textContent;
  try {
    const result = await downloadOfflineMap(state.substations, (done, total) => {
      btn.textContent = `Téléchargement... ${done}/${total}`;
    });
    if (result.total === 0) {
      ui.showToast('Aucun site positionné à couvrir');
    } else {
      localStorage.setItem(OFFLINE_MAP_STATUS_KEY, String(Date.now()));
      renderOfflineMapStatus();
      ui.showToast(
        result.failed > 0
          ? `Carte téléchargée (${result.downloaded}/${result.total}, ${result.failed} indisponible${result.failed > 1 ? 's' : ''})`
          : 'Carte hors-ligne téléchargée'
      );
    }
  } catch {
    ui.showToast('Échec du téléchargement de la carte');
  } finally {
    btn.disabled = false;
    btn.textContent = originalLabel;
  }
});

// Correction ponctuelle des sites "sans position GPS" créés avant le
// correctif de capture automatique — bouton réservé à Axel, masqué une
// fois appliqué (voir runGpsBackfill() côté serveur pour la logique).
document.getElementById('gpsBackfillBtn').addEventListener('click', async (e) => {
  const btn = e.currentTarget;
  btn.disabled = true;
  btn.textContent = 'Correction en cours...';
  try {
    const result = await api.requestGpsBackfill();
    localStorage.setItem('gps_backfill_done_v1', '1');
    btn.hidden = true;
    ui.showToast(
      `${result.backfilled} site${result.backfilled > 1 ? 's' : ''} repositionné${result.backfilled > 1 ? 's' : ''}, ${result.flaggedTargets + result.flaggedUnmatched} marqué${result.flaggedTargets + result.flaggedUnmatched > 1 ? 's' : ''} à vérifier.`
    );
    await loadAppData();
    ui.renderSiteList(document.getElementById('siteSearch').value);
  } catch (err) {
    btn.disabled = false;
    btn.textContent = 'Corriger les positions GPS (une fois)';
    ui.showToast(err.message || 'Correction impossible');
  }
});

document.getElementById('cancelNewSiteBtn').addEventListener('click', () => {
  document.getElementById('addSiteForm').hidden = true;
  document.getElementById('siteListCard').style.display = '';
});

document.getElementById('newSiteGeoBtn').addEventListener('click', () => {
  if (!navigator.geolocation) {
    ui.showToast('Géolocalisation indisponible sur cet appareil');
    return;
  }
  navigator.geolocation.getCurrentPosition(
    (pos) => {
      newSiteCoords = { lat: pos.coords.latitude, lon: pos.coords.longitude };
      document.getElementById('newSiteGeoStatus').textContent = 'Position GPS enregistrée.';
    },
    (err) => ui.showToast(`Position indisponible (${err.message})`),
    { enableHighAccuracy: true, timeout: 10000 }
  );
});

document.getElementById('saveNewSiteBtn').addEventListener('click', async () => {
  const name = document.getElementById('newSiteName').value.trim();
  if (!name) {
    ui.showToast('Indique un nom de site');
    return;
  }
  if (ui.findSubstationByName(name)) {
    ui.showToast('Un site porte déjà ce nom');
    return;
  }
  const substation = {
    id: `SUB_${Date.now()}`,
    name,
    lat: newSiteCoords?.lat ?? null,
    lon: newSiteCoords?.lon ?? null,
    notes_acces: document.getElementById('newSiteNotes').value.trim(),
    needs_review: !newSiteCoords,
    photos: [],
    comments: [],
    detailLoaded: true,
  };
  state.substations.push(substation);
  await dbLayer.put('substations', substation);
  await dbLayer.queueSync('substation', 'upsert', substation);
  refreshSiteList();
  document.getElementById('addSiteForm').hidden = true;
  renderMarkers(state.substations, (id) => {
    const s = state.substations.find((x) => x.id === id);
    if (s) {
      document.getElementById('rondeSubstation').value = s.name;
      onSubstationInput();
    }
  });
  ui.showToast('Site créé');
  ui.selectSite(substation.id);
});

// ===== CONTRÔLES =====
// Une photo prise directement avec l'appareil (pas depuis la galerie) pèse
// souvent plusieurs Mo en taille native. Stockée telle quelle (en base64,
// donc encore +33%) dans IndexedDB puis renvoyée telle quelle au serveur à
// chaque synchro, ça ralentit tout à la fois : le démarrage de l'appli (des
// Mo à recharger depuis IndexedDB), l'affichage des galeries (des <img>
// énormes à décoder), et la synchro elle-même sur un réseau de sous-sol déjà
// faible. Redimensionner et recompresser avant stockage règle les trois
// d'un coup, avec une perte de qualité invisible pour de la documentation
// d'intervention. Utilisé pour tous les points d'entrée photo (contrôles,
// avant/après, fiches, sites) puisqu'ils passent tous par cette fonction.
const MAX_PHOTO_DIMENSION = 1600;
const PHOTO_JPEG_QUALITY = 0.75;

function fileToDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const img = new Image();
      img.onload = () => {
        let { width, height } = img;
        if (width <= MAX_PHOTO_DIMENSION && height <= MAX_PHOTO_DIMENSION) {
          // Déjà assez petite (déjà compressée, capture d'écran...) : inutile
          // de repasser par un canvas, on garde l'original tel quel.
          resolve(reader.result);
          return;
        }
        const scale = MAX_PHOTO_DIMENSION / Math.max(width, height);
        width = Math.round(width * scale);
        height = Math.round(height * scale);
        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext('2d');
        ctx.fillStyle = '#fff'; // évite un fond noir si l'original a une transparence (PNG)
        ctx.fillRect(0, 0, width, height);
        ctx.drawImage(img, 0, 0, width, height);
        resolve(canvas.toDataURL('image/jpeg', PHOTO_JPEG_QUALITY));
      };
      img.onerror = () => resolve(reader.result); // image illisible par le canvas : on garde l'original plutôt que de bloquer
      img.src = reader.result;
    };
    reader.onerror = reject;
    reader.readAsDataURL(file);
  });
}

// ===== BROUILLON DE RONDE (anti-perte) =====
// state.controls/rondeStatut/observations ne sont écrits en base qu'au clic
// sur "Archiver la ronde" — un rechargement de page avant ça (mise à jour de
// l'appli, appli tuée en arrière-plan par l'OS, coupure réseau pendant une
// saisie...) perdait tout le travail en cours, sans aucun moyen de le
// récupérer : rien n'existait encore nulle part, ni en local ni sur le
// serveur. Un brouillon est maintenant sauvegardé en continu dans
// localStorage (synchrone, survit à un rechargement immédiatement) et
// restauré au prochain chargement tant que la ronde n'a pas été réellement
// archivée.
const RONDE_DRAFT_KEY = 'ronde_draft_v6';

function writeRondeDraftNow() {
  try {
    localStorage.setItem(
      RONDE_DRAFT_KEY,
      JSON.stringify({
        substation: document.getElementById('rondeSubstation').value,
        tech: document.getElementById('rondeTech').value,
        observations: document.getElementById('rondeObservations').value,
        controls: state.controls,
        rondeStatut: state.rondeStatut,
        rondeType: state.rondeType,
        rondeMeterPuissance: state.rondeMeterPuissance,
        rondeMeterEnergie: state.rondeMeterEnergie,
        rondeMeterVolumeValue: state.rondeMeterVolumeValue,
        rondeMeterEnergieValue: state.rondeMeterEnergieValue,
      })
    );
  } catch {
    // Quota localStorage dépassé (beaucoup de photos non compressées en
    // cours) : tant pis pour le brouillon, pas pire qu'avant ce correctif.
  }
}

// La sauvegarde sérialise aussi les photos déjà attachées aux AUTRES points
// (base64, potentiellement plusieurs centaines de Ko chacune) — appelée en
// écriture synchrone sur CHAQUE tap/frappe, ça bloquait perceptiblement le
// fil principal, de pire en pire au fil d'une ronde à mesure que des photos
// s'accumulent. Au point qu'un appui sur "OK" semblait ne pas réagir et
// donnait l'impression qu'il fallait appuyer deux fois (remonté par Axel).
// Un court délai avant d'écrire pour de vrai regroupe les appels rapprochés
// (plusieurs taps, ou chaque caractère tapé dans un commentaire) en une
// seule écriture au lieu d'une par appel — le rendu visuel, lui, reste
// immédiat (ui.renderControls() tourne toujours en synchrone avant).
let rondeDraftSaveTimer = null;
function saveRondeDraft() {
  clearTimeout(rondeDraftSaveTimer);
  rondeDraftSaveTimer = setTimeout(writeRondeDraftNow, 400);
}

function clearRondeDraft() {
  clearTimeout(rondeDraftSaveTimer);
  localStorage.removeItem(RONDE_DRAFT_KEY);
}

// Le délai ci-dessus ne doit jamais affaiblir la garantie "anti-perte" du
// brouillon : si l'appli passe en arrière-plan (changement d'app, verrouillage
// de l'écran, OS qui la tue) pendant qu'une écriture est encore en attente,
// on l'écrit tout de suite au lieu d'attendre les 400ms qui n'arriveront
// peut-être jamais.
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden' && rondeDraftSaveTimer) {
    clearTimeout(rondeDraftSaveTimer);
    writeRondeDraftNow();
  }
});

function restoreRondeDraft() {
  let draft;
  try {
    draft = JSON.parse(localStorage.getItem(RONDE_DRAFT_KEY) || 'null');
  } catch {
    draft = null;
  }
  if (!draft) return;
  document.getElementById('rondeSubstation').value = draft.substation || '';
  if (draft.tech) document.getElementById('rondeTech').value = draft.tech;
  document.getElementById('rondeObservations').value = draft.observations || '';
  // Comparer les ids plutôt que la seule longueur : chaque type d'intervention
  // a maintenant sa propre fiche (10 points pour une ronde classique, 3 pour
  // une coupure, aucun pour un relevé de compteur) — un brouillon enregistré
  // sur une fiche "coupure" (3 éléments) ne doit pas être rejeté juste parce
  // que la fiche par défaut en a 10.
  if (Array.isArray(draft.controls)) {
    const expectedIds = controlsDefForType(draft.rondeType || 'ronde').map((c) => c.id).join(',');
    const draftIds = draft.controls.map((c) => c.id).join(',');
    if (draftIds === expectedIds) state.controls = draft.controls;
  }
  if (draft.rondeStatut) state.rondeStatut = draft.rondeStatut;
  if (draft.rondeType) state.rondeType = draft.rondeType;
  state.rondeMeterPuissance = draft.rondeMeterPuissance || null;
  state.rondeMeterEnergie = draft.rondeMeterEnergie || null;
  state.rondeMeterVolumeValue = draft.rondeMeterVolumeValue || '';
  state.rondeMeterEnergieValue = draft.rondeMeterEnergieValue || '';
  onSubstationInput();
  ui.renderControls();
  ui.renderRondeStatut();
  ui.renderRondeType();
  ui.showToast('Ronde en cours restaurée (travail non archivé récupéré)');
}

document.getElementById('rondeObservations').addEventListener('input', saveRondeDraft);
document.getElementById('rondeTech').addEventListener('input', saveRondeDraft);

// "Tout OK" : ne touche jamais un point déjà renseigné (OK, dégradé,
// défaillant ou N/A), donc jamais destructeur — qu'on l'utilise en premier
// (avant même d'avoir touché quoi que ce soit, tout passe OK d'un coup) ou
// en dernier, une fois les 1-2 vraies anomalies déjà pointées à la main (le
// reste se remplit d'un coup au lieu d'être tapé un par un).
document.getElementById('markAllOkBtn').addEventListener('click', () => {
  let filled = 0;
  state.controls.forEach((c) => {
    if (c.status) return;
    c.status = 'ok';
    filled++;
  });
  if (filled === 0) return;
  ui.renderControls();
  ui.renderBilan();
  saveRondeDraft();
});

document.getElementById('controlsList').addEventListener('click', async (e) => {
  const statusBtn = e.target.closest('[data-action="set-status"]');
  if (statusBtn) {
    const index = Number(statusBtn.dataset.index);
    const status = statusBtn.dataset.status;
    state.controls[index].status = status;
    if (status === 'ok' || status === 'na') {
      state.controls[index].comment = '';
      state.controls[index].photo = null;
      state.controls[index].photoApres = null;
      state.controls[index].actionCreated = false;
    }
    ui.renderControlItem(index);
    ui.renderBilan();
    saveRondeDraft();
    return;
  }
  const removePhotoBtn = e.target.closest('[data-action="remove-photo"]');
  if (removePhotoBtn) {
    const index = Number(removePhotoBtn.dataset.index);
    state.controls[index].photo = null;
    ui.renderControlItem(index);
    saveRondeDraft();
    return;
  }
  const removePhotoApresBtn = e.target.closest('[data-action="remove-photo-apres"]');
  if (removePhotoApresBtn) {
    const index = Number(removePhotoApresBtn.dataset.index);
    state.controls[index].photoApres = null;
    ui.renderControlItem(index);
    saveRondeDraft();
    return;
  }
  const createActionBtn = e.target.closest('[data-action="create-action-inline"]');
  if (createActionBtn) {
    const index = Number(createActionBtn.dataset.index);
    const c = state.controls[index];
    if (c.actionCreated) return;
    const substation = await resolveOrCreateSubstation(document.getElementById('rondeSubstation').value);
    if (!substation) {
      ui.showToast('Indique un site avant de créer une action');
      return;
    }
    const action = {
      id: `ACTION_${Date.now()}_${c.id}`,
      substation_id: substation.id,
      text: buildAnomalyActionText(substation.name, c),
      severity: c.status === 'danger' ? 'danger' : 'warning',
      source: 'ronde',
      photo: c.photo || null,
      done: false,
      tech: `${state.user.prenom} ${state.user.nom}`.trim(),
      date: nowDateFr(),
      ts: Date.now(),
    };
    await dbLayer.put('actions', action);
    await queueSyncTracked('action', 'upsert', action);
    state.actions.push(action);
    c.actionCreated = true;
    ui.renderControlItem(index);
    ui.renderActions();
    ui.renderHistorique(histFilter, document.getElementById('histSearch').value);
    ui.showToast('Action corrective créée');
  }
});

document.getElementById('controlsList').addEventListener('input', (e) => {
  const field = e.target.closest('[data-action="set-comment"]');
  if (!field) return;
  const index = Number(field.dataset.index);
  state.controls[index].comment = field.value;
  ui.updateFicheSuggestions(index);
  saveRondeDraft();
});

document.getElementById('controlsList').addEventListener('change', async (e) => {
  const fileInput = e.target.closest('[data-action="set-photo"]');
  if (fileInput && fileInput.files[0]) {
    const index = Number(fileInput.dataset.index);
    const dataUrl = await fileToDataUrl(fileInput.files[0]);
    state.controls[index].photo = dataUrl;
    ui.renderControlItem(index);
    saveRondeDraft();
    return;
  }
  const fileInputApres = e.target.closest('[data-action="set-photo-apres"]');
  if (fileInputApres && fileInputApres.files[0]) {
    const index = Number(fileInputApres.dataset.index);
    const dataUrl = await fileToDataUrl(fileInputApres.files[0]);
    state.controls[index].photoApres = dataUrl;
    ui.renderControlItem(index);
    saveRondeDraft();
  }
});

// ===== STATUT À L'ISSUE =====
document.getElementById('rondeStatutChoices').addEventListener('click', (e) => {
  const btn = e.target.closest('[data-action="set-statut"]');
  if (!btn) return;
  state.rondeStatut = btn.dataset.statut;
  ui.renderRondeStatut();
  saveRondeDraft();
});

document.getElementById('rondeTypeChoices').addEventListener('click', (e) => {
  const btn = e.target.closest('[data-action="set-ronde-type"]');
  if (!btn) return;
  state.rondeType = btn.dataset.type;
  clearControlsForType(state.rondeType);
  ui.renderControls();
  ui.renderRondeType();
  saveRondeDraft();
});

// ===== PHOTOS COMPTEUR (puissance / énergie) =====
document.getElementById('rondeMeterPhotosGroup').addEventListener('change', async (e) => {
  const puissanceInput = e.target.closest('[data-action="set-meter-photo-puissance"]');
  if (puissanceInput && puissanceInput.files[0]) {
    state.rondeMeterPuissance = await fileToDataUrl(puissanceInput.files[0]);
    ui.renderRondeMeterPhotos();
    saveRondeDraft();
    return;
  }
  const energieInput = e.target.closest('[data-action="set-meter-photo-energie"]');
  if (energieInput && energieInput.files[0]) {
    state.rondeMeterEnergie = await fileToDataUrl(energieInput.files[0]);
    ui.renderRondeMeterPhotos();
    saveRondeDraft();
  }
});

document.getElementById('rondeMeterPhotosGroup').addEventListener('click', (e) => {
  if (e.target.closest('[data-action="remove-meter-photo-puissance"]')) {
    state.rondeMeterPuissance = null;
    ui.renderRondeMeterPhotos();
    saveRondeDraft();
    return;
  }
  if (e.target.closest('[data-action="remove-meter-photo-energie"]')) {
    state.rondeMeterEnergie = null;
    ui.renderRondeMeterPhotos();
    saveRondeDraft();
  }
});

// Pas de ré-affichage sur chaque frappe (contrairement aux photos ci-dessus) :
// ça couperait le curseur en plein milieu de la saisie. L'état sert juste à
// pré-remplir la valeur si le groupe est ré-affiché pour une autre raison
// (changement de type de ronde, restauration d'un brouillon...).
document.getElementById('rondeMeterPhotosGroup').addEventListener('input', (e) => {
  const volumeInput = e.target.closest('[data-action="set-meter-volume-valeur"]');
  if (volumeInput) {
    state.rondeMeterVolumeValue = volumeInput.value;
    saveRondeDraft();
    return;
  }
  const energieInput = e.target.closest('[data-action="set-meter-energie-valeur"]');
  if (energieInput) {
    state.rondeMeterEnergieValue = energieInput.value;
    saveRondeDraft();
  }
});

// ===== ENREGISTRER LA RONDE =====
document.getElementById('saveRondeBtn').addEventListener('click', async () => {
  const substation = await resolveOrCreateSubstation(document.getElementById('rondeSubstation').value);
  if (!substation) {
    ui.showToast('Indique un site');
    return;
  }

  const ronde = {
    id: `RONDE_${Date.now()}`,
    substation_id: substation.id,
    date: document.getElementById('rondeDate').value,
    heure: document.getElementById('rondeHeure').value,
    tech: document.getElementById('rondeTech').value,
    controls: JSON.parse(JSON.stringify(state.controls)),
    observations: document.getElementById('rondeObservations').value,
    statut: state.rondeStatut,
    type: state.rondeType,
    compteurPuissancePhoto: state.rondeMeterPuissance || null,
    compteurEnergiePhoto: state.rondeMeterEnergie || null,
    compteurVolume: state.rondeMeterVolumeValue !== '' ? Number(state.rondeMeterVolumeValue) : null,
    compteurEnergie: state.rondeMeterEnergieValue !== '' ? Number(state.rondeMeterEnergieValue) : null,
    ts: Date.now(),
  };

  await dbLayer.put('rondes', ronde);
  await queueSyncTracked('ronde', 'upsert', ronde);
  state.rondes.push(ronde);

  // Anomalies sans action déjà créée manuellement -> actions en attente
  const anomalies = state.controls.filter((c) => c.status === 'warning' || c.status === 'danger');
  let createdCount = 0;
  for (const c of anomalies) {
    if (c.actionCreated) continue;
    const action = {
      id: `ACTION_${Date.now()}_${c.id}`,
      substation_id: substation.id,
      ronde_id: ronde.id,
      text: buildAnomalyActionText(substation.name, c),
      severity: c.status === 'danger' ? 'danger' : 'warning',
      source: 'ronde',
      photo: c.photo || null,
      done: false,
      tech: `${state.user.prenom} ${state.user.nom}`.trim(),
      date: nowDateFr(),
      ts: Date.now(),
    };
    await dbLayer.put('actions', action);
    await queueSyncTracked('action', 'upsert', action);
    state.actions.push(action);
    createdCount++;
  }

  document.getElementById('rondeObservations').value = '';
  resetControls();
  clearRondeDraft();
  // Prépare la prochaine ronde entièrement à zéro : horodatage remis à
  // "maintenant", intervenant remis au compte connecté (au cas où il aurait
  // été modifié pour un remplacement ponctuel), et sous-station vidée — la
  // prochaine ronde est presque toujours sur un autre site, pas la peine de
  // laisser l'ancien nom à effacer à la main. onSubstationInput() est
  // rappelé pour masquer les notes d'accès / alertes de site affichées pour
  // l'ancien site, qui resteraient sinon visibles alors qu'aucun site n'est
  // plus sélectionné.
  refreshRondeDateTime();
  document.getElementById('rondeTech').value = `${state.user.prenom} ${state.user.nom}`.trim();
  document.getElementById('rondeSubstation').value = '';
  onSubstationInput();
  ui.renderControls();
  ui.renderRondeStatut();
  ui.renderRondeType();
  ui.renderBilan();
  ui.renderBilanStats();
  ui.renderBilanTrend();
  ui.renderBilanStatusChart();
  ui.renderPointsRecurrents();
  ui.renderSitesASurveiller();
  ui.renderDiagnostic(null);
  ui.renderActions();
  ui.renderHistorique(histFilter, document.getElementById('histSearch').value);
  ui.showToast(createdCount ? `Ronde archivée · ${createdCount} action${createdCount > 1 ? 's' : ''} créée${createdCount > 1 ? 's' : ''}` : 'Ronde archivée');

  await refreshSyncStatus();
  syncNow().catch(() => {});
});

// ===== APERÇU + EXPORT PDF DES RAPPORTS (ronde / hebdomadaire) =====
// L'aperçu (HTML affiché directement) est toujours fiable ; la conversion en
// PDF (html2canvas) peut échouer en silence sur certains téléphones avec
// beaucoup de photos — on affiche donc d'abord le rendu réel du rapport,
// et le téléchargement PDF n'est qu'une action secondaire depuis cet aperçu.
let pendingReportHtml = '';
let pendingReportFilename = '';

function showReportPreview(html, filename) {
  pendingReportHtml = html;
  pendingReportFilename = filename;
  document.getElementById('reportPreviewContent').innerHTML = html;
  document.getElementById('reportPreviewOverlay').hidden = false;
}

// Partagé par les 3 endroits où une session MES peut être ouverte (sa propre
// liste sur l'onglet MES, l'Historique, la fiche du site) — remonté par Axel
// ("je n'y ai pas accès à ce détail") : la fiche complète n'était visible
// nulle part ailleurs que l'onglet MES lui-même.
function openMesReportPreview(id) {
  const session = state.mesSessions.find((m) => m.id === id);
  if (!session) return;
  const substation = state.substations.find((s) => s.id === session.substation_id);
  showReportPreview(ui.buildMesReportHtml(session, substation), `MES_${(substation ? substation.name : 'site').replace(/\s+/g, '_')}_${Date.now()}.pdf`);
}

document.getElementById('closeReportPreviewBtn').addEventListener('click', () => {
  document.getElementById('reportPreviewOverlay').hidden = true;
});
document.getElementById('reportPreviewOverlay').addEventListener('click', (e) => {
  if (e.target.id === 'reportPreviewOverlay') document.getElementById('reportPreviewOverlay').hidden = true;
});

document.getElementById('downloadReportPdfBtn').addEventListener('click', async () => {
  const btn = document.getElementById('downloadReportPdfBtn');
  await ensureHtml2pdf().catch(() => {});
  if (typeof html2pdf === 'undefined') {
    ui.showToast("Export PDF indisponible hors-ligne pour l'instant");
    return;
  }
  // html2canvas peut produire une page blanche (pas une erreur — juste rien
  // de capturé) sur iOS Safari quand l'élément source est positionné très
  // loin hors-écran (left:-9999px) : ses calculs de coordonnées se basent
  // sur getBoundingClientRect()/le scroll de la page, et un très grand
  // décalage combiné au défilement réel de la page derrière la modale
  // d'aperçu peut suffire à faire capturer une zone vide. On garde le
  // conteneur près de l'origine (0,0) — invisible via un parent
  // overflow:hidden de taille nulle plutôt qu'un déport extrême — et on
  // fige scrollX/scrollY à 0 pour que la capture ignore le défilement réel.
  const clipWrapper = document.createElement('div');
  clipWrapper.style.cssText = 'position:fixed; top:0; left:0; width:0; height:0; overflow:hidden;';
  const container = document.createElement('div');
  container.style.cssText = 'width:780px;';
  container.innerHTML = pendingReportHtml;
  clipWrapper.appendChild(container);
  document.body.appendChild(clipWrapper);
  btn.disabled = true;
  btn.textContent = 'Génération en cours...';
  html2pdf()
    .set({
      margin: 10,
      filename: pendingReportFilename,
      image: { type: 'jpeg', quality: 0.95 },
      html2canvas: { scale: 2, scrollX: 0, scrollY: 0, windowWidth: 780 },
      jsPDF: { orientation: 'portrait', unit: 'mm', format: 'a4' },
    })
    .from(container)
    .save()
    .catch(() => {
      // Échec silencieux connu d'html2canvas sur certains téléphones (trop de
      // photos, mémoire insuffisante) : sans ce catch, rien ne se passait et
      // le conteneur restait indéfiniment dans le DOM. L'aperçu (déjà
      // visible) reste la garantie de secours — une capture d'écran
      // fonctionne toujours quand le PDF échoue.
      ui.showToast('Échec de la génération du PDF — tu peux faire une capture d\'écran de l\'aperçu en attendant');
    })
    .finally(() => {
      clipWrapper.remove();
      btn.disabled = false;
      btn.textContent = 'Télécharger en PDF';
    });
});

document.getElementById('exportPdfBtn').addEventListener('click', () => {
  const substation = ui.findSubstationByName(document.getElementById('rondeSubstation').value);
  const html = ui.buildRondeReportHtml({
    substation,
    tech: document.getElementById('rondeTech').value,
    date: document.getElementById('rondeDate').value,
    heure: document.getElementById('rondeHeure').value,
    observations: document.getElementById('rondeObservations').value,
    controls: state.controls,
    statut: state.rondeStatut,
    type: state.rondeType,
    meterPuissance: state.rondeMeterPuissance,
    meterEnergie: state.rondeMeterEnergie,
    meterVolumeValue: state.rondeMeterVolumeValue,
    meterEnergieValue: state.rondeMeterEnergieValue,
  });
  showReportPreview(html, `Ronde_${(substation ? substation.name : 'site').replace(/\s+/g, '_')}_${Date.now()}.pdf`);
});

// Rapport complet d'une ronde ARCHIVÉE (state.rondes), accessible depuis
// n'importe où — Historique, fiche du site — pas seulement celle en cours
// de saisie. Demandé par Axel : "peu importe l'onglet, si j'appuie j'ai
// accès au détail".
function openRondeReportPreview(id) {
  const ronde = state.rondes.find((r) => r.id === id);
  if (!ronde) return;
  const substation = state.substations.find((s) => s.id === ronde.substation_id);
  const html = ui.buildRondeReportHtml({
    substation,
    tech: ronde.tech,
    date: ronde.date,
    heure: ronde.heure,
    observations: ronde.observations,
    controls: ronde.controls || [],
    statut: ronde.statut,
    type: ronde.type,
    meterPuissance: ronde.compteurPuissancePhoto,
    meterEnergie: ronde.compteurEnergiePhoto,
    meterVolumeValue: ronde.compteurVolume,
    meterEnergieValue: ronde.compteurEnergie,
  });
  showReportPreview(html, `Ronde_${(substation ? substation.name : 'site').replace(/\s+/g, '_')}_${Date.now()}.pdf`);
}

// ===== FICHES =====
// Formulaire unique pour créer une fiche ou enrichir une fiche existante
// (y compris une fiche de référence) — la base de connaissances est pensée
// comme un outil collaboratif qui s'enrichit avec l'expérience terrain.
const FICHE_FORM_FIELDS = {
  ficheUrgence: 'urgence',
  ficheSymptomes: 'symptomes',
  ficheCause: 'cause_probable',
  ficheProcedure: 'procedure_intervention',
  ficheSecurite: 'securite',
  ficheOutillage: 'outillage',
  fichePieces: 'pieces_rechange',
  ficheSolution: 'solution',
};
let ficheFormPhotos = [];
let editingFicheId = null;

// ===== BROUILLON DE FICHE (anti-perte) =====
// Même risque que la ronde/MES corrigé la veille : le formulaire fiche
// (titre + 8 champs + photos) peut prendre du temps à remplir sur le
// terrain, mais rien n'est écrit en base avant le clic sur "Enregistrer".
const FICHE_DRAFT_KEY = 'fiche_draft_v6';

function saveFicheDraft() {
  try {
    const fields = {};
    Object.keys(FICHE_FORM_FIELDS).forEach((elId) => (fields[elId] = document.getElementById(elId).value));
    localStorage.setItem(
      FICHE_DRAFT_KEY,
      JSON.stringify({
        title: document.getElementById('ficheTitle').value,
        fields,
        photos: ficheFormPhotos,
        editingFicheId,
      })
    );
  } catch {
    // Quota localStorage dépassé : tant pis pour le brouillon.
  }
}

function clearFicheDraft() {
  localStorage.removeItem(FICHE_DRAFT_KEY);
}

function restoreFicheDraft() {
  let draft;
  try {
    draft = JSON.parse(localStorage.getItem(FICHE_DRAFT_KEY) || 'null');
  } catch {
    draft = null;
  }
  if (!draft || (!draft.title && !Object.values(draft.fields || {}).some(Boolean) && !(draft.photos || []).length)) return;

  editingFicheId = draft.editingFicheId || null;
  document.getElementById('ficheTitle').value = draft.title || '';
  Object.keys(FICHE_FORM_FIELDS).forEach((elId) => {
    document.getElementById(elId).value = (draft.fields && draft.fields[elId]) || '';
  });
  ficheFormPhotos = draft.photos || [];
  ui.renderFicheFormPhotos(ficheFormPhotos);
  document.getElementById('addFicheCardTitle').textContent = editingFicheId ? 'Modifier la fiche' : 'Nouvelle fiche';
  document.getElementById('addFicheBtn').textContent = editingFicheId ? 'Enregistrer les modifications' : 'Enregistrer la fiche';
  document.getElementById('cancelFicheEditBtn').hidden = !editingFicheId;
  document.getElementById('addFicheCard').hidden = false;
  ui.showToast('Fiche en cours restaurée (travail non enregistré récupéré)');
}

function resetFicheForm() {
  document.getElementById('ficheTitle').value = '';
  Object.keys(FICHE_FORM_FIELDS).forEach((id) => (document.getElementById(id).value = ''));
  ficheFormPhotos = [];
  ui.renderFicheFormPhotos(ficheFormPhotos);
  editingFicheId = null;
  document.getElementById('addFicheCardTitle').textContent = 'Nouvelle fiche';
  document.getElementById('addFicheBtn').textContent = 'Enregistrer la fiche';
  document.getElementById('cancelFicheEditBtn').hidden = true;
  // Toujours vider le brouillon en même temps que le formulaire : les trois
  // appelants (nouvelle fiche depuis zéro, annulation, sauvegarde réussie)
  // signifient tous "abandonner l'état actuel du formulaire".
  clearFicheDraft();
}

function openFicheFormForEdit(fiche) {
  editingFicheId = fiche.id;
  document.getElementById('ficheTitle').value = fiche.title || '';
  Object.entries(FICHE_FORM_FIELDS).forEach(([elId, field]) => {
    document.getElementById(elId).value = fiche[field] || '';
  });
  ficheFormPhotos = (fiche.photos || []).map((p) => ({ ...p }));
  ui.renderFicheFormPhotos(ficheFormPhotos);
  document.getElementById('addFicheCardTitle').textContent = 'Modifier la fiche';
  document.getElementById('addFicheBtn').textContent = 'Enregistrer les modifications';
  document.getElementById('cancelFicheEditBtn').hidden = false;
  document.getElementById('addFicheCard').hidden = false;
  document.getElementById('addFicheCard').scrollIntoView({ behavior: 'smooth', block: 'start' });
  // Snapshot immédiat : un rechargement juste après avoir ouvert l'édition
  // (avant la moindre frappe) doit retrouver CETTE fiche en cours de
  // modification, pas un éventuel brouillon différent resté d'avant.
  saveFicheDraft();
}

document.getElementById('toggleAddFicheBtn').addEventListener('click', () => {
  const card = document.getElementById('addFicheCard');
  if (card.hidden) {
    resetFicheForm();
    card.hidden = false;
    document.getElementById('ficheTitle').focus();
  } else {
    card.hidden = true;
  }
});

document.getElementById('cancelFicheEditBtn').addEventListener('click', () => {
  resetFicheForm();
  document.getElementById('addFicheCard').hidden = true;
});

// Titre + les 8 champs texte du formulaire déclenchent tous un brouillon via
// cette écoute déléguée sur le conteneur (couvre aussi le <select> urgence).
document.getElementById('addFicheCard').addEventListener('input', saveFicheDraft);
document.getElementById('addFicheCard').addEventListener('change', saveFicheDraft);

document.getElementById('fichePhotoInput').addEventListener('change', async (e) => {
  if (!e.target.files[0]) return;
  const dataUrl = await fileToDataUrl(e.target.files[0]);
  ficheFormPhotos.push({ id: `PHOTO_${Date.now()}`, url: dataUrl });
  ui.renderFicheFormPhotos(ficheFormPhotos);
  e.target.value = '';
  saveFicheDraft();
});

document.getElementById('ficheFormPhotoRow').addEventListener('click', (e) => {
  const btn = e.target.closest('[data-action="remove-fiche-form-photo"]');
  if (!btn) return;
  ficheFormPhotos = ficheFormPhotos.filter((p) => p.id !== btn.dataset.photoId);
  ui.renderFicheFormPhotos(ficheFormPhotos);
  saveFicheDraft();
});

document.getElementById('addFicheBtn').addEventListener('click', async () => {
  const title = document.getElementById('ficheTitle').value.trim();
  if (!title) {
    ui.showToast('Le titre est requis');
    return;
  }
  const fields = {};
  Object.entries(FICHE_FORM_FIELDS).forEach(([elId, field]) => {
    fields[field] = document.getElementById(elId).value.trim();
  });

  if (editingFicheId) {
    const fiche = state.fiches.find((f) => f.id === editingFicheId);
    if (fiche) {
      Object.assign(fiche, fields, { title, photos: ficheFormPhotos });
      await dbLayer.put('fiches', fiche);
      await queueSyncTracked('fiche', 'upsert', fiche);
      ui.showToast('Fiche mise à jour');
    }
  } else {
    const fiche = {
      id: `FICHE_${Date.now()}`,
      title,
      ...fields,
      photos: ficheFormPhotos,
      is_reference: false,
      date: nowDateFr(),
      ts: Date.now(),
    };
    await dbLayer.put('fiches', fiche);
    await queueSyncTracked('fiche', 'upsert', fiche);
    state.fiches.push(fiche);
    ui.showToast('Fiche ajoutée');
  }

  resetFicheForm();
  document.getElementById('addFicheCard').hidden = true;
  ui.renderFiches(document.getElementById('ficheSearch').value);
  ui.renderHistorique(histFilter, document.getElementById('histSearch').value);
});

document.getElementById('ficheSearch').addEventListener('input', (e) => ui.renderFiches(e.target.value));

document.getElementById('fichesList').addEventListener('click', async (e) => {
  const delBtn = e.target.closest('[data-action="delete-fiche"]');
  if (delBtn) {
    const id = delBtn.dataset.id;
    const fiche = state.fiches.find((f) => f.id === id);
    if (!fiche || fiche.is_reference) return;
    softDelete(id, 'Fiche supprimée', {
      refresh: () => {
        ui.renderFiches(document.getElementById('ficheSearch').value);
        ui.renderHistorique(histFilter, document.getElementById('histSearch').value);
      },
      onCommit: async () => {
        await dbLayer.remove('fiches', id);
        await dbLayer.queueSync('fiche', 'delete', { id });
        state.fiches = state.fiches.filter((f) => f.id !== id);
      },
    });
    return;
  }
  const editBtn = e.target.closest('[data-action="edit-fiche"]');
  if (editBtn) {
    const fiche = ui.getFicheById(editBtn.dataset.id);
    if (fiche) openFicheFormForEdit(fiche);
    return;
  }
  const catTile = e.target.closest('[data-action="open-fiche-category"]');
  if (catTile) {
    ui.openFicheCategory(catTile.dataset.category);
    ui.renderFiches(document.getElementById('ficheSearch').value);
    return;
  }
  const backBtn = e.target.closest('[data-action="back-to-fiche-catalog"]');
  if (backBtn) {
    ui.backToFicheCatalog();
    document.getElementById('ficheSearch').value = '';
    ui.renderFiches('');
    return;
  }
  const toggleEl = e.target.closest('[data-action="toggle-fiche"]');
  if (toggleEl) {
    ui.toggleFicheExpanded(toggleEl.dataset.id);
    ui.renderFiches(document.getElementById('ficheSearch').value);
  }
});

// ===== ACTIONS =====
document.getElementById('openNewActionBtn').addEventListener('click', () => {
  overlayTriggers.newActionOverlay = document.activeElement;
  document.getElementById('newActionOverlay').hidden = false;
  document.getElementById('actionInput').focus();
});
function closeNewActionModal() {
  document.getElementById('newActionOverlay').hidden = true;
  returnFocusAfterOverlay('newActionOverlay');
}
document.getElementById('closeNewActionBtn').addEventListener('click', closeNewActionModal);
document.getElementById('newActionOverlay').addEventListener('click', (e) => {
  if (e.target.id === 'newActionOverlay') closeNewActionModal();
});

document.getElementById('addActionBtn').addEventListener('click', async () => {
  const input = document.getElementById('actionInput');
  const text = input.value.trim();
  if (!text) return;
  // Le formulaire "Nouvelle action" n'a pas de champ de sélection de site :
  // cette action n'est donc rattachée à aucun site. Avant, elle récupérait
  // silencieusement le nom tapé dans le champ "Site" de l'onglet
  // Ronde — resté rempli d'une visite précédente, ou en cours de saisie
  // pour tout autre chose — attribuant l'action à un site qui n'avait
  // souvent aucun rapport avec elle.
  const action = {
    id: `ACTION_${Date.now()}`,
    substation_id: null,
    text,
    severity: document.getElementById('actionSeverity').value,
    source: 'manuelle',
    photo: null,
    done: false,
    tech: `${state.user.prenom} ${state.user.nom}`.trim(),
    date: nowDateFr(),
    ts: Date.now(),
  };
  await dbLayer.put('actions', action);
  await queueSyncTracked('action', 'upsert', action);
  state.actions.push(action);
  input.value = '';
  closeNewActionModal();
  ui.renderActions();
  ui.renderBilanStats();
  ui.renderHistorique(histFilter, document.getElementById('histSearch').value);
  ui.showToast('Action ajoutée');
});

// ===== CLÔTURE D'ACTION AVEC PREUVE =====
// Axel : "je veux la preuve que l'action a été faite", pas juste pouvoir la
// cocher ou la supprimer sans rien laisser derrière. Cocher une action non
// traitée ouvre cette modale (photo et/ou commentaire, au moins l'un des
// deux) au lieu de clôturer directement ; décocher une action déjà traitée,
// à l'inverse, reste immédiat (rouvrir n'a rien de destructif, la preuve
// déjà enregistrée n'est pas effacée — elle sera proposée en pré-remplissage
// si l'action est reclôturée plus tard).
let pendingCloseActionId = null;
let closeActionPendingPhoto = null;

function openCloseActionModal(action) {
  pendingCloseActionId = action.id;
  closeActionPendingPhoto = action.closedPhoto || null;
  document.getElementById('closeActionComment').value = action.closedComment || '';
  ui.renderCloseActionPhoto(closeActionPendingPhoto);
  overlayTriggers.closeActionOverlay = document.activeElement;
  document.getElementById('closeActionOverlay').hidden = false;
}

function closeCloseActionModal() {
  document.getElementById('closeActionOverlay').hidden = true;
  pendingCloseActionId = null;
  closeActionPendingPhoto = null;
  document.getElementById('closeActionPhotoInput').value = '';
  returnFocusAfterOverlay('closeActionOverlay');
}

document.getElementById('closeActionPhotoInput').addEventListener('change', async (e) => {
  if (!e.target.files[0]) return;
  closeActionPendingPhoto = await fileToDataUrl(e.target.files[0]);
  ui.renderCloseActionPhoto(closeActionPendingPhoto);
});

document.getElementById('closeActionOverlay').addEventListener('click', (e) => {
  if (e.target.id === 'closeActionOverlay') {
    closeCloseActionModal();
    return;
  }
  if (e.target.closest('[data-action="remove-close-action-photo"]')) {
    closeActionPendingPhoto = null;
    document.getElementById('closeActionPhotoInput').value = '';
    ui.renderCloseActionPhoto(null);
  }
});

document.getElementById('closeCloseActionBtn').addEventListener('click', closeCloseActionModal);

document.getElementById('confirmCloseActionBtn').addEventListener('click', async () => {
  const id = pendingCloseActionId;
  if (!id) return;
  const action = state.actions.find((a) => a.id === id);
  if (!action) return;
  const comment = document.getElementById('closeActionComment').value.trim();
  if (!comment && !closeActionPendingPhoto) {
    ui.showToast('Ajoute une photo ou un commentaire comme preuve');
    return;
  }
  action.done = true;
  action.closedPhoto = closeActionPendingPhoto;
  action.closedComment = comment;
  action.closedBy = `${state.user.prenom} ${state.user.nom}`.trim();
  action.closedAt = nowDateFr();
  await dbLayer.put('actions', action);
  await queueSyncTracked('action', 'upsert', action);
  closeCloseActionModal();
  ui.renderActions();
  ui.renderBilanStats();
  ui.renderHistorique(histFilter, document.getElementById('histSearch').value);
  ui.showToast('Action clôturée');
});

document.getElementById('actionsSearch').addEventListener('input', () => {
  ui.renderActions();
});

document.getElementById('actionsSummary').addEventListener('click', (e) => {
  const chip = e.target.closest('[data-action="filter-actions"]');
  if (!chip) return;
  ui.setActionsFilter(chip.dataset.filter);
});

// Permet de prévenir un collègue ou un sous-traitant sans ressaisir le texte
// à la main : partage natif (SMS/WhatsApp/mail, selon ce que le téléphone
// propose) avec la photo jointe quand il y en a une et que le navigateur le
// permet. Si le partage natif n'existe pas (ou que la tentative échoue
// autrement qu'en annulant), on retombe sur une copie dans le presse-papiers.
async function dataUrlToFile(dataUrl, filename) {
  const blob = await (await fetch(dataUrl)).blob();
  return new File([blob], filename, { type: blob.type || 'image/jpeg' });
}

async function shareAction(actionId) {
  const a = state.actions.find((x) => x.id === actionId);
  if (!a) return;
  const substation = state.substations.find((s) => s.id === a.substation_id);
  const problem = a.source === 'ronde' ? CONTROL_PROBLEM_LABEL[ui.controlIdFromActionId(a.id)] : null;
  const text = [
    problem ? `Anomalie : ${problem}` : 'Action Ronde V6',
    substation ? `Site : ${substation.name}` : null,
    a.text,
    a.severity === 'danger' ? 'Urgent' : a.severity === 'warning' ? 'À surveiller' : null,
    a.date || null,
  ]
    .filter(Boolean)
    .join('\n');

  const shareData = { title: 'Ronde V6', text };
  if (a.photo && navigator.canShare) {
    try {
      const file = await dataUrlToFile(a.photo, 'photo.jpg');
      if (navigator.canShare({ files: [file] })) shareData.files = [file];
    } catch {
      /* tant pis, on partage sans la photo plutôt que de bloquer */
    }
  }

  if (navigator.share) {
    try {
      await navigator.share(shareData);
      return;
    } catch (err) {
      if (err?.name === 'AbortError') return; // annulé par le technicien, pas une erreur
    }
  }
  try {
    await navigator.clipboard.writeText(text);
    ui.showToast('Partage non disponible ici — texte copié dans le presse-papiers');
  } catch {
    ui.showToast('Partage indisponible sur cet appareil');
  }
}

document.getElementById('actionsList').addEventListener('click', async (e) => {
  const share = e.target.closest('[data-action="share-action"]');
  if (share) {
    shareAction(share.dataset.id);
    return;
  }
  const del = e.target.closest('[data-action="delete-action"]');
  if (del) {
    const id = del.dataset.id;
    softDelete(id, 'Action supprimée', {
      refresh: () => {
        ui.renderActions();
        ui.renderBilanStats();
        ui.renderHistorique(histFilter, document.getElementById('histSearch').value);
      },
      onCommit: async () => {
        await dbLayer.remove('actions', id);
        await dbLayer.queueSync('action', 'delete', { id });
        state.actions = state.actions.filter((a) => a.id !== id);
      },
    });
    return;
  }
  // La case à cocher a son propre gestionnaire sur l'événement 'change' :
  // ici on se contente de ne pas la laisser déplier/replier le détail en
  // plus de cocher.
  if (e.target.closest('[data-action="toggle-action"]')) return;
  const gotoSite = e.target.closest('[data-action="goto-action-site"]');
  if (gotoSite) {
    ui.switchTab('sites');
    refreshSiteList();
    ui.selectSite(gotoSite.dataset.siteId);
    loadSiteDetailIfNeeded(gotoSite.dataset.siteId);
    return;
  }
  const item = e.target.closest('[data-action="toggle-action-detail"]');
  if (item) ui.toggleActionDetail(item.dataset.id);
});

document.getElementById('actionsList').addEventListener('change', async (e) => {
  const box = e.target.closest('[data-action="toggle-action"]');
  if (!box) return;
  const id = box.dataset.id;
  const action = state.actions.find((a) => a.id === id);
  if (!action) return;
  if (box.checked) {
    // Clôturer exige une preuve (photo et/ou commentaire, voir la modale) :
    // la case revient à son état d'origine tant que ce n'est pas confirmé.
    box.checked = false;
    openCloseActionModal(action);
    return;
  }
  // Rouvrir n'a rien de destructif : immédiat, sans modale. La preuve déjà
  // enregistrée (closedPhoto/closedComment) n'est pas effacée.
  action.done = false;
  await dbLayer.put('actions', action);
  await queueSyncTracked('action', 'upsert', action);
  ui.renderActions();
  ui.renderBilanStats();
});

// ===== MES =====
// ===== BROUILLON DE SESSION MES (anti-perte) =====
// Même raisonnement que le brouillon de ronde : les 41 points de contrôle et
// les paramètres de poste peuvent prendre du temps à renseigner sur place,
// et rien n'était sauvegardé avant le clic final sur "Enregistrer" — un
// rechargement entre-temps perdait tout.
const MES_DRAFT_KEY = 'mes_draft_v6';

function saveMesDraft() {
  try {
    localStorage.setItem(
      MES_DRAFT_KEY,
      JSON.stringify({
        substation: document.getElementById('mesSubstation').value,
        intervenant: document.getElementById('mesIntervenant').value,
        notes: document.getElementById('mesNotes').value,
        checks: state.mesChecks,
        poste: state.mesPoste,
      })
    );
  } catch {
    // Quota localStorage dépassé : tant pis pour le brouillon.
  }
}

function clearMesDraft() {
  localStorage.removeItem(MES_DRAFT_KEY);
}

function restoreMesDraft() {
  let draft;
  try {
    draft = JSON.parse(localStorage.getItem(MES_DRAFT_KEY) || 'null');
  } catch {
    draft = null;
  }
  if (!draft) return;
  document.getElementById('mesSubstation').value = draft.substation || '';
  if (draft.intervenant) document.getElementById('mesIntervenant').value = draft.intervenant;
  document.getElementById('mesNotes').value = draft.notes || '';
  if (Array.isArray(draft.checks) && draft.checks.length === state.mesChecks.length) {
    state.mesChecks = draft.checks;
  }
  if (draft.poste && Array.isArray(draft.poste.echangeurs) && draft.poste.echangeurs.length > 0) {
    state.mesPoste = draft.poste;
  }
  document.getElementById('mesNbEchangeurs').value = state.mesPoste.echangeurs.length;
  ui.renderMesChecks();
  ui.renderMesCasPosteSelect();
  ui.renderMesEchangeurs();
  ui.renderMesNominalRecap();
  ui.refreshAllDeviationHints();
  ui.showToast('Session MES en cours restaurée (travail non enregistré récupéré)');
}

function pickMesSubstation(s) {
  document.getElementById('mesSubstation').value = s.name;
  saveMesDraft();
}
const mesSubstationSuggest = document.getElementById('mesSubstationSuggest');
document.getElementById('mesSubstation').addEventListener('input', (e) => {
  saveMesDraft();
  ui.renderSubstationSuggestions(mesSubstationSuggest, e.target.value, pickMesSubstation);
});
document.getElementById('mesSubstation').addEventListener('focus', (e) => {
  if (e.target.value.trim()) ui.renderSubstationSuggestions(mesSubstationSuggest, e.target.value, pickMesSubstation);
});
document.getElementById('mesSubstation').addEventListener('blur', () => {
  mesSubstationSuggest.hidden = true;
});
document.getElementById('mesIntervenant').addEventListener('input', saveMesDraft);
document.getElementById('mesNotes').addEventListener('input', saveMesDraft);

document.getElementById('mesChecksList').addEventListener('click', (e) => {
  const btn = e.target.closest('[data-action="set-mes-status"]');
  if (!btn) return;
  const index = Number(btn.dataset.index);
  state.mesChecks[index].status = btn.dataset.status;
  ui.renderMesCheckItem(index);
  saveMesDraft();
});

document.getElementById('mesChecksList').addEventListener('input', (e) => {
  const valueField = e.target.closest('[data-action="set-mes-value"]');
  if (valueField) {
    const index = Number(valueField.dataset.index);
    state.mesChecks[index].valeur = valueField.value;
    ui.updateDeviationHint(index);
    saveMesDraft();
    return;
  }
  const commentField = e.target.closest('[data-action="set-mes-comment"]');
  if (commentField) {
    state.mesChecks[Number(commentField.dataset.index)].commentaire = commentField.value;
    saveMesDraft();
  }
});

// ===== MES : identification du poste =====
document.getElementById('mesCasPoste').addEventListener('change', (e) => {
  state.mesPoste.cas_poste = e.target.value;
  saveMesDraft();
});

document.getElementById('mesRepresentantClient').addEventListener('input', (e) => {
  state.mesPoste.representant_client = e.target.value;
  saveMesDraft();
});

document.getElementById('mesNbEchangeurs').addEventListener('change', (e) => {
  const n = Math.max(1, Math.min(3, Number(e.target.value) || 1));
  e.target.value = n;
  const echangeurs = state.mesPoste.echangeurs;
  while (echangeurs.length < n) echangeurs.push(emptyEchangeur());
  while (echangeurs.length > n) echangeurs.pop();
  ui.renderMesEchangeurs();
  ui.renderMesNominalRecap();
  ui.refreshAllDeviationHints();
  saveMesDraft();
});

document.getElementById('mesEchangeursList').addEventListener('input', (e) => {
  const field = e.target.closest('[data-action="set-echangeur"]');
  if (!field) return;
  state.mesPoste.echangeurs[Number(field.dataset.index)][field.dataset.field] = field.value;
  ui.renderMesNominalRecap();
  ui.refreshAllDeviationHints();
  saveMesDraft();
});
document.getElementById('mesEchangeursList').addEventListener('change', (e) => {
  const field = e.target.closest('[data-action="set-echangeur"]');
  if (!field) return;
  state.mesPoste.echangeurs[Number(field.dataset.index)][field.dataset.field] = field.value;
  ui.renderMesNominalRecap();
  ui.refreshAllDeviationHints();
  saveMesDraft();
});

document.getElementById('saveMesBtn').addEventListener('click', async () => {
  const substation = await resolveOrCreateSubstation(document.getElementById('mesSubstation').value);
  if (!substation) {
    ui.showToast('Indique un site');
    return;
  }
  const session = {
    id: `MES_${Date.now()}`,
    substation_id: substation.id,
    checks: JSON.parse(JSON.stringify(state.mesChecks)),
    poste: JSON.parse(JSON.stringify(state.mesPoste)),
    notes: document.getElementById('mesNotes').value,
    tech: `${state.user.prenom} ${state.user.nom}`.trim(),
    date: nowDateFr(),
    ts: Date.now(),
  };
  await dbLayer.put('mes', session);
  await queueSyncTracked('mes_session', 'upsert', session);
  state.mesSessions.push(session);
  document.getElementById('mesNotes').value = '';
  document.getElementById('mesSubstation').value = '';
  document.getElementById('mesRepresentantClient').value = '';
  document.getElementById('mesNbEchangeurs').value = 1;
  resetMesChecks();
  clearMesDraft();
  ui.renderMesChecks();
  ui.renderMesCasPosteSelect();
  ui.renderMesEchangeurs();
  ui.renderMesNominalRecap();
  ui.renderMesHistory();
  ui.renderHistorique(histFilter, document.getElementById('histSearch').value);
  ui.showToast('Session MES enregistrée');
  // Demandé par Axel : valider une MES doit directement donner la fiche
  // détaillée (ce qui a été vérifié, les valeurs relevées), prête à exporter
  // et à envoyer — sinon remplir 41 points de contrôle ne sert à rien si
  // personne ne peut les revoir après coup.
  showReportPreview(ui.buildMesReportHtml(session, substation), `MES_${substation.name.replace(/\s+/g, '_')}_${Date.now()}.pdf`);
});

document.getElementById('mesHistoryList').addEventListener('click', async (e) => {
  const viewBtn = e.target.closest('[data-action="view-mes"]');
  if (viewBtn) {
    openMesReportPreview(viewBtn.dataset.id);
    return;
  }
  const btn = e.target.closest('[data-action="delete-mes"]');
  if (!btn) return;
  const id = btn.dataset.id;
  softDelete(id, 'Session MES supprimée', {
    refresh: () => {
      ui.renderMesHistory();
      ui.renderHistorique(histFilter, document.getElementById('histSearch').value);
    },
    onCommit: async () => {
      await dbLayer.remove('mes', id);
      await dbLayer.queueSync('mes_session', 'delete', { id });
      state.mesSessions = state.mesSessions.filter((m) => m.id !== id);
    },
  });
});

// ===== HISTORIQUE =====
// Partagé entre l'onglet Historique et la fiche d'un site (section
// "Historique du site", qui réutilise le même renderHistoriqueItem()) :
// demandé par Axel pour que taper un élément donne accès au détail depuis
// n'importe où, pas seulement sur l'onglet Historique. `refresh` re-rend le
// conteneur concerné (pas toujours le même selon d'où vient le clic).
// Renvoie true si l'action a été prise en charge.
function handleHistoriqueItemAction(action, id, refresh) {
  if (action === 'toggle-hist-detail') {
    ui.toggleHistoriqueDetail(id, refresh);
    return true;
  }
  if (action === 'view-mes') {
    openMesReportPreview(id);
    return true;
  }
  if (action === 'view-ronde') {
    openRondeReportPreview(id);
    return true;
  }
  if (action === 'delete-ronde') {
    softDelete(id, 'Ronde supprimée', {
      refresh,
      onCommit: async () => {
        await dbLayer.remove('rondes', id);
        await dbLayer.queueSync('ronde', 'delete', { id });
        state.rondes = state.rondes.filter((r) => r.id !== id);
      },
    });
    return true;
  }
  if (action === 'delete-fiche') {
    const fiche = state.fiches.find((f) => f.id === id);
    if (!fiche || fiche.is_reference) return true;
    softDelete(id, 'Fiche supprimée', {
      refresh: () => {
        refresh();
        ui.renderFiches(document.getElementById('ficheSearch').value);
      },
      onCommit: async () => {
        await dbLayer.remove('fiches', id);
        await dbLayer.queueSync('fiche', 'delete', { id });
        state.fiches = state.fiches.filter((f) => f.id !== id);
      },
    });
    return true;
  }
  if (action === 'delete-action') {
    softDelete(id, 'Action supprimée', {
      refresh: () => {
        refresh();
        ui.renderActions();
        ui.renderBilanStats();
      },
      onCommit: async () => {
        await dbLayer.remove('actions', id);
        await dbLayer.queueSync('action', 'delete', { id });
        state.actions = state.actions.filter((a) => a.id !== id);
      },
    });
    return true;
  }
  if (action === 'delete-mes') {
    softDelete(id, 'Session MES supprimée', {
      refresh: () => {
        refresh();
        ui.renderMesHistory();
      },
      onCommit: async () => {
        await dbLayer.remove('mes', id);
        await dbLayer.queueSync('mes_session', 'delete', { id });
        state.mesSessions = state.mesSessions.filter((m) => m.id !== id);
      },
    });
    return true;
  }
  return false;
}

document.getElementById('historiqueContent').addEventListener('click', async (e) => {
  const btn = e.target.closest('[data-action]');
  if (!btn) return;
  const id = btn.dataset.id;
  const action = btn.dataset.action;

  if (action === 'load-more-historique') {
    ui.loadMoreHistorique();
    ui.renderHistorique(histFilter, document.getElementById('histSearch').value);
    return;
  }

  handleHistoriqueItemAction(action, id, () => ui.renderHistorique(histFilter, document.getElementById('histSearch').value));
});

// Débounce : buildHistoriqueItems() reparcourt tout l'historique partagé de
// l'équipe (rondes+actions+fiches+MES, avec une recherche de sous-station
// par élément) à chaque appel — sans ça, chaque frappe au clavier relançait
// ce travail immédiatement, de plus en plus coûteux à mesure que
// l'historique de l'équipe grossit au fil des mois.
let histSearchDebounce = null;
document.getElementById('histSearch').addEventListener('input', (e) => {
  clearTimeout(histSearchDebounce);
  const value = e.target.value;
  histSearchDebounce = setTimeout(() => ui.renderHistorique(histFilter, value), 200);
});

document.getElementById('histFilterChips').addEventListener('click', (e) => {
  const chip = e.target.closest('.chip');
  if (!chip) return;
  histFilter = chip.dataset.filter;
  document.querySelectorAll('#histFilterChips .chip').forEach((c) => c.classList.toggle('active', c === chip));
  ui.renderHistorique(histFilter, document.getElementById('histSearch').value);
});

['histDateFrom', 'histDateTo', 'histTechFilter'].forEach((id) => {
  document.getElementById(id).addEventListener('change', () => {
    ui.renderHistorique(histFilter, document.getElementById('histSearch').value);
  });
});

document.getElementById('histFiltersReset').addEventListener('click', () => {
  document.getElementById('histDateFrom').value = '';
  document.getElementById('histDateTo').value = '';
  document.getElementById('histTechFilter').value = '';
  ui.renderHistorique(histFilter, document.getElementById('histSearch').value);
});

// Date Excel réelle (type date, triable/filtrable nativement par Excel),
// pas un texte — new Date("YYYY-MM-DD") parse en UTC et peut décaler d'un
// jour une fois réinterprété localement, donc on construit nous-mêmes avec
// le constructeur local.
function localDateFromYmd(ymd) {
  if (!ymd) return null;
  const [y, m, d] = ymd.split('-').map(Number);
  if (!y || !m || !d) return null;
  return new Date(y, m - 1, d);
}

document.getElementById('exportExcelBtn').addEventListener('click', async () => {
  await ensureXlsx().catch(() => {});
  if (typeof XLSX === 'undefined') {
    ui.showToast('Export Excel indisponible hors-ligne pour l\'instant');
    return;
  }
  const STATUT_LABEL = { operationnel: 'Opérationnel', reserve: 'Opérationnel avec réserve', arret: 'Arrêt / intervention requise' };
  const rondesSorted = state.rondes.slice().sort((a, b) => (b.ts || 0) - (a.ts || 0));
  const rondeHeaders = ['Date', 'Heure', 'Site', 'Type', 'Intervenant', 'Statut', "Nb d'anomalies", 'Anomalies', 'Observations'];
  const rondeRows = rondesSorted.map((r) => {
    const substation = state.substations.find((s) => s.id === r.substation_id);
    const anomalies = (r.controls || []).filter((c) => c.status === 'warning' || c.status === 'danger');
    const typeLabel = (RONDE_TYPES.find((t) => t.id === (r.type || 'ronde')) || RONDE_TYPES[0]).label;
    return [
      localDateFromYmd(r.date) || '', r.heure || '', substation ? substation.name : r.substation_id, typeLabel, r.tech || '',
      STATUT_LABEL[r.statut] || r.statut || '', anomalies.length,
      anomalies.map((a) => CONTROL_PROBLEM_LABEL[a.id] || a.label).join(', '), r.observations || '',
    ];
  });
  const rondeHeaderRow = 4;
  const rondeFirstDataRow = rondeHeaderRow + 1;
  const rondeLastDataRow = rondeHeaderRow + rondeRows.length;
  const rondeSheet = XLSX.utils.aoa_to_sheet([
    [`Historique des rondes — Ronde V6 IDEX · exporté le ${nowDateFr()}`],
    [`${rondesSorted.length} ronde${rondesSorted.length > 1 ? 's' : ''}`],
    [],
    rondeHeaders,
    ...rondeRows,
  ]);
  rondeSheet['!cols'] = [{ wch: 12 }, { wch: 8 }, { wch: 24 }, { wch: 18 }, { wch: 16 }, { wch: 24 }, { wch: 12 }, { wch: 34 }, { wch: 45 }];
  rondeSheet['!merges'] = [{ s: { r: 0, c: 0 }, e: { r: 0, c: rondeHeaders.length - 1 } }];
  rondeSheet['!autofilter'] = { ref: `A${rondeHeaderRow}:${String.fromCharCode(65 + rondeHeaders.length - 1)}${rondeLastDataRow}` };
  rondeSheet['!freeze'] = { xSplit: 0, ySplit: rondeHeaderRow };
  // Colonne Date (A) au format date Excel (pas juste du texte qui ressemble
  // à une date) sur toutes les lignes de données, pour que tri/filtre par
  // date fonctionnent nativement dans Excel.
  for (let row = rondeFirstDataRow; row <= rondeLastDataRow; row++) {
    const cell = rondeSheet[`A${row}`];
    if (cell && cell.v instanceof Date) cell.z = 'dd/mm/yyyy';
  }

  const SEVERITY_LABEL = { danger: 'Urgent', warning: 'À surveiller', none: 'Info' };
  const actionsSorted = state.actions.slice().sort((a, b) => (b.ts || 0) - (a.ts || 0));
  const actionHeaders = ['Statut', 'Gravité', 'Site', 'Description', 'Intervenant', 'Date', 'Origine'];
  const actionRows = actionsSorted.map((a) => {
    const substation = state.substations.find((s) => s.id === a.substation_id);
    return [
      a.done ? 'Traitée' : 'En attente', SEVERITY_LABEL[a.severity] || a.severity || '',
      substation ? substation.name : (a.substation_id || ''), a.text || '', a.tech || '',
      // `a.ts > 0`, pas juste `a.ts` : ts peut valoir 0 (epoch) si created_at
      // était malformé côté serveur (Date.parse(...) || 0) — avec le simple
      // booléen, cette ligne précise retombait sur du texte simple au lieu
      // d'une date Excel triable, sans que rien d'autre dans la ligne ne le
      // signale.
      a.ts > 0 ? new Date(a.ts) : (a.date || ''),
      a.source === 'ronde' ? 'Ronde' : 'Manuelle',
    ];
  });
  const actionHeaderRow = 4;
  const actionFirstDataRow = actionHeaderRow + 1;
  const actionLastDataRow = actionHeaderRow + actionRows.length;
  const actionSheet = XLSX.utils.aoa_to_sheet([
    [`Actions — Ronde V6 IDEX · exporté le ${nowDateFr()}`],
    [`${actionRows.length} action${actionRows.length > 1 ? 's' : ''}`],
    [],
    actionHeaders,
    ...actionRows,
  ]);
  actionSheet['!cols'] = [{ wch: 12 }, { wch: 14 }, { wch: 24 }, { wch: 45 }, { wch: 16 }, { wch: 16 }, { wch: 10 }];
  actionSheet['!merges'] = [{ s: { r: 0, c: 0 }, e: { r: 0, c: actionHeaders.length - 1 } }];
  actionSheet['!autofilter'] = { ref: `A${actionHeaderRow}:${String.fromCharCode(65 + actionHeaders.length - 1)}${actionLastDataRow}` };
  actionSheet['!freeze'] = { xSplit: 0, ySplit: actionHeaderRow };
  for (let row = actionFirstDataRow; row <= actionLastDataRow; row++) {
    const cell = actionSheet[`F${row}`];
    if (cell && cell.v instanceof Date) cell.z = 'dd/mm/yyyy hh:mm';
  }

  // Synthèse : ne récrit pas les totaux en dur depuis l'appli, mais de vraies
  // formules Excel (COUNTIF/COUNTIFS) qui pointent sur les feuilles Rondes/
  // Actions — si Axel modifie une ligne dans Excel (ex. une action qu'il
  // repasse "En attente"), les totaux se recalculent tout seuls. Demandé par
  // Axel : "utiliser 100% de Excel", pas juste un tableau figé. 0 en valeur
  // de départ (recalculé à l'ouverture par Excel) ; affectation directe des
  // cellules formule après coup — plus fiable qu'un objet cellule glissé
  // dans le tableau passé à aoa_to_sheet(), qui attend des valeurs brutes.
  const sitesVisitesCount = new Set(rondesSorted.map((r) => r.substation_id)).size;
  const synthese = [
    [`Synthèse — Ronde V6 IDEX · exporté le ${nowDateFr()}`],
    [],
    ['Rondes'],
    ['Nombre total de rondes', 0],
    ['Rondes avec au moins une anomalie', 0],
    ['Sites visités (au moins une fois)', sitesVisitesCount],
    [],
    ['Actions'],
    ["Nombre total d'actions", 0],
    ['Actions en attente', 0],
    ['Dont urgentes, non traitées', 0],
    ['Actions traitées', 0],
  ];
  const syntheseSheet = XLSX.utils.aoa_to_sheet(synthese);
  syntheseSheet['!cols'] = [{ wch: 34 }, { wch: 14 }];
  syntheseSheet['!merges'] = [
    { s: { r: 0, c: 0 }, e: { r: 0, c: 1 } },
    { s: { r: 2, c: 0 }, e: { r: 2, c: 1 } },
    { s: { r: 7, c: 0 }, e: { r: 7, c: 1 } },
  ];
  if (rondeRows.length) {
    syntheseSheet['B4'] = { t: 'n', f: `COUNTA(Rondes!C${rondeFirstDataRow}:C${rondeLastDataRow})` };
    syntheseSheet['B5'] = { t: 'n', f: `COUNTIF(Rondes!G${rondeFirstDataRow}:G${rondeLastDataRow},">0")` };
  }
  if (actionRows.length) {
    syntheseSheet['B9'] = { t: 'n', f: `COUNTA(Actions!C${actionFirstDataRow}:C${actionLastDataRow})` };
    syntheseSheet['B10'] = { t: 'n', f: `COUNTIF(Actions!A${actionFirstDataRow}:A${actionLastDataRow},"En attente")` };
    syntheseSheet['B11'] =
      { t: 'n', f: `COUNTIFS(Actions!A${actionFirstDataRow}:A${actionLastDataRow},"En attente",Actions!B${actionFirstDataRow}:B${actionLastDataRow},"Urgent")` };
    syntheseSheet['B12'] = { t: 'n', f: `COUNTIF(Actions!A${actionFirstDataRow}:A${actionLastDataRow},"Traitée")` };
  }

  const workbook = XLSX.utils.book_new();
  // Synthèse en premier : ouvrir le fichier donne tout de suite une vue
  // d'ensemble plutôt qu'un mur de lignes à faire défiler.
  XLSX.utils.book_append_sheet(workbook, syntheseSheet, 'Synthèse');
  XLSX.utils.book_append_sheet(workbook, rondeSheet, 'Rondes');
  XLSX.utils.book_append_sheet(workbook, actionSheet, 'Actions');
  XLSX.writeFile(workbook, `Historique_Ronde_V6_${Date.now()}.xlsx`);
});

// Limite le nombre de requêtes en parallèle (140 sites -> pas question de
// tirer 140 fetch simultanés au clic sur "Sauvegarder").
async function mapWithConcurrency(items, limit, fn) {
  const results = new Array(items.length);
  let index = 0;
  async function worker() {
    while (index < items.length) {
      const i = index++;
      results[i] = await fn(items[i], i);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}

document.getElementById('exportBackupBtn').addEventListener('click', async () => {
  const exportBtn = document.getElementById('exportBackupBtn');
  exportBtn.disabled = true;
  ui.showToast('Préparation de la sauvegarde (récupération des photos)...');
  try {
    const substations = await dbLayer.getAll('substations');
    // La liste locale ne contient les photos/commentaires QUE pour les sites
    // déjà ouverts sur cet appareil (chargement à la demande — voir
    // loadSiteDetailIfNeeded) : sans ce complément, "Sauvegarder toutes les
    // données" oublierait les photos de tous les sites jamais visités depuis
    // ce téléphone, ce qui n'a rien d'une sauvegarde complète.
    const completeSubstations = await mapWithConcurrency(substations, 6, async (s) => {
      if (s.photos !== undefined && s.comments !== undefined) return s;
      try {
        const detail = await api.fetchSubstationDetail(s.id);
        return { ...s, photos: detail.photos || [], comments: detail.comments || [] };
      } catch {
        return s; // hors-ligne : on sauvegarde ce qu'on a localement pour ce site
      }
    });

    const backup = {
      version: 1,
      exported_at: new Date().toISOString(),
      substations: completeSubstations,
      rondes: await dbLayer.getAll('rondes'),
      fiches: await dbLayer.getAll('fiches'),
      actions: await dbLayer.getAll('actions'),
      mes: await dbLayer.getAll('mes'),
    };
    const blob = new Blob([JSON.stringify(backup, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `sauvegarde_ronde_v6_${Date.now()}.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
    ui.showToast('Sauvegarde téléchargée (avec toutes les photos)');
  } finally {
    exportBtn.disabled = false;
  }
});

document.getElementById('importBackupBtn').addEventListener('click', () => {
  document.getElementById('importBackupFile').click();
});

document.getElementById('importBackupFile').addEventListener('change', async (e) => {
  const file = e.target.files[0];
  if (!file) return;
  try {
    const text = await file.text();
    const backup = JSON.parse(text);
    for (const store of ['substations', 'rondes', 'fiches', 'actions', 'mes']) {
      if (Array.isArray(backup[store])) {
        await dbLayer.putAll(store, backup[store]);
        for (const item of backup[store]) {
          const entityType = { substations: 'substation', rondes: 'ronde', fiches: 'fiche', actions: 'action', mes: 'mes_session' }[store];
          await dbLayer.queueSync(entityType, 'upsert', item);
          if (store === 'substations') {
            // L'upsert 'substation' n'écrit plus photos_json/comments_json
            // (voir api/sync.js — gérés en opérations ciblées pour ne jamais
            // écraser l'ajout d'un collègue). Sans ça, importer une
            // sauvegarde ne renverrait jamais ses photos/commentaires au
            // serveur : l'import aurait l'air de marcher en local, mais rien
            // ne serait vraiment restauré côté serveur. Le dédoublonnage par
            // id côté serveur rend cette réémission sans risque pour ce qui
            // est déjà synchronisé.
            for (const photo of item.photos || []) {
              await dbLayer.queueSync('substation_photo', 'add', { substation_id: item.id, photo });
            }
            for (const comment of item.comments || []) {
              await dbLayer.queueSync('substation_comment', 'add', { substation_id: item.id, comment });
            }
          }
        }
      }
    }
    await loadAppData();
    ui.showToast('Sauvegarde importée');
  } catch (err) {
    ui.showToast('Fichier de sauvegarde invalide');
  }
  e.target.value = '';
});

document.getElementById('clearHistoryBtn').addEventListener('click', async () => {
  // Rondes/actions/MES sont partagées entre techniciens : on n'efface que ce
  // que cet appareil/compte a créé, jamais l'activité des collègues.
  if (!window.confirm('Effacer mes propres rondes, actions et sessions MES (et mes fiches ajoutées) ? Cette action est irréversible. L\'activité des autres techniciens n\'est pas affectée.')) return;
  const isMine = (item) => !item.user_id || item.user_id === state.user.id;
  const ownRondes = state.rondes.filter(isMine);
  const ownActions = state.actions.filter(isMine);
  const ownMes = state.mesSessions.filter(isMine);
  const ownFiches = state.fiches.filter((f) => !f.is_reference && isMine(f));

  for (const r of ownRondes) {
    await dbLayer.remove('rondes', r.id);
    await dbLayer.queueSync('ronde', 'delete', { id: r.id });
  }
  for (const a of ownActions) {
    await dbLayer.remove('actions', a.id);
    await dbLayer.queueSync('action', 'delete', { id: a.id });
  }
  for (const f of ownFiches) {
    await dbLayer.remove('fiches', f.id);
    await dbLayer.queueSync('fiche', 'delete', { id: f.id });
  }
  for (const m of ownMes) {
    await dbLayer.remove('mes', m.id);
    await dbLayer.queueSync('mes_session', 'delete', { id: m.id });
  }

  const ownRondeIds = new Set(ownRondes.map((r) => r.id));
  const ownActionIds = new Set(ownActions.map((a) => a.id));
  const ownMesIds = new Set(ownMes.map((m) => m.id));
  const ownFicheIds = new Set(ownFiches.map((f) => f.id));
  state.rondes = state.rondes.filter((r) => !ownRondeIds.has(r.id));
  state.actions = state.actions.filter((a) => !ownActionIds.has(a.id));
  state.fiches = state.fiches.filter((f) => !ownFicheIds.has(f.id));
  state.mesSessions = state.mesSessions.filter((m) => !ownMesIds.has(m.id));

  ui.renderHistorique(histFilter, document.getElementById('histSearch').value);
  ui.renderActions();
  ui.renderBilanStats();
  ui.renderMesHistory();
  ui.showToast('Ton historique a été effacé');
  syncNow().catch(() => {});
});

// ===== BILAN AVANCÉ =====
document.getElementById('weeklyReportBtn').addEventListener('click', () => {
  showReportPreview(ui.buildWeeklyReportHtml(), `Rapport_hebdo_${Date.now()}.pdf`);
});

document.getElementById('siteThresholdDays').addEventListener('change', (e) => {
  const days = Math.max(1, Number(e.target.value) || 30);
  localStorage.setItem('site_threshold_days_v6', String(days));
  ui.renderSitesNonVisites(days);
});

// Tuiles de stats du Bilan : tapoter une tuile déplie le détail (sites/
// rondes/actions comptés dedans) ; tapoter une ligne du détail saute vers
// le site ou l'action correspondante, comme partout ailleurs dans l'appli.
document.getElementById('bilanStats').addEventListener('click', (e) => {
  const tile = e.target.closest('[data-action="toggle-stat-tile"]');
  if (tile) {
    ui.toggleStatTile(tile.dataset.key);
    return;
  }
  const site = e.target.closest('[data-action="goto-site-alert"]');
  if (site) {
    ui.switchTab('sites');
    refreshSiteList();
    ui.selectSite(site.dataset.id);
    loadSiteDetailIfNeeded(site.dataset.id);
    return;
  }
  const rondeRow = e.target.closest('[data-action="view-ronde"]');
  if (rondeRow) {
    openRondeReportPreview(rondeRow.dataset.id);
    return;
  }
  const action = e.target.closest('[data-action="goto-stat-action"]');
  if (action) {
    ui.switchTab('actions');
    ui.expandAction(action.dataset.id);
  }
});

document.getElementById('enableRemindersBtn').addEventListener('click', async () => {
  if (!('Notification' in window)) {
    ui.showToast('Notifications non supportées sur cet appareil');
    return;
  }
  const permission = await Notification.requestPermission();
  if (permission !== 'granted') {
    ui.showToast('Autorisation refusée');
    return;
  }
  localStorage.setItem('reminders_enabled_v6', '1');
  ui.showToast('Rappels activés (tant que l\'app est ouverte)');
  checkOverdueReminders();
});

function updateGeofenceBtnLabel() {
  const btn = document.getElementById('enableGeofenceBtn');
  const enabled = localStorage.getItem('geofence_enabled_v6') === '1';
  btn.querySelector('svg').nextSibling.textContent = enabled ? ' Désactiver la détection d\'arrivée' : ' Activer la détection d\'arrivée';
}

document.getElementById('enableGeofenceBtn').addEventListener('click', async () => {
  // Un deuxième clic désactive — contrairement aux rappels de retard
  // (simple vérification ponctuelle), ceci interroge le GPS toutes les 2
  // minutes tant que c'est actif : plus de confort à pouvoir l'arrêter.
  if (localStorage.getItem('geofence_enabled_v6') === '1') {
    localStorage.setItem('geofence_enabled_v6', '0');
    stopGeofenceWatch();
    updateGeofenceBtnLabel();
    ui.showToast('Détection d\'arrivée désactivée');
    return;
  }
  if (!('Notification' in window)) {
    ui.showToast('Notifications non supportées sur cet appareil');
    return;
  }
  if (!navigator.geolocation) {
    ui.showToast('Localisation non supportée sur cet appareil');
    return;
  }
  const permission = await Notification.requestPermission();
  if (permission !== 'granted') {
    ui.showToast('Autorisation des notifications refusée');
    return;
  }
  navigator.geolocation.getCurrentPosition(
    () => {
      localStorage.setItem('geofence_enabled_v6', '1');
      updateGeofenceBtnLabel();
      ui.showToast('Détection d\'arrivée activée (tant que l\'app est ouverte)');
      startGeofenceWatch();
    },
    () => {
      ui.showToast('Autorisation de localisation refusée');
    },
    { timeout: 20000 }
  );
});

// ===== DIAGNOSTIC IA =====
document.getElementById('runDiagnosticBtn').addEventListener('click', async (e) => {
  const anomalies = state.controls
    .filter((c) => c.status === 'warning' || c.status === 'danger')
    .map((c) => ({ label: c.label, status: c.status, comment: c.comment }));

  if (anomalies.length === 0) {
    ui.showToast('Aucune anomalie à diagnostiquer');
    return;
  }

  const substation = ui.findSubstationByName(document.getElementById('rondeSubstation').value);
  const btn = e.currentTarget;
  btn.disabled = true;
  btn.textContent = 'Analyse en cours...';

  try {
    const result = await api.requestDiagnostic(substation ? substation.name : null, anomalies);
    state.lastDiagnostic = result;
    ui.renderDiagnostic(result);
  } catch (err) {
    ui.showToast(err.message || 'Diagnostic indisponible');
  } finally {
    btn.disabled = false;
    btn.textContent = 'Lancer le diagnostic IA';
  }
});
