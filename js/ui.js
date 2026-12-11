import { state, URGENCE_LABEL, CAS_POSTE_TYPES, RONDE_STATUTS, RONDE_TYPES, RONDE_TYPES_WITH_METER_PHOTOS, controlsDefForType, CONTROL_PROBLEM_LABEL, CONTROLS_DEF } from './state.js';
import { icon } from './icons.js';

// Rondes/actions/MES sont partagées entre techniciens (visibilité d'équipe) ;
// un enregistrement pas encore synchronisé n'a pas encore de user_id assigné
// par le serveur, on le traite comme le sien tant qu'il n'a pas été prouvé
// appartenir à quelqu'un d'autre.
function isOwned(item) {
  return !item.user_id || item.user_id === state.user?.id;
}

// Le plan du réseau est réservé à Axel (voir api/sync.js, qui applique la
// même règle côté serveur — ce contrôle côté client ne sert qu'à cacher
// l'outil de dessin aux autres, jamais à sécuriser quoi que ce soit à lui
// seul).
export function isAxel() {
  return (state.user?.prenom || '').toLowerCase() === 'axel';
}

// Anime un chiffre affiché (ex. compteur de la page Actions/fiche Site) de
// son ancienne valeur vers la nouvelle, mais seulement quand elle a vraiment
// changé depuis le dernier rendu de CET élément précis (mémorisée dans son
// dataset) — sans ça, un simple re-rendu identique (ex. après une synchro
// qui ne change rien) relancerait l'animation depuis 0 à chaque fois.
function animateCountUp(el) {
  if (!el) return;
  const target = Number(el.textContent);
  if (Number.isNaN(target)) return;
  const prevRaw = el.dataset.animatedValue;
  el.dataset.animatedValue = String(target);
  if (prevRaw === undefined || Number(prevRaw) === target) return;
  const prev = Number(prevRaw);
  const duration = 400;
  const start = performance.now();
  function step(now) {
    const t = Math.min(1, (now - start) / duration);
    const eased = 1 - Math.pow(1 - t, 3);
    if (t < 1) {
      el.textContent = String(Math.round(prev + (target - prev) * eased));
      requestAnimationFrame(step);
    } else {
      el.textContent = String(target);
    }
  }
  requestAnimationFrame(step);
}

// sticky: reste affiché jusqu'à ce qu'on tape dessus, au lieu de disparaître
// tout seul après 2.6s — pour un message qu'on a besoin de lire en entier ou
// de capturer en photo (ex : détail d'une erreur de synchro), pas juste une
// confirmation éphémère.
//
// Tous les toasts partagent la même position à l'écran (voir .toast en CSS :
// centré, juste au-dessus de la barre du bas) — en empiler plusieurs ne les
// rend pas visibles côte à côte, ils se superposent exactement. Un élément
// qui échoue à synchroniser à chaque tentative (ex : erreur FOREIGN KEY) en
// créait un nouveau à chaque réouverture de l'appli (le dédoublonnage en
// mémoire ne survit pas à un rechargement de page), sans jamais retirer les
// précédents puisqu'ils sont "sticky" : après plusieurs réouvertures, une
// pile invisible de toasts collés les uns sur les autres, qu'il fallait
// fermer un par un sans que rien ne l'indique — pouvait donner l'impression
// que l'appli entière était bloquée. Un seul toast sticky affiché à la fois
// supprime le problème à la racine, quelle qu'en soit la cause.
export function showToast(message, { sticky = false } = {}) {
  const container = document.getElementById('toastContainer');
  if (sticky) {
    container.querySelectorAll('.toast.sticky').forEach((t) => t.remove());
  }
  const toast = document.createElement('div');
  toast.className = sticky ? 'toast sticky' : 'toast';
  toast.textContent = message;
  container.appendChild(toast);
  if (sticky) {
    toast.style.cursor = 'pointer';
    toast.addEventListener('click', () => toast.remove());
  } else {
    setTimeout(() => toast.remove(), 2600);
  }
}

// Toast "Annuler" : une suppression déclenchée par erreur reste réversible
// pendant `duration`, au lieu de disparaître instantanément et
// silencieusement (aucune confirmation n'existait avant sur les suppressions
// individuelles). onCommit s'exécute si le délai s'écoule sans clic sur
// "Annuler", onUndo sinon.
export function showUndoToast(message, { onUndo, onCommit, duration = 5000 } = {}) {
  const container = document.getElementById('toastContainer');
  const toast = document.createElement('div');
  toast.className = 'toast toast-undo';
  const label = document.createElement('span');
  label.textContent = message;
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'toast-undo-btn';
  btn.textContent = 'Annuler';
  toast.appendChild(label);
  toast.appendChild(btn);
  container.appendChild(toast);

  let settled = false;
  const timer = setTimeout(() => finish(true), duration);
  function finish(committed) {
    if (settled) return;
    settled = true;
    clearTimeout(timer);
    toast.remove();
    if (committed) onCommit();
    else onUndo();
  }
  btn.addEventListener('click', () => finish(false));
}

// Mémorise l'élément qui avait le focus avant l'ouverture pour l'y rendre à
// la fermeture — sans ça, un utilisateur au clavier perdait le focus dans le
// vide (retombé sur <body>) une fois la photo refermée.
let lightboxTrigger = null;

export function openPhotoLightbox(url) {
  lightboxTrigger = document.activeElement;
  document.getElementById('lightboxImg').src = url;
  document.getElementById('photoLightbox').hidden = false;
  document.getElementById('lightboxCloseBtn').focus();
}

export function closePhotoLightbox() {
  document.getElementById('photoLightbox').hidden = true;
  document.getElementById('lightboxImg').src = '';
  if (lightboxTrigger && document.body.contains(lightboxTrigger)) lightboxTrigger.focus();
  lightboxTrigger = null;
}

// Repère "pas encore synchronisé" sur un élément précis, plutôt que le seul
// compteur global du badge en haut — voir refreshSyncPendingKeys() dans
// app.js qui alimente state.syncQueueKeys.
export function syncPendingMark(entityType, id) {
  return state.syncQueueKeys.has(`${entityType}:${id}`)
    ? `<span class="sync-pending-mark" title="Pas encore synchronisé">${icon('refresh', 10)}En attente</span>`
    : '';
}

export function escapeHtml(str) {
  const div = document.createElement('div');
  div.textContent = str ?? '';
  return div.innerHTML;
}

// Onglets secondaires regroupés sous "Plus" dans la barre du bas (voir
// index.html #moreMenuOverlay) : ils n'ont pas leur propre entrée dans la
// barre, donc quand l'un d'eux est actif c'est le bouton "Plus" lui-même
// qui doit apparaître sélectionné, sinon la barre du bas semble ne rien
// indiquer du tout une fois sur Fiches/Bilan/Diagnostic/MES.
const MORE_MENU_TABS = ['fiches', 'bilan', 'diagnostic', 'mes', 'reseau', 'historique', 'admin'];

export function switchTab(tab) {
  document.querySelectorAll('.tab[data-tab]').forEach((t) => {
    const active = t.dataset.tab === tab;
    t.classList.toggle('active', active);
    t.setAttribute('aria-selected', String(active));
  });
  const moreBtn = document.getElementById('moreTabBtn');
  if (moreBtn) {
    const active = MORE_MENU_TABS.includes(tab);
    moreBtn.classList.toggle('active', active);
    moreBtn.setAttribute('aria-selected', String(active));
  }
  document.querySelectorAll('.page').forEach((p) => p.classList.toggle('active', p.id === `page-${tab}`));
  state.currentTab = tab;
}

// ===== ACCÈS PAR COMPTE (page admin "Comptes", réservée à Axel) =====
// Onglets qu'on peut restreindre par compte — gardée synchronisée avec
// VALID_TABS côté serveur (api/verify.js). "aujourdhui" n'y figure pas :
// toujours accessible, c'est la page d'accueil après connexion. "admin" non
// plus : réservée à Axel uniquement, jamais octroyable via cette liste (voir
// applyTabVisibility() ci-dessous, qui la gate séparément par isAxel()).
const RESTRICTABLE_TAB_DEFS = [
  { id: 'ronde', label: 'Ronde' },
  { id: 'sites', label: 'Sites' },
  { id: 'actions', label: 'Actions' },
  { id: 'historique', label: 'Historique' },
  { id: 'fiches', label: 'Fiches' },
  { id: 'bilan', label: 'Bilan' },
  { id: 'diagnostic', label: 'Diagnostic IA' },
  { id: 'mes', label: 'MES' },
  { id: 'reseau', label: 'Réseau' },
];

// null (comportement historique, tout compte jamais restreint) = accès
// complet. "aujourdhui" est toujours autorisée.
export function isTabAllowed(tab) {
  if (tab === 'aujourdhui') return true;
  const allowed = state.user?.allowedTabs;
  return !allowed || allowed.includes(tab);
}

// Cache les onglets non autorisés (barre du bas + menu "Plus"), et masque le
// bouton "Plus" lui-même si plus aucun de ses onglets n'est accessible —
// appelé une fois à la connexion (voir enterApp() dans app.js). Purement
// cosmétique : api/verify.js revérifie indépendamment côté serveur pour les
// actions sensibles, comme partout ailleurs dans l'appli (voir isAxel()).
export function applyTabVisibility() {
  document.querySelectorAll('.tab[data-tab], .more-menu-item[data-tab]').forEach((el) => {
    // "admin" n'est jamais géré par allowedTabs (voir RESTRICTABLE_TAB_DEFS
    // ci-dessus) : uniquement par isAxel(), juste en dessous.
    if (el.dataset.tab === 'admin') return;
    el.hidden = !isTabAllowed(el.dataset.tab);
  });
  const adminItem = document.querySelector('.more-menu-item[data-tab="admin"]');
  if (adminItem) adminItem.hidden = !isAxel();
  const moreBtn = document.getElementById('moreTabBtn');
  if (moreBtn) {
    const anyVisible = MORE_MENU_TABS.some((t) => (t === 'admin' ? isAxel() : isTabAllowed(t)));
    moreBtn.hidden = !anyVisible;
  }
}

export function renderAdminUsersList() {
  const el = document.getElementById('adminUsersList');
  if (!el) return;
  if (!state.adminUsers.length) {
    el.innerHTML = '<p class="hint">Chargement…</p>';
    return;
  }
  el.innerHTML = state.adminUsers
    .map((u) => {
      const isSelf = u.id === state.user?.id;
      const fullAccess = !u.allowedTabs;
      // Le profil (prénom/nom/email/mot de passe) est modifiable après coup
      // pour tout le monde, y compris Axel lui-même — la création ne bloque
      // plus sur un champ manquant ou une faute de frappe (remonté par
      // Axel) : on corrige ici plutôt que d'obliger à tout ressaisir juste.
      return `<div class="admin-user-row" data-user-id="${u.id}">
        <div class="admin-user-header">
          <div>
            <div class="admin-user-name">${escapeHtml(u.prenom) || '<em>(sans prénom)</em>'} ${escapeHtml(u.nom)}${isSelf ? ' <span class="hint">(toi)</span>' : ''}</div>
            <div class="hint">${escapeHtml(u.email) || 'Email non renseigné'}</div>
          </div>
          <button class="btn-ghost" data-action="admin-toggle-edit" type="button">Modifier</button>
        </div>
        <div class="admin-edit-form" hidden>
          <div class="form-row">
            <div class="form-group"><label>Prénom</label><input type="text" data-field="prenom" value="${escapeHtml(u.prenom)}"></div>
            <div class="form-group"><label>Nom</label><input type="text" data-field="nom" value="${escapeHtml(u.nom)}"></div>
          </div>
          <div class="form-group"><label>Email</label><input type="email" data-field="email" value="${escapeHtml(u.email)}"></div>
          <div class="form-group"><label>Nouveau mot de passe <span class="hint">(laisser vide pour ne pas changer)</span></label><input type="password" data-field="password" autocomplete="new-password"></div>
          <button class="btn-secondary" data-action="admin-save-profile" type="button">Enregistrer le profil</button>
        </div>
        ${
          isSelf
            ? '<p class="hint" style="margin-top:10px;">Toujours accès complet (ton compte).</p>'
            : `<label class="admin-full-access-row">
          <input type="checkbox" data-action="admin-full-access" ${fullAccess ? 'checked' : ''}> Accès complet (tous les onglets)
        </label>
        <div class="admin-tabs-grid"${fullAccess ? ' hidden' : ''}>
          ${RESTRICTABLE_TAB_DEFS.map(
            (t) =>
              `<label><input type="checkbox" value="${t.id}" ${u.allowedTabs?.includes(t.id) ? 'checked' : ''}> ${escapeHtml(t.label)}</label>`
          ).join('')}
        </div>
        <button class="btn-secondary" data-action="admin-save-access" style="margin-top:10px;">Enregistrer les accès</button>
        <div class="admin-autologin-row">
          <span class="hint">Lien sans mot de passe : ${u.hasAutologin ? 'actif' : 'désactivé'}</span>
          <button class="btn-ghost" data-action="admin-generate-autologin" type="button">${u.hasAutologin ? 'Régénérer' : 'Générer'}</button>
          ${u.hasAutologin ? '<button class="btn-ghost" data-action="admin-revoke-autologin" type="button">Désactiver</button>' : ''}
        </div>
        <div class="admin-autologin-link" hidden></div>`
        }
      </div>`;
    })
    .join('');
}

// ===== SOUS-STATIONS =====
// Comparaison tolérante aux espaces, accents et casse : remonté par Axel,
// taper un nom sans un espace ("ladefense15" au lieu de "La Défense 15") ne
// proposait rien — et pire, à l'enregistrement, resolveOrCreateSubstation()
// ne retrouvait pas le site existant et en créait un doublon. On normalise
// en ne gardant que les lettres/chiffres avant de comparer, des deux côtés.
function normalizeSiteName(str) {
  return (str || '')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');
}

export function findSubstationByName(name) {
  const needle = normalizeSiteName(name);
  if (!needle) return null;
  return state.substations.find((s) => normalizeSiteName(s.name) === needle) || null;
}

// Jusqu'à `limit` sites dont le nom normalisé contient la saisie normalisée
// — utilisé par les suggestions de saisie du champ Site (ronde et MES).
export function matchSubstations(query, limit = 6) {
  const needle = normalizeSiteName(query);
  if (!needle) return [];
  return state.substations
    .filter((s) => normalizeSiteName(s.name).includes(needle))
    .sort((a, b) => a.name.localeCompare(b.name, 'fr'))
    .slice(0, limit);
}

// Liste de suggestions personnalisée (plutôt qu'un <datalist> natif) : le
// filtrage d'un <datalist> est entièrement décidé par le navigateur, sur une
// simple inclusion de texte brut — impossible à rendre tolérant aux espaces
// depuis le code de l'appli. listEl doit être un élément positionné en
// `absolute` sous un parent en `position:relative` (voir .autocomplete-wrap
// dans style.css).
export function renderSubstationSuggestions(listEl, query, onPick) {
  const matches = matchSubstations(query);
  if (!matches.length) {
    listEl.hidden = true;
    listEl.innerHTML = '';
    return;
  }
  listEl.innerHTML = matches
    .map((s, i) => `<div class="autocomplete-item" data-index="${i}">${escapeHtml(s.name)}</div>`)
    .join('');
  listEl.hidden = false;
  listEl.querySelectorAll('.autocomplete-item').forEach((el, i) => {
    el.addEventListener('mousedown', (e) => {
      // mousedown (pas click) : se déclenche avant le blur de l'input, sinon
      // la liste se masque avant que le choix soit pris en compte.
      e.preventDefault();
      onPick(matches[i]);
      listEl.hidden = true;
      listEl.innerHTML = '';
    });
  });
}

export function renderAccessNotes(substation) {
  const group = document.getElementById('accessNotesGroup');
  const text = document.getElementById('accessNotesText');
  const needsPositionReview = substation && (substation.needs_review || substation.lat == null || substation.lon == null);
  if (!substation || (!substation.notes_acces && !needsPositionReview)) {
    group.style.display = 'none';
    return;
  }
  group.style.display = 'block';
  const parts = [];
  if (needsPositionReview) parts.push('<span class="badge review">Position à vérifier</span>');
  if (substation.notes_acces) parts.push(escapeHtml(substation.notes_acces));
  text.innerHTML = parts.join('<br>');
}

// ===== CONTRÔLES =====
const STOPWORDS = new Set([
  'de', 'du', 'des', 'la', 'le', 'les', 'un', 'une', 'et', 'a', 'au', 'aux', 'en', 'sur', 'sous',
  'dans', 'pour', 'avec', 'sans', 'ou', 'est', 'etat', 'absence', 'niveau', 'presence', 'anormal',
  'anormale', 'anormaux', 'general', 'generale',
]);

function normWord(w) {
  return w.length > 3 && w.endsWith('s') ? w.slice(0, -1) : w;
}

function tokenize(str) {
  return (str || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .map(normWord)
    .filter((w) => w.length > 2 && !STOPWORDS.has(w));
}

// Rapproche un contrôle en anomalie des fiches défaut existantes par recoupement
// de mots-clés (label + commentaire technicien vs titre + cause probable de la
// fiche). Approximatif mais évite d'aller chercher manuellement dans l'onglet
// Fiches pendant la ronde.
export function matchFichesForControl(ctrl) {
  const needle = new Set(tokenize(`${ctrl.label} ${ctrl.comment || ''}`));
  if (needle.size === 0) return [];
  const scored = state.fiches
    .map((f) => {
      const hay = tokenize(`${f.title} ${f.cause_probable || ''}`);
      const score = hay.reduce((n, w) => n + (needle.has(w) ? 1 : 0), 0);
      return { f, score };
    })
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score);
  return scored.slice(0, 2).map((x) => x.f);
}

// Rafraîchit uniquement le bloc de suggestions d'un contrôle (appelé à chaque
// frappe dans le commentaire) sans re-render la liste entière — évite de
// perdre le focus du textarea en cours de saisie.
export function updateFicheSuggestions(index) {
  const el = document.querySelector(`[data-suggest-index="${index}"]`);
  if (!el) return;
  const ctrl = state.controls[index];
  el.innerHTML = renderFicheSuggestions(matchFichesForControl(ctrl));
}

function renderFicheSuggestions(fiches) {
  if (!fiches.length) return '';
  return `<div class="fiche-suggest">
    <div class="fiche-suggest-label">${icon('search', 12)} Fiche${fiches.length > 1 ? 's' : ''} proche${fiches.length > 1 ? 's' : ''}</div>
    ${fiches
      .map(
        (f) => `<div class="fiche-suggest-item">
          <strong>${escapeHtml(f.title)}</strong>
          ${f.cause_probable ? `<span>${escapeHtml(f.cause_probable)}</span>` : ''}
          ${f.solution ? `<span class="solution">→ ${escapeHtml(f.solution)}</span>` : ''}
        </div>`
      )
      .join('')}
  </div>`;
}

function buildControlItemHtml(ctrl, i) {
  return `
    <div class="check-item">
      <div class="check-header">${escapeHtml(ctrl.label)}</div>
      <div class="check-buttons">
        <button class="check-btn ok ${ctrl.status === 'ok' ? 'sel' : ''}" data-action="set-status" data-index="${i}" data-status="ok">OK</button>
        <button class="check-btn warning ${ctrl.status === 'warning' ? 'sel' : ''}" data-action="set-status" data-index="${i}" data-status="warning">Dégradé</button>
        <button class="check-btn danger ${ctrl.status === 'danger' ? 'sel' : ''}" data-action="set-status" data-index="${i}" data-status="danger">Défaillant</button>
        <button class="check-btn na ${ctrl.status === 'na' ? 'sel' : ''}" data-action="set-status" data-index="${i}" data-status="na">N/A</button>
      </div>
      ${
        ctrl.status && ctrl.status !== 'ok' && ctrl.status !== 'na'
          ? `<textarea class="check-comment" placeholder="Commentaire..." data-action="set-comment" data-index="${i}">${escapeHtml(ctrl.comment)}</textarea>
             <div data-suggest-index="${i}">${renderFicheSuggestions(matchFichesForControl(ctrl))}</div>
             <div class="photo-row">
               <label class="photo-btn">${icon('camera', 14)} Avant<input type="file" accept="image/*" data-action="set-photo" data-index="${i}"></label>
               ${ctrl.photo ? `<div class="photo-thumb"><img src="${ctrl.photo}"><button class="remove-photo" data-action="remove-photo" data-index="${i}">${icon('xCircle', 11)}</button></div>` : ''}
               <label class="photo-btn">${icon('camera', 14)} Après<input type="file" accept="image/*" data-action="set-photo-apres" data-index="${i}"></label>
               ${ctrl.photoApres ? `<div class="photo-thumb"><img src="${ctrl.photoApres}"><button class="remove-photo" data-action="remove-photo-apres" data-index="${i}">${icon('xCircle', 11)}</button></div>` : ''}
             </div>
             <button class="btn-secondary" style="width:100%; margin-top:8px; ${ctrl.actionCreated ? 'opacity:.5;' : ''}" data-action="create-action-inline" data-index="${i}" ${ctrl.actionCreated ? 'disabled' : ''}>
               ${ctrl.actionCreated ? icon('check', 13) + ' Action corrective créée' : icon('plus', 13) + ' Créer une action corrective pour ce point'}
             </button>`
          : ''
      }
    </div>`;
}

export function renderControls() {
  const list = document.getElementById('controlsList');
  list.innerHTML = state.controls.map((ctrl, i) => buildControlItemHtml(ctrl, i)).join('');
}

// Remonté par Axel : un tap sur OK/Dégradé/Défaillant/N/A "prenait 1-2
// secondes". renderControls() reconstruit TOUTE la liste à chaque tap —
// avec 9-10 points, chacun pouvant embarquer jusqu'à 2 photos en base64,
// cette chaîne HTML peut peser plusieurs Mo à reparser/repeindre en entier
// pour un seul bouton qui change. Remplacer seulement le point concerné
// rend le coût d'un tap indépendant du nombre de photos déjà prises
// ailleurs dans la liste — toujours aussi rapide en fin de ronde qu'au
// premier point.
export function renderControlItem(index) {
  const list = document.getElementById('controlsList');
  const node = list.children[index];
  const ctrl = state.controls[index];
  if (!node || !ctrl) {
    renderControls();
    return;
  }
  const wrapper = document.createElement('div');
  wrapper.innerHTML = buildControlItemHtml(ctrl, index);
  list.replaceChild(wrapper.firstElementChild, node);
}

// ===== STATUT À L'ISSUE =====
const STATUT_ICON = { operationnel: 'check', reserve: 'alertTriangle', arret: 'xCircle' };

export function renderRondeStatut() {
  const el = document.getElementById('rondeStatutChoices');
  el.innerHTML = RONDE_STATUTS.map(
    (s) => `<button class="statut-btn ${state.rondeStatut === s.id ? 'sel ' + s.id : ''}" data-action="set-statut" data-statut="${s.id}">
      ${icon(STATUT_ICON[s.id])} ${escapeHtml(s.label)}
    </button>`
  ).join('');
}

// ===== TYPE D'INTERVENTION (ronde simple / MES chaud/froid / coupure chaud/froid) =====
export function renderRondeType() {
  const el = document.getElementById('rondeTypeChoices');
  el.innerHTML = RONDE_TYPES.map(
    (t) => `<button type="button" class="chip ${state.rondeType === t.id ? 'active' : ''}" data-action="set-ronde-type" data-type="${t.id}">${escapeHtml(t.label)}</button>`
  ).join('');
  renderRondeMeterPhotos();
  document.getElementById('controlsCard').hidden = controlsDefForType(state.rondeType).length === 0;
}

// Photos du compteur (puissance + énergie), demandées uniquement pour les
// mises en service et coupures — pas pour une simple ronde d'inspection.
export function renderRondeMeterPhotos() {
  const group = document.getElementById('rondeMeterPhotosGroup');
  const show = RONDE_TYPES_WITH_METER_PHOTOS.includes(state.rondeType);
  group.hidden = !show;
  if (!show) return;
  const field = (label, value, action) => `
    <label class="photo-btn">${icon('camera', 14)} ${label}<input type="file" accept="image/*" data-action="set-${action}"></label>
    ${value ? `<div class="photo-thumb"><img src="${value}"><button class="remove-photo" data-action="remove-${action}">${icon('xCircle', 11)}</button></div>` : ''}`;
  document.getElementById('rondeMeterPhotos').innerHTML = `
    <div class="photo-row">
      ${field('Puissance', state.rondeMeterPuissance, 'meter-photo-puissance')}
      ${field('Énergie', state.rondeMeterEnergie, 'meter-photo-energie')}
    </div>
    <div class="form-row" style="margin-top:10px;">
      <div class="form-group">
        <label>Volume du compteur (m³)</label>
        <input type="number" inputmode="decimal" step="any" placeholder="0" value="${state.rondeMeterVolumeValue || ''}" data-action="set-meter-volume-valeur">
      </div>
      <div class="form-group">
        <label>Énergie (MWh)</label>
        <input type="number" inputmode="decimal" step="any" placeholder="0" value="${state.rondeMeterEnergieValue || ''}" data-action="set-meter-energie-valeur">
      </div>
    </div>`;
}

// ===== BILAN =====
// Les libellés de CONTROLS_DEF décrivent le bon état attendu (ex. "Absence
// de fuite (raccords, vannes, échangeur, purgeurs)") — bons pour la ronde
// elle-même, mais longs et équivoques une fois affichés comme un problème
// ailleurs (Bilan, Historique, Actions). CONTROL_PROBLEM_LABEL donne le
// libellé court du problème réel ; on y retombe sur le libellé complet
// seulement si l'id est inconnu (sécurité, ne devrait pas arriver).
function controlProblemLabel(c) {
  return CONTROL_PROBLEM_LABEL[c.id] || c.label;
}

export function renderBilan() {
  const content = document.getElementById('bilanContent');
  if (controlsDefForType(state.rondeType).length === 0) {
    content.innerHTML = `<div class="alert neutral">Pas de points de contrôle pour ce type d'intervention.</div>`;
    return;
  }
  const total = state.controls.length;
  const completed = state.controls.filter((c) => c.status).length;
  const ok = state.controls.filter((c) => c.status === 'ok').length;
  const issues = state.controls.filter((c) => c.status === 'warning' || c.status === 'danger');
  const completeness = total ? Math.round((completed / total) * 100) : 0;

  content.innerHTML = `
    <div class="alert ${issues.length ? 'warning' : 'success'}">
      Complétude : ${completeness}% · OK : ${ok}/${total} · Anomalies : ${issues.length}
    </div>
    ${
      issues.length
        ? issues
            .map(
              (i) => `<div class="alert ${i.status === 'danger' ? 'danger' : 'warning'}">
              <strong>${escapeHtml(controlProblemLabel(i))}</strong>${i.comment ? `<br>${escapeHtml(i.comment)}` : ''}
            </div>`
            )
            .join('')
        : ''
    }
  `;
}

function isWithinDays(dateStr, days) {
  if (!dateStr) return false;
  const d = new Date(dateStr);
  if (isNaN(d)) return false;
  const diff = (Date.now() - d.getTime()) / (1000 * 60 * 60 * 24);
  return diff >= 0 && diff <= days;
}

// Sous-stations/rondes/actions dont sont composés les compteurs du bilan :
// tapoter une tuile déplie le détail des éléments comptés, pour ne pas avoir
// à deviner ce qui se cache derrière un simple nombre.
let expandedStatTileKey = null;

export function toggleStatTile(key) {
  expandedStatTileKey = expandedStatTileKey === key ? null : key;
  renderBilanStats();
}

function siteRowsDetail(ids, rondes) {
  const rows = Array.from(ids)
    .map((id) => {
      const rondesForSite = rondes
        .filter((r) => r.substation_id === id)
        .sort((a, b) => `${b.date || ''}${b.heure || ''}`.localeCompare(`${a.date || ''}${a.heure || ''}`));
      const last = rondesForSite[0];
      const substation = state.substations.find((s) => s.id === id);
      return { id, name: substation ? substation.name : null, count: rondesForSite.length, lastDate: last?.date, lastHeure: last?.heure };
    })
    .sort((a, b) => (b.lastDate || '').localeCompare(a.lastDate || ''));
  return rows
    .map(
      (r) => `<div class="item" ${r.name ? `data-action="goto-site-alert" data-id="${r.id}" style="cursor:pointer;"` : ''}>
        <div class="item-title">${escapeHtml(r.name || 'Site supprimé')}</div>
        <div class="item-meta">${r.count} ronde${r.count > 1 ? 's' : ''} · dernière le ${escapeHtml(r.lastDate || '?')}${r.lastHeure ? ` à ${escapeHtml(r.lastHeure)}` : ''}</div>
      </div>`
    )
    .join('');
}

function rondeRowsDetail(rondes) {
  // Mène directement au rapport de CETTE ronde (view-ronde), pas seulement
  // à la fiche du site — chaque ligne représente une ronde précise, pas un
  // groupe. Voir siteRowsDetail() ci-dessus pour le cas groupé par site.
  return rondes
    .slice()
    .sort((a, b) => `${b.date || ''}${b.heure || ''}`.localeCompare(`${a.date || ''}${a.heure || ''}`))
    .map((r) => {
      const substation = state.substations.find((s) => s.id === r.substation_id);
      const statut = r.statut || 'operationnel';
      return `<div class="item" data-action="view-ronde" data-id="${r.id}" style="cursor:pointer;">
        <div class="item-row" style="justify-content:space-between;align-items:center;">
          <div>
            <div class="item-title">${escapeHtml(substation ? substation.name : 'Site supprimé')}</div>
            <div class="item-meta">${escapeHtml(r.date || '')}${r.heure ? ` à ${escapeHtml(r.heure)}` : ''}${r.tech ? ` · ${escapeHtml(r.tech)}` : ''}</div>
          </div>
          ${SITE_STATUT_BADGE[statut] || ''}
        </div>
      </div>`;
    })
    .join('');
}

function actionRowsDetail(actions) {
  return actions
    .slice()
    .sort((a, b) => (b.ts || 0) - (a.ts || 0))
    .map((a) => {
      const substation = state.substations.find((s) => s.id === a.substation_id);
      return `<div class="item" data-action="goto-stat-action" data-id="${a.id}" style="cursor:pointer;">
        <div class="item-title">
          ${a.severity && a.severity !== 'none' ? `<span class="badge ${a.severity === 'danger' ? 'immediat' : 'a_planifier'}">${a.severity === 'danger' ? 'Urgent' : 'À surveiller'}</span> ` : ''}
          ${escapeHtml(a.text)}
        </div>
        <div class="item-meta">${escapeHtml(a.date || '')}${a.tech ? ` · ${escapeHtml(a.tech)}` : ''}${substation ? ` · ${escapeHtml(substation.name)}` : ''}</div>
      </div>`;
    })
    .join('');
}

export function renderBilanStats() {
  const el = document.getElementById('bilanStats');
  const rondesWeek = state.rondes.filter((r) => isWithinDays(r.date, 7));
  const rondesMonth = state.rondes.filter((r) => isWithinDays(r.date, 30));
  const sstWeekIds = new Set(rondesWeek.map((r) => r.substation_id));
  const sstMonthIds = new Set(rondesMonth.map((r) => r.substation_id));
  const openActionsList = state.actions.filter((a) => !a.done);
  const urgentActionsList = openActionsList.filter((a) => a.severity === 'danger');

  const tiles = [
    { key: 'sstWeek', value: sstWeekIds.size, label: 'Sites vus cette semaine', icon: 'building', detail: () => siteRowsDetail(sstWeekIds, rondesWeek) },
    { key: 'rondesWeek', value: rondesWeek.length, label: 'Rondes cette semaine', icon: 'clipboard', detail: () => rondeRowsDetail(rondesWeek) },
    { key: 'sstMonth', value: sstMonthIds.size, label: 'Sites vus ce mois', icon: 'building', detail: () => siteRowsDetail(sstMonthIds, rondesMonth) },
    { key: 'rondesMonth', value: rondesMonth.length, label: 'Rondes ce mois', icon: 'clipboard', detail: () => rondeRowsDetail(rondesMonth) },
    { key: 'openActions', value: openActionsList.length, label: 'Actions en attente', icon: 'wrench', detail: () => actionRowsDetail(openActionsList) },
    { key: 'urgentActions', value: urgentActionsList.length, label: 'Actions urgentes', icon: 'alertTriangle', danger: urgentActionsList.length > 0, detail: () => actionRowsDetail(urgentActionsList) },
  ];

  const activeTile = tiles.find((t) => t.key === expandedStatTileKey);

  el.innerHTML =
    tiles
      .map(
        (t) => `<div class="stat-tile${t.danger ? ' stat-tile-danger' : ''}${activeTile === t ? ' active' : ''}" data-action="toggle-stat-tile" data-key="${t.key}">
        <div class="stat-tile-icon">${icon(t.icon, 16)}</div>
        <div class="value">${t.value}</div>
        <div class="label">${t.label}</div>
      </div>`
      )
      .join('') +
    (activeTile
      ? `<div class="stat-tile-detail">
          <div class="stat-tile-detail-header">${escapeHtml(activeTile.label)}</div>
          ${activeTile.value === 0 ? '<div class="hint">Rien à afficher.</div>' : activeTile.detail()}
        </div>`
      : '');
}

// ===== DIAGNOSTIC IA =====
// Le diagnostic IA reçoit le libellé complet d'un point de contrôle (utile
// pour qu'il comprenne précisément ce qui est vérifié) et le renvoie "tel
// quel" dans sa réponse — on le fait correspondre ici à CONTROLS_DEF pour
// l'afficher en version courte. Si l'IA n'a pas renvoyé le texte à
// l'identique, on retombe simplement sur le texte reçu.
function controlProblemLabelFromText(rawLabel) {
  const match = CONTROLS_DEF.find((c) => c.label === rawLabel);
  return match ? CONTROL_PROBLEM_LABEL[match.id] || rawLabel : rawLabel;
}

export function renderDiagnostic(result) {
  const content = document.getElementById('diagnosticContent');
  if (!result) {
    content.innerHTML = '';
    return;
  }
  const cards = result.diagnostics
    .map(
      (d) => `
    <div class="diag-card">
      <div class="diag-label">
        ${escapeHtml(controlProblemLabelFromText(d.label))}
        <span class="badge ${d.urgence}">${URGENCE_LABEL[d.urgence] || d.urgence}</span>
        ${d.escalade ? '<span class="badge immediat">Escalade</span>' : ''}
      </div>
      <dl>
        <dt>Cause probable</dt><dd>${escapeHtml(d.cause_probable)}</dd>
        <dt>Action</dt><dd>${escapeHtml(d.action_recommandee)}</dd>
      </dl>
    </div>`
    )
    .join('');

  content.innerHTML =
    cards +
    (result.synthese_croisee ? `<div class="alert neutral"><strong>Synthèse croisée</strong><br>${escapeHtml(result.synthese_croisee)}</div>` : '');
}

// ===== FICHES (base de connaissances) =====
// Catégorisation par mots-clés (déduite du contenu, pas de champ en base) —
// sert à parcourir la base comme un catalogue (grille de catégories, puis
// liste au tap), sur le modèle de l'app de référence d'Axel : symptômes/
// composants précis plutôt qu'un seul gros bloc "Hydraulique".
// Mots-clés élargis à partir des vrais textes rencontrés dans les fiches et
// les contrôles de ronde (ENE-64-AFD-530, procédure automate, points MES),
// pour réduire les fiches mal classées dans "Général" faute de correspondance.
const FICHE_CATEGORIES = [
  { key: 'fuites', label: 'Fuites', icon: 'droplet', colorVar: '--cat-hydraulique', softVar: '--cat-hydraulique-soft', keywords: ['fuite', 'fuyard', 'fuyarde', 'joint', 'etancheite', 'raccord', 'purgeur', 'presse-etoupe', 'goutte', 'suintement'] },
  { key: 'pompes', label: 'Pompes', icon: 'gauge', colorVar: '--cat-hydraulique', softVar: '--cat-hydraulique-soft', keywords: ['pompe', 'cavitation', 'roulement', 'amorcage', 'desamorcage', 'bruit', 'vibration'] },
  { key: 'vannes', label: 'Vannes', icon: 'wrench', colorVar: '--cat-hydraulique', softVar: '--cat-hydraulique-soft', keywords: ['vanne', 'grippee', 'grippe', 'manoeuvre', 'graissage', 'actionneur', 'servomoteur'] },
  { key: 'echangeurs', label: 'Échangeurs', icon: 'refresh', colorVar: '--cat-hydraulique', softVar: '--cat-hydraulique-soft', keywords: ['echangeur', 'entartrage', 'performance', 'plaques', 'encrassement'] },
  { key: 'reseau', label: 'Réseau', icon: 'thermometer', colorVar: '--cat-hydraulique', softVar: '--cat-hydraulique-soft', keywords: ['reseau', 'corrosion', 'calorifuge', 'isolation', 'isolant', 'circuit', 'tuyauterie', 'air', 'debit', 'delta', 'purge'] },
  { key: 'electrique', label: 'Électrique / Automate', icon: 'zap', colorVar: '--cat-electrique', softVar: '--cat-electrique-soft', keywords: ['tableau', 'armoire', 'electrique', '24vcc', 'porte', 'automate', 'disjoncteur', 'micrologix', 'chargement', 'parametrage', 'cas_poste', 'ccw', 'surchauffe'] },
  { key: 'instrumentation', label: 'Instrumentation / Compteurs', icon: 'barChart', colorVar: '--cat-instrumentation', softVar: '--cat-instrumentation-soft', keywords: ['sonde', 'capteur', 'compteur', 'modbus', 'jbus', 'communication', 'pression', 'index', 'kamstrup', 'itron'] },
  { key: 'regulation', label: 'Régulation / GTC', icon: 'monitor', colorVar: '--cat-regulation', softVar: '--cat-regulation-soft', keywords: ['regulation', 'pid', 'consigne', 'oscillation', 'instable', 'gtc', 'temperature', 'loi d\'eau'] },
  { key: 'securite', label: 'Sécurité', icon: 'alertTriangle', colorVar: '--danger', softVar: '--danger-soft', keywords: ['securite', 'pressostat', 'thermostat', 'alarme', 'repli', 'epi', 'consignation'] },
  { key: 'general', label: 'Général', icon: 'building', colorVar: '--text-muted', softVar: '--neutral-soft', keywords: ['proprete', 'local', 'acces'] },
];
const FICHE_CATEGORY_BY_KEY = Object.fromEntries(FICHE_CATEGORIES.map((c) => [c.key, c]));

function classifyFiche(f) {
  const tokens = tokenize(`${f.title} ${f.cause_probable || ''}`);
  let best = null;
  let bestScore = 0;
  FICHE_CATEGORIES.forEach((cat) => {
    const score = tokens.reduce((n, w) => n + (cat.keywords.includes(w) ? 1 : 0), 0);
    if (score > bestScore) {
      bestScore = score;
      best = cat;
    }
  });
  return best ? best.key : 'general';
}

// Repliées par défaut : on ne garde que ce que le technicien a explicitement
// ouvert, pour que la liste reste un repérage visuel rapide (icône + couleur
// + titre) plutôt qu'un mur de texte à faire défiler.
const expandedFicheIds = new Set();

export function toggleFicheExpanded(id) {
  if (expandedFicheIds.has(id)) expandedFicheIds.delete(id);
  else expandedFicheIds.add(id);
}

// Niveau du catalogue actuellement affiché : null = grille des catégories,
// 'toutes' = liste complète, ou une clé de FICHE_CATEGORIES = liste filtrée.
let ficheCatalogView = null;

export function openFicheCategory(key) {
  ficheCatalogView = key;
}

export function backToFicheCatalog() {
  ficheCatalogView = null;
}

export function getFicheCatalogView() {
  return ficheCatalogView;
}

export function getFicheById(id) {
  return state.fiches.find((f) => f.id === id) || null;
}

// Une seule photo (pas une liste comme pour une fiche) : la preuve de
// clôture d'une action, voir openCloseActionModal() dans app.js.
export function renderCloseActionPhoto(url) {
  const row = document.getElementById('closeActionPhotoRow');
  const addLabel = row.querySelector('.photo-btn');
  row.querySelectorAll('.photo-thumb').forEach((el) => el.remove());
  if (!url) return;
  const thumb = document.createElement('div');
  thumb.className = 'photo-thumb';
  thumb.innerHTML = `<img src="${url}"><button class="remove-photo" data-action="remove-close-action-photo">${icon('xCircle', 11)}</button>`;
  row.insertBefore(thumb, addLabel);
}

export function renderFicheFormPhotos(photos) {
  const row = document.getElementById('ficheFormPhotoRow');
  const addLabel = row.querySelector('label');
  row.querySelectorAll('.photo-thumb').forEach((el) => el.remove());
  photos.forEach((p) => {
    const thumb = document.createElement('div');
    thumb.className = 'photo-thumb';
    thumb.innerHTML = `<img src="${p.url}"><button class="remove-photo" data-action="remove-fiche-form-photo" data-photo-id="${p.id}">${icon('xCircle', 11)}</button>`;
    row.insertBefore(thumb, addLabel);
  });
}

function truncate(str, n) {
  if (!str) return '';
  return str.length > n ? `${str.slice(0, n).trim()}…` : str;
}

const URGENCE_BADGE_CLASS = { immediat: 'immediat', a_planifier: 'a_planifier', a_surveiller: 'a_surveiller' };

function renderProcedureSteps(text) {
  const steps = text.split(/\n+/).map((s) => s.trim()).filter(Boolean);
  if (steps.length === 0) return '';
  return `<ol class="fiche-procedure">${steps.map((s) => `<li>${escapeHtml(s)}</li>`).join('')}</ol>`;
}

function renderFicheTile(f, autoExpand) {
  const cat = FICHE_CATEGORY_BY_KEY[classifyFiche(f)];
  const isExpanded = autoExpand || expandedFicheIds.has(f.id);
  const preview = truncate(f.symptomes || f.cause_probable || f.solution || '', 78);
  return `
    <div class="fiche-tile ${isExpanded ? 'expanded' : ''}" style="--cat-color:var(${cat.colorVar});--cat-soft:var(${cat.softVar});" data-action="toggle-fiche" data-id="${f.id}">
      <div class="fiche-tile-row">
        <div class="fiche-tile-icon">${icon(cat.icon, 17)}</div>
        <div class="fiche-tile-body">
          <div class="fiche-tile-title">
            ${escapeHtml(f.title)}
            ${!f.is_reference ? '<span class="badge a_surveiller">Perso</span>' : ''}
            ${f.urgence && URGENCE_BADGE_CLASS[f.urgence] ? `<span class="badge ${URGENCE_BADGE_CLASS[f.urgence]}">${escapeHtml(URGENCE_LABEL[f.urgence] || f.urgence)}</span>` : ''}
          </div>
          ${preview && !isExpanded ? `<div class="fiche-tile-preview">${escapeHtml(preview)}</div>` : ''}
        </div>
        <div class="fiche-tile-chevron">${icon('chevronDown', 16)}</div>
      </div>
      ${
        isExpanded
          ? `<div class="fiche-tile-detail">
              ${f.symptomes ? `<div class="fiche-block"><div class="fiche-block-label">${icon('search', 13)} Symptômes / signes observés</div><p>${escapeHtml(f.symptomes)}</p></div>` : ''}
              ${f.cause_probable ? `<div class="fiche-block"><div class="fiche-block-label">${icon('alertTriangle', 13)} Cause probable</div><p>${escapeHtml(f.cause_probable)}</p></div>` : ''}
              ${
                f.procedure_intervention
                  ? `<div class="fiche-block"><div class="fiche-block-label">${icon('clipboard', 13)} Procédure d'intervention</div>${renderProcedureSteps(f.procedure_intervention)}</div>`
                  : ''
              }
              ${f.securite ? `<div class="fiche-safety">${icon('alertTriangle', 15)} <div><strong>Sécurité / précautions</strong><p>${escapeHtml(f.securite)}</p></div></div>` : ''}
              ${
                f.outillage || f.pieces_rechange
                  ? `<div class="fiche-block-row">
                      ${f.outillage ? `<div class="fiche-block"><div class="fiche-block-label">${icon('wrench', 13)} Outillage</div><p>${escapeHtml(f.outillage)}</p></div>` : ''}
                      ${f.pieces_rechange ? `<div class="fiche-block"><div class="fiche-block-label">${icon('gauge', 13)} Pièces de rechange</div><p>${escapeHtml(f.pieces_rechange)}</p></div>` : ''}
                    </div>`
                  : ''
              }
              ${f.solution ? `<div class="fiche-block"><div class="fiche-block-label">${icon('check', 13)} Solution / résumé</div><p>${escapeHtml(f.solution)}</p></div>` : ''}
              ${
                (f.photos || []).length
                  ? `<div class="photo-row">${f.photos.map((p) => `<div class="photo-thumb"><img src="${p.url}"></div>`).join('')}</div>`
                  : ''
              }
              <div class="item-actions">
                ${isOwned(f) ? `<button class="btn-ghost" data-action="edit-fiche" data-id="${f.id}">Modifier</button>` : `<span class="hint">Créée par ${escapeHtml(f.tech || 'un autre technicien')} — seul l'auteur peut la modifier</span>`}
                ${!f.is_reference && isOwned(f) ? `<button class="btn-ghost" data-action="delete-fiche" data-id="${f.id}">Supprimer</button>` : ''}
              </div>
            </div>`
          : ''
      }
    </div>`;
}

function renderFicheCatalogGrid() {
  const present = FICHE_CATEGORIES.filter((cat) => state.fiches.some((f) => classifyFiche(f) === cat.key));
  const allTile = `
    <div class="fiche-cat-tile fiche-cat-all" data-action="open-fiche-category" data-category="toutes">
      <div class="fc-icon">${icon('search', 26)}</div>
      <div class="fc-label">Toutes les fiches</div>
      <div class="fc-count">${state.fiches.length} fiche${state.fiches.length > 1 ? 's' : ''}</div>
    </div>`;
  const catTiles = present
    .map((cat) => {
      const count = state.fiches.filter((f) => classifyFiche(f) === cat.key).length;
      return `
    <div class="fiche-cat-tile" style="--cat-color:var(${cat.colorVar});" data-action="open-fiche-category" data-category="${cat.key}">
      <div class="fc-icon">${icon(cat.icon, 26)}</div>
      <div class="fc-label">${escapeHtml(cat.label)}</div>
      <div class="fc-count">${count} fiche${count > 1 ? 's' : ''}</div>
    </div>`;
    })
    .join('');
  return `${allTile}<div class="fiche-cat-grid">${catTiles}</div>`;
}

export function renderFiches(searchTerm = '') {
  const list = document.getElementById('fichesList');
  const needle = searchTerm.trim().toLowerCase();

  if (!needle && !ficheCatalogView) {
    // Niveau 1 : grille du catalogue, sans lire le contenu d'aucune fiche.
    list.innerHTML = renderFicheCatalogGrid();
    return;
  }

  const filtered = state.fiches.filter((f) => {
    if (state.pendingDeleteIds.has(f.id)) return false;
    if (!needle && ficheCatalogView && ficheCatalogView !== 'toutes' && classifyFiche(f) !== ficheCatalogView) return false;
    if (!needle) return true;
    return (
      f.title.toLowerCase().includes(needle) ||
      (f.cause_probable || '').toLowerCase().includes(needle) ||
      (f.solution || '').toLowerCase().includes(needle)
    );
  });

  const backBar = `<button class="site-back" data-action="back-to-fiche-catalog">${icon('arrowLeft', 14)} Retour au catalogue</button>`;

  if (filtered.length === 0) {
    list.innerHTML = backBar + `<div class="empty-state">${icon('clipboard', 32)}<p>Aucune fiche</p></div>`;
    return;
  }

  // Une recherche/filtre qui ne laisse qu'une poignée de résultats : autant
  // les montrer dépliés directement plutôt que d'imposer un tap de plus.
  const autoExpand = filtered.length <= 3;
  list.innerHTML = backBar + filtered.map((f) => renderFicheTile(f, autoExpand)).join('');
}

// ===== CONFLITS DE FICHES (édition simultanée par deux techniciens) =====
// Champs texte comparés un par un lors d'une fusion. Les photos sont
// gérées à part (fusionnées automatiquement, pas de choix à faire — voir
// resolveFicheConflictMerge dans app.js).
export const FICHE_CONFLICT_FIELDS = [
  { field: 'title', label: 'Titre' },
  { field: 'urgence', label: 'Urgence' },
  { field: 'symptomes', label: 'Symptômes' },
  { field: 'cause_probable', label: 'Cause probable' },
  { field: 'procedure_intervention', label: "Procédure d'intervention" },
  { field: 'securite', label: 'Sécurité' },
  { field: 'outillage', label: 'Outillage' },
  { field: 'pieces_rechange', label: 'Pièces de rechange' },
  { field: 'solution', label: 'Solution' },
  { field: 'notes', label: 'Notes' },
];

let openConflictId = null;

export function openFicheConflict(id) {
  openConflictId = id;
  renderFicheConflicts();
}

export function closeFicheConflict() {
  openConflictId = null;
  renderFicheConflicts();
}

export function getOpenFicheConflict() {
  return state.ficheConflicts.find((c) => c.id === openConflictId) || null;
}

export function renderFicheConflicts() {
  const el = document.getElementById('ficheConflicts');
  if (!el) return;
  const conflicts = state.ficheConflicts;
  const badge = document.getElementById('fichesTabBadge');
  if (badge) badge.hidden = conflicts.length === 0;
  if (conflicts.length === 0) {
    el.innerHTML = '';
    return;
  }

  const open = conflicts.find((c) => c.id === openConflictId);
  if (open) {
    el.innerHTML = renderFicheConflictForm(open);
    return;
  }

  el.innerHTML = `
    <div class="card" style="border-left:4px solid var(--danger);">
      <div class="card-header">${icon('alertTriangle', 14)} ${conflicts.length} conflit${conflicts.length > 1 ? 's' : ''} de fiche à résoudre</div>
      <div class="card-body">
        ${conflicts
          .map(
            (c) => `
          <div class="item">
            <div class="item-title">${escapeHtml(c.serverFiche.title)}</div>
            <div class="item-meta">Modifiée par ${escapeHtml(c.serverFiche.tech || 'un collègue')} pendant que tu la modifiais</div>
            <div class="item-actions"><button class="btn-secondary" data-action="open-fiche-conflict" data-id="${c.id}">Comparer et fusionner</button></div>
          </div>`
          )
          .join('')}
      </div>
    </div>`;
}

function conflictFieldChoice(conflictId, field, label, localVal, serverVal, theirName) {
  const local = (localVal || '').trim();
  const server = (serverVal || '').trim();
  if (local === server) return ''; // rien à choisir, les deux versions sont identiques sur ce champ
  return `
    <div class="conflict-field">
      <div class="conflict-field-label">${escapeHtml(label)}</div>
      <label class="conflict-choice">
        <input type="radio" name="conflict-${conflictId}-${field}" value="local" checked>
        <div class="conflict-value"><span class="conflict-tag mine">Ta version</span>${local ? escapeHtml(local) : '<em>(vide)</em>'}</div>
      </label>
      <label class="conflict-choice">
        <input type="radio" name="conflict-${conflictId}-${field}" value="server">
        <div class="conflict-value"><span class="conflict-tag theirs">${escapeHtml(theirName)}</span>${server ? escapeHtml(server) : '<em>(vide)</em>'}</div>
      </label>
    </div>`;
}

function renderFicheConflictForm(conflict) {
  const { id, localFiche, serverFiche } = conflict;
  const theirName = serverFiche.tech || 'Version du collègue';
  const fieldsHtml = FICHE_CONFLICT_FIELDS.map((f) => conflictFieldChoice(id, f.field, f.label, localFiche[f.field], serverFiche[f.field], theirName)).join('');
  const hasFieldDiffs = fieldsHtml.trim().length > 0;

  const localPhotos = localFiche.photos || [];
  const serverPhotos = serverFiche.photos || [];
  const newLocalPhotos = localPhotos.filter((p) => !serverPhotos.some((sp) => sp.id === p.id));

  return `
    <div class="card" style="border-left:4px solid var(--danger);">
      <div class="card-header">${icon('alertTriangle', 14)} Conflit — ${escapeHtml(serverFiche.title)}</div>
      <div class="card-body">
        <p class="hint">${escapeHtml(serverFiche.tech || 'Un collègue')} a modifié cette fiche pendant que tu la modifiais. Choisis quoi garder pour chaque champ différent, puis valide.</p>
        ${hasFieldDiffs ? fieldsHtml : `<p class="hint"><em>Aucun champ texte en conflit — seules les photos diffèrent peut-être.</em></p>`}
        ${
          newLocalPhotos.length > 0
            ? `<div class="conflict-field"><div class="conflict-field-label">Photos</div><p class="hint">${newLocalPhotos.length} photo${newLocalPhotos.length > 1 ? 's' : ''} que tu as ajoutée${newLocalPhotos.length > 1 ? 's' : ''} seront conservée${newLocalPhotos.length > 1 ? 's' : ''} en plus de celles de ${escapeHtml(serverFiche.tech || 'ton collègue')} — rien n'est perdu.</p></div>`
            : ''
        }
        <div class="btn-row">
          <button class="btn" data-action="confirm-fiche-conflict" data-id="${id}">Valider la fusion</button>
          <button class="btn-secondary" data-action="close-fiche-conflict">Retour à la liste</button>
        </div>
      </div>
    </div>`;
}

// ===== AGENDA D'ÉQUIPE (Google Calendar, page Actions) =====
export function renderTeamCalendar() {
  const el = document.getElementById('teamCalendar');
  if (!el) return;
  const data = state.teamCalendar;
  if (!data) {
    el.innerHTML = '';
    return;
  }
  const header = `<div class="card-header">${icon('calendar', 15)} Agenda de l'équipe</div>`;
  if (!data.configured) {
    el.innerHTML = `<div class="card">${header}<div class="card-body"><div class="item-meta">Pas encore activé — il faut configurer le lien de l'agenda partagé côté serveur.</div></div></div>`;
    return;
  }
  if (!data.events || data.events.length === 0) {
    el.innerHTML = `<div class="card">${header}<div class="card-body"><div class="item-meta">Aucun événement à venir</div></div></div>`;
    return;
  }
  el.innerHTML = `<div class="card">${header}<div class="card-body">${data.events.slice(0, 10).map(renderTeamCalendarEvent).join('')}</div></div>`;
}

function renderTeamCalendarEvent(ev) {
  const start = new Date(ev.start);
  const dateLabel = start.toLocaleDateString('fr-FR', { weekday: 'short', day: 'numeric', month: 'short' });
  const timeLabel = ev.allDay ? 'Toute la journée' : start.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });
  return `
    <div class="item" style="margin-bottom:6px;">
      <div class="item-title">${escapeHtml(ev.title)}</div>
      <div class="item-meta">${dateLabel} · ${timeLabel}${ev.location ? ` · ${escapeHtml(ev.location)}` : ''}</div>
    </div>`;
}

// ===== ACTIONS =====
const SEVERITY_ORDER = { danger: 0, warning: 1, none: 2 };
let expandedActionId = null;
// 'ouvertes' (défaut : tout ce qui reste à traiter) | 'danger' | 'warning' | 'done'.
// Avant cette refonte, les actions traitées restaient mélangées en bas de la
// liste des actions à faire — ce qui rendait la page difficile à lire d'un
// coup d'œil. Les tuiles de résumé (Urgentes/À surveiller/Traitées) servent
// maintenant aussi de filtres cliquables : la vue par défaut ne montre que ce
// qui reste à faire, et retaper une tuile déjà active y revient.
let actionsFilter = 'ouvertes';

export function setActionsFilter(filter) {
  actionsFilter = actionsFilter === filter ? 'ouvertes' : filter;
  renderActions();
}

export function toggleActionDetail(id) {
  expandedActionId = expandedActionId === id ? null : id;
  renderActions();
}

// Ouvre directement le détail d'une action donnée (au lieu de le basculer) —
// utilisé quand on saute vers une action depuis ailleurs (ex. détail d'une
// tuile de stat du Bilan), où l'on veut toujours l'afficher, pas l'inverser.
export function expandAction(id) {
  expandedActionId = id;
  renderActions();
}

// Bandeau compact de 3 chiffres (au lieu d'un donut) : lisible en un coup
// d'œil sans manger d'espace vertical avant la liste elle-même, qui est ce
// qu'on vient consulter sur cette page.
export function renderActionsSummary() {
  const el = document.getElementById('actionsSummary');
  if (!el) return;

  if (state.actions.length === 0) {
    el.innerHTML = '';
    return;
  }

  const open = state.actions.filter((a) => !a.done);
  const danger = open.filter((a) => a.severity === 'danger').length;
  const warning = open.filter((a) => a.severity === 'warning').length;
  const done = state.actions.filter((a) => a.done).length;

  el.innerHTML = `
    <div class="action-stats">
      <button type="button" class="action-stat-chip danger ${actionsFilter === 'danger' ? 'active' : ''}" data-action="filter-actions" data-filter="danger"><span class="count">${danger}</span><span class="label">Urgentes</span></button>
      <button type="button" class="action-stat-chip warning ${actionsFilter === 'warning' ? 'active' : ''}" data-action="filter-actions" data-filter="warning"><span class="count">${warning}</span><span class="label">À surveiller</span></button>
      <button type="button" class="action-stat-chip done ${actionsFilter === 'done' ? 'active' : ''}" data-action="filter-actions" data-filter="done"><span class="count">${done}</span><span class="label">Traitées</span></button>
    </div>`;
  el.querySelectorAll('.action-stat-chip .count').forEach(animateCountUp);
}

export function renderActions() {
  renderActionsSummary();
  const list = document.getElementById('actionsList');
  if (state.actions.length === 0) {
    list.innerHTML = `<div class="empty-state">${icon('check', 32)}<p>Aucune action</p></div>`;
    return;
  }

  let filtered = state.actions.filter((a) => !state.pendingDeleteIds.has(a.id));
  if (actionsFilter === 'done') filtered = filtered.filter((a) => a.done);
  else if (actionsFilter === 'danger' || actionsFilter === 'warning') filtered = filtered.filter((a) => !a.done && a.severity === actionsFilter);
  else filtered = filtered.filter((a) => !a.done);

  const needle = (document.getElementById('actionsSearch')?.value || '').trim().toLowerCase();
  if (needle) {
    filtered = filtered.filter((a) => {
      const substation = state.substations.find((s) => s.id === a.substation_id);
      return a.text.toLowerCase().includes(needle) || (substation?.name || '').toLowerCase().includes(needle) || (a.tech || '').toLowerCase().includes(needle);
    });
  }

  if (filtered.length === 0) {
    const msg = needle
      ? 'Aucune action ne correspond à la recherche'
      : actionsFilter === 'done'
        ? 'Aucune action traitée'
        : actionsFilter === 'danger'
          ? 'Aucune action urgente'
          : actionsFilter === 'warning'
            ? 'Aucune action à surveiller'
            : 'Aucune action à traiter — tout est à jour';
    list.innerHTML = `<div class="empty-state">${icon('check', 32)}<p>${msg}</p></div>`;
    return;
  }

  const sorted = filtered.sort((a, b) => {
    const sevDiff = (SEVERITY_ORDER[a.severity] ?? 2) - (SEVERITY_ORDER[b.severity] ?? 2);
    if (sevDiff !== 0) return sevDiff;
    return (b.ts || 0) - (a.ts || 0);
  });

  list.innerHTML = sorted.map((a) => renderActionItem(a)).join('');
}

// L'id d'une action créée depuis une anomalie de ronde embarque l'id du
// contrôle en cause (voir buildAnomalyActionText côté app.js :
// `ACTION_${Date.now()}_${c.id}`) — on le retrouve ici pour afficher un
// libellé de PROBLÈME clair ("Fuite") plutôt que le texte libre, et ça
// fonctionne même pour des actions déjà créées avant ce dictionnaire
// puisque l'id, lui, n'a pas changé. Une action ajoutée à la main
// (`ACTION_${Date.now()}`, sans 3e segment) ne matche jamais.
export function controlIdFromActionId(actionId) {
  if (typeof actionId !== 'string') return null;
  const parts = actionId.split('_');
  return parts.length >= 3 ? parts[parts.length - 1] : null;
}

function renderActionItem(a) {
  const expanded = expandedActionId === a.id;
  const substation = state.substations.find((s) => s.id === a.substation_id);
  const sevClass = a.done ? 'sev-done' : a.severity === 'danger' ? 'sev-danger' : a.severity === 'warning' ? 'sev-warning' : '';
  const problem = a.source === 'ronde' ? CONTROL_PROBLEM_LABEL[controlIdFromActionId(a.id)] : null;
  return `
    <div class="item action-item ${sevClass}" data-action="toggle-action-detail" data-id="${a.id}" style="cursor:pointer;">
      <div class="item-row">
        <input type="checkbox" ${a.done ? 'checked' : ''} data-action="toggle-action" data-id="${a.id}">
        <div style="flex:1; ${a.done ? 'opacity:.55;' : ''}">
          <div class="action-headline">
            ${a.severity && a.severity !== 'none' ? `<span class="badge ${a.severity === 'danger' ? 'immediat' : 'a_planifier'}">${a.severity === 'danger' ? icon('alertTriangle', 10) : ''}${a.severity === 'danger' ? 'Urgent' : 'À surveiller'}</span>` : ''}
            ${problem ? `<span class="problem-tag">${escapeHtml(problem)}</span>` : ''}
          </div>
          <div class="item-title" style="${a.done ? 'text-decoration:line-through;' : ''}">${escapeHtml(a.text)}</div>
          <div class="item-meta">${escapeHtml(a.date || '')}${a.tech ? ` · ${escapeHtml(a.tech)}` : ''}</div>
          ${substation || syncPendingMark('action', a.id) ? `<div>${substation ? `<span class="site-pill">${icon('mapPin', 11)}${escapeHtml(substation.name)}</span>` : ''}${syncPendingMark('action', a.id)}</div>` : ''}
          ${
            expanded
              ? `<div style="margin-top:8px;padding-top:8px;border-top:1px solid var(--border);">
                  <div class="item-meta">${a.source === 'ronde' ? 'Créée automatiquement depuis une anomalie de ronde' : 'Ajoutée manuellement'}</div>
                  ${a.photo ? `<img src="${a.photo}" style="max-width:100%;border-radius:8px;margin-top:8px;display:block;">` : ''}
                  ${
                    a.done && (a.closedPhoto || a.closedComment)
                      ? `<div class="alert success" style="margin-top:10px;display:block;">
                          <strong>${icon('check', 12)} Preuve de clôture</strong>
                          ${a.closedBy || a.closedAt ? `<div class="item-meta" style="margin-top:2px;">${escapeHtml(a.closedBy || '')}${a.closedBy && a.closedAt ? ' · ' : ''}${escapeHtml(a.closedAt || '')}</div>` : ''}
                          ${a.closedComment ? `<div style="margin-top:6px;">${escapeHtml(a.closedComment)}</div>` : ''}
                          ${a.closedPhoto ? `<img src="${a.closedPhoto}" style="max-width:100%;border-radius:8px;margin-top:8px;display:block;">` : ''}
                        </div>`
                      : ''
                  }
                  ${substation ? `<button class="btn-secondary" data-action="goto-action-site" data-site-id="${substation.id}" style="width:100%;margin-top:10px;">Voir la fiche du site</button>` : ''}
                  <button class="btn-secondary" data-action="share-action" data-id="${a.id}" style="width:100%;margin-top:8px;" type="button">${icon('upload', 14)} Partager</button>
                </div>`
              : a.photo
                ? `<div class="photo-row"><div class="photo-thumb"><img src="${a.photo}"></div></div>`
                : ''
          }
        </div>
        ${isOwned(a) ? `<button class="btn-ghost" data-action="delete-action" data-id="${a.id}">✕</button>` : ''}
      </div>
    </div>`;
}

// ===== MES : identification du poste =====
export function renderMesCasPosteSelect() {
  const select = document.getElementById('mesCasPoste');
  select.innerHTML =
    '<option value="">Choisir...</option>' +
    CAS_POSTE_TYPES.map((c) => `<option value="${c.cas}" ${state.mesPoste.cas_poste == c.cas ? 'selected' : ''}>Cas ${c.cas} — ${escapeHtml(c.code)} : ${escapeHtml(c.designation)}</option>`).join('');
}

const TYPE_COMPTEUR_LABEL = { kamstrup: 'Kamstrup', itron: 'Itron' };

export function renderMesEchangeurs() {
  const list = document.getElementById('mesEchangeursList');
  list.innerHTML = state.mesPoste.echangeurs
    .map(
      (e, i) => `
    <div class="card echangeur-card">
      <div class="card-header">Échangeur ${i + 1}</div>
      <div class="card-body">
        <div class="form-row">
          <div class="form-group">
            <label>Type de boucle</label>
            <select data-action="set-echangeur" data-field="type_boucle" data-index="${i}">
              <option value="chaude" ${e.type_boucle === 'chaude' ? 'selected' : ''}>🔥 Eau chaude</option>
              <option value="glacee" ${e.type_boucle === 'glacee' ? 'selected' : ''}>❄️ Eau glacée</option>
            </select>
          </div>
          <div class="form-group">
            <label>N° contrat</label>
            <input type="text" data-action="set-echangeur" data-field="n_contrat" data-index="${i}" value="${escapeHtml(e.n_contrat)}" placeholder="ex. 4C012750">
          </div>
        </div>
        <div class="form-row">
          <div class="form-group">
            <label>N° installation</label>
            <input type="text" data-action="set-echangeur" data-field="n_installation" data-index="${i}" value="${escapeHtml(e.n_installation)}">
          </div>
          <div class="form-group">
            <label>N° client</label>
            <input type="text" data-action="set-echangeur" data-field="n_client" data-index="${i}" value="${escapeHtml(e.n_client)}">
          </div>
        </div>
        <div class="form-row">
          <div class="form-group">
            <label>Débit nominal (m³/h)</label>
            <input type="number" step="0.1" data-action="set-echangeur" data-field="debit_nominal" data-index="${i}" value="${escapeHtml(e.debit_nominal)}">
          </div>
          <div class="form-group">
            <label>Puissance nominale (kW)</label>
            <input type="number" step="0.1" data-action="set-echangeur" data-field="puissance_nominale" data-index="${i}" value="${escapeHtml(e.puissance_nominale)}">
          </div>
        </div>
        <div class="form-row">
          <div class="form-group">
            <label>T° aller nominale (°C)</label>
            <input type="number" step="0.1" data-action="set-echangeur" data-field="t_aller_nominale" data-index="${i}" value="${escapeHtml(e.t_aller_nominale)}">
          </div>
          <div class="form-group">
            <label>T° retour nominale (°C)</label>
            <input type="number" step="0.1" data-action="set-echangeur" data-field="t_retour_nominale" data-index="${i}" value="${escapeHtml(e.t_retour_nominale)}">
          </div>
        </div>
        <div class="form-row">
          <div class="form-group">
            <label>Adresse compteur (Modbus)</label>
            <input type="text" data-action="set-echangeur" data-field="adresse_compteur" data-index="${i}" value="${escapeHtml(e.adresse_compteur)}">
          </div>
          <div class="form-group">
            <label>Type compteur</label>
            <select data-action="set-echangeur" data-field="type_compteur" data-index="${i}">
              <option value="kamstrup" ${e.type_compteur === 'kamstrup' ? 'selected' : ''}>${TYPE_COMPTEUR_LABEL.kamstrup}</option>
              <option value="itron" ${e.type_compteur === 'itron' ? 'selected' : ''}>${TYPE_COMPTEUR_LABEL.itron}</option>
            </select>
          </div>
        </div>
      </div>
    </div>`
    )
    .join('');
}

export function renderMesNominalRecap() {
  const el = document.getElementById('mesNominalRecap');
  if (!el) return;
  const multi = state.mesPoste.echangeurs.length > 1;
  const rows = state.mesPoste.echangeurs.flatMap((e, i) => {
    const prefix = multi ? `Éch. ${i + 1} — ` : '';
    const fields = [
      ['debit_nominal', 'Débit nominal', 'm³/h'],
      ['puissance_nominale', 'Puissance nominale', 'kW'],
      ['t_aller_nominale', 'T° aller nominale', '°C'],
      ['t_retour_nominale', 'T° retour nominale', '°C'],
    ];
    return fields
      .filter(([field]) => e[field] !== '' && e[field] !== null && e[field] !== undefined)
      .map(([field, label, unit]) => `<div class="row"><span>${prefix}${label}</span><span class="val">${escapeHtml(e[field])} ${unit}</span></div>`);
  });
  if (!rows.length) {
    el.innerHTML = '';
    return;
  }
  el.innerHTML = `<div class="card"><div class="card-header">${icon('gauge', 12)} Valeurs nominales de référence</div><div class="card-body nominal-recap">${rows.join('')}</div></div>`;
}

// Compare la valeur mesurée d'un point MES au paramètre nominal correspondant
// de l'échangeur (uniquement quand le poste n'a qu'un seul échangeur — au-delà
// l'affectation mesure/échangeur est ambiguë sur la checklist actuelle).
const POINT_NOMINAL_MAP = {
  'p6-5': { field: 'puissance_nominale', unit: 'kW' },
  'p4-5': { field: 'debit_nominal', unit: 'm³/h' },
};

function computeDeviationHint(index) {
  const point = state.mesChecks[index];
  const map = point && POINT_NOMINAL_MAP[point.id];
  if (!map || state.mesPoste.echangeurs.length !== 1) return '';
  const nominal = Number(state.mesPoste.echangeurs[0][map.field]);
  const mesure = Number(point.valeur);
  if (!nominal || point.valeur === '' || isNaN(mesure)) return '';
  const dev = ((mesure - nominal) / nominal) * 100;
  const cls = Math.abs(dev) > 10 ? 'warn' : 'ok';
  const sign = dev > 0 ? '+' : '';
  return `<span class="deviation-hint ${cls}">${sign}${dev.toFixed(1)}% vs nominal (${nominal} ${map.unit})</span>`;
}

export function updateDeviationHint(index) {
  const el = document.querySelector(`[data-hint-index="${index}"]`);
  if (el) el.innerHTML = computeDeviationHint(index);
}

export function refreshAllDeviationHints() {
  state.mesChecks.forEach((c, i) => {
    if (POINT_NOMINAL_MAP[c.id]) updateDeviationHint(i);
  });
}

export function renderMesProgress() {
  const total = state.mesChecks.length;
  const done = state.mesChecks.filter((c) => c.status).length;
  document.getElementById('mesProgressLabel').textContent = `${done}/${total} points`;
  document.getElementById('mesProgressFill').style.width = total ? `${Math.round((done / total) * 100)}%` : '0%';
}

function buildMesCheckItemHtml(p) {
  return `
    <div class="check-item" data-point-index="${p.i}">
      <div class="check-header">${escapeHtml(p.label)}</div>
      <div class="check-buttons">
        <button class="check-btn ok ${p.status === 'ok' ? 'sel' : ''}" data-action="set-mes-status" data-index="${p.i}" data-status="ok">OK</button>
        <button class="check-btn danger ${p.status === 'nok' ? 'sel' : ''}" data-action="set-mes-status" data-index="${p.i}" data-status="nok">NOK</button>
        <button class="check-btn na ${p.status === 'na' ? 'sel' : ''}" data-action="set-mes-status" data-index="${p.i}" data-status="na">N/A</button>
      </div>
      <input type="text" class="check-comment value-mono" style="margin-top:8px;" placeholder="Valeur relevée..." data-action="set-mes-value" data-index="${p.i}" value="${escapeHtml(p.valeur)}">
      <div data-hint-index="${p.i}">${computeDeviationHint(p.i)}</div>
      <textarea class="check-comment" placeholder="Commentaire..." data-action="set-mes-comment" data-index="${p.i}">${escapeHtml(p.commentaire)}</textarea>
    </div>`;
}

function mesPhaseBadgeHtml(points) {
  const total = points.length;
  const done = points.filter((p) => p.status).length;
  const nok = points.filter((p) => p.status === 'nok').length;
  const style = nok
    ? 'background:var(--danger-soft);color:var(--danger);'
    : done === total
      ? 'background:var(--success-soft);color:var(--success);'
      : '';
  return `<span class="card-header-count" style="${style}">${done}/${total}${nok ? ` · ${nok} NOK` : ''}</span>`;
}

// Ordre stable des phases, dérivé de state.mesChecks (donc de MES_POINTS_DEF)
// plutôt que de l'ordre de rendu courant : permet à renderMesCheckItem() de
// retrouver la bonne pastille de progression sans avoir à reconstruire toute
// la liste des phases à chaque tap.
function mesCategoryIndex(category) {
  const categories = [...new Set(state.mesChecks.map((c) => c.category))];
  return categories.indexOf(category);
}

// 41 points répartis sur 8 phases : tous dépliés en même temps rendait cet
// onglet écrasant à faire défiler (même retour "galère" qu'Axel avait fait
// sur Bilan/Historique, voir le commentaire sur details.card dans style.css).
// Phases repliées par défaut, avec une pastille de progression (X/Y, NOK en
// rouge) pour voir l'avancement sans ouvrir chaque phase.
export function renderMesChecks() {
  const list = document.getElementById('mesChecksList');
  const byCategory = {};
  state.mesChecks.forEach((c, i) => {
    if (!byCategory[c.category]) byCategory[c.category] = [];
    byCategory[c.category].push({ ...c, i });
  });

  list.innerHTML = Object.entries(byCategory)
    .map(
      ([category, points], catIndex) => `
    <details class="card" style="margin-bottom:10px;" id="mesPhase-${catIndex}">
      <summary class="card-header">
        <span>${escapeHtml(category)}</span>
        <span id="mesPhaseBadge-${catIndex}">${mesPhaseBadgeHtml(points)}</span>
      </summary>
      <div class="card-body">
        ${points.map(buildMesCheckItemHtml).join('')}
      </div>
    </details>`
    )
    .join('');
  renderMesProgress();
}

// Remplace seulement le point modifié (sur le modèle de renderControlItem()
// pour la ronde, voir js/app.js) : reconstruire les 41 points à chaque tap
// sur OK/NOK/N/A rendait l'onglet de plus en plus lent au fil de la session,
// et aurait en plus refermé toutes les phases dépliées à chaque fois une
// fois celles-ci devenues des <details>.
export function renderMesCheckItem(index) {
  const point = state.mesChecks[index];
  const node = document.querySelector(`[data-point-index="${index}"]`);
  if (!node || !point) {
    renderMesChecks();
    return;
  }
  const wrapper = document.createElement('div');
  wrapper.innerHTML = buildMesCheckItemHtml({ ...point, i: index });
  node.replaceWith(wrapper.firstElementChild);

  const catIndex = mesCategoryIndex(point.category);
  const badge = document.getElementById(`mesPhaseBadge-${catIndex}`);
  if (badge) badge.innerHTML = mesPhaseBadgeHtml(state.mesChecks.filter((c) => c.category === point.category));
  renderMesProgress();
}

export function renderMesHistory() {
  const list = document.getElementById('mesHistoryList');
  if (state.mesSessions.length === 0) {
    list.innerHTML = '';
    return;
  }
  list.innerHTML =
    '<div class="card"><div class="card-header">Sessions précédentes</div><div class="card-body">' +
    state.mesSessions
      .filter((m) => !state.pendingDeleteIds.has(m.id))
      .slice()
      .reverse()
      .map((m) => {
        const substation = state.substations.find((s) => s.id === m.substation_id);
        const nok = (m.checks || []).filter((c) => c.status === 'nok').length;
        return `<div class="item">
        <div class="item-title">${escapeHtml(substation ? substation.name : m.substation_id || 'Site inconnu')}</div>
        <div class="item-meta">${escapeHtml(m.date || '')} · ${nok} point${nok > 1 ? 's' : ''} NOK${m.tech ? ` · ${escapeHtml(m.tech)}` : ''}</div>
        ${syncPendingMark('mes_session', m.id)}
        <div class="item-actions">
          <button class="btn-ghost" data-action="view-mes" data-id="${m.id}" style="color:var(--accent);">Voir la fiche</button>
          ${isOwned(m) ? `<button class="btn-ghost" data-action="delete-mes" data-id="${m.id}">Supprimer</button>` : ''}
        </div>
      </div>`;
      })
      .join('') +
    '</div></div>';
}

// ===== HISTORIQUE (unifié) =====
export function formatDateFr(isoDate) {
  if (!isoDate) return '';
  const [y, m, d] = isoDate.split('-');
  return y && m && d ? `${d}/${m}/${y}` : isoDate;
}

export function buildHistoriqueItems() {
  const items = [];
  // Map plutôt que .find() dans chaque boucle ci-dessous : cette fonction
  // reparcourt tout l'historique partagé de l'équipe à chaque frappe dans la
  // recherche (voir le débounce côté app.js) — un .find() par ronde/session
  // MES devient notable à mesure que le nombre de sites grandit au fil des
  // mois, un Map construit une seule fois ici reste en O(1) par lookup.
  const substationsById = new Map(state.substations.map((s) => [s.id, s]));
  state.rondes.forEach((r) => {
    const substation = substationsById.get(r.substation_id);
    const anomalies = (r.controls || []).filter((c) => c.status === 'warning' || c.status === 'danger').length;
    items.push({
      type: RONDE_TYPES.find((t) => t.id === (r.type || 'ronde'))?.label || 'Ronde',
      entityType: 'ronde',
      ts: r.ts || 0,
      title: substation ? substation.name : r.substation_id,
      meta: `${formatDateFr(r.date)} ${r.heure || ''}${r.tech ? ` · ${r.tech}` : ''}`,
      body: r.observations,
      deleteAction: 'delete-ronde',
      id: r.id,
      statut: r.statut || 'operationnel',
      anomalies,
      substation_id: r.substation_id || null,
      owned: isOwned(r),
      tech: r.tech || null,
      meterPuissance: r.compteurPuissancePhoto || null,
      meterEnergie: r.compteurEnergiePhoto || null,
      meterVolumeValue: r.compteurVolume ?? null,
      meterEnergieValue: r.compteurEnergie ?? null,
      searchable: `${substation ? substation.name : ''} ${r.tech || ''} ${r.observations || ''}`.toLowerCase(),
    });
  });
  state.fiches
    .filter((f) => !f.is_reference)
    .forEach((f) => {
      items.push({ type: 'Fiche', entityType: 'fiche', ts: f.ts || 0, title: f.title, meta: f.date || '', body: f.solution, deleteAction: 'delete-fiche', id: f.id, statut: null, anomalies: 0, substation_id: null, owned: isOwned(f), tech: null, searchable: `${f.title} ${f.cause_probable || ''}`.toLowerCase() });
    });
  state.actions.forEach((a) => {
    items.push({
      type: 'Action',
      entityType: 'action',
      ts: a.ts || 0,
      title: a.text,
      meta: `${a.date || ''}${a.tech ? ` · ${a.tech}` : ''}`,
      body: a.done ? 'Traitée' : 'En attente',
      deleteAction: 'delete-action',
      id: a.id,
      statut: null,
      anomalies: a.severity !== 'none' ? 1 : 0,
      substation_id: a.substation_id || null,
      owned: isOwned(a),
      tech: a.tech || null,
      source: a.source || null,
      severity: a.severity || null,
      done: !!a.done,
      searchable: a.text.toLowerCase(),
    });
  });
  state.mesSessions.forEach((m) => {
    const substation = substationsById.get(m.substation_id);
    items.push({ type: 'MES', entityType: 'mes_session', ts: m.ts || 0, title: substation ? substation.name : m.substation_id, meta: `${m.date || ''}${m.tech ? ` · ${m.tech}` : ''}`, body: m.notes, deleteAction: 'delete-mes', id: m.id, statut: null, anomalies: 0, substation_id: m.substation_id || null, owned: isOwned(m), tech: m.tech || null, searchable: `${substation ? substation.name : ''} ${m.notes || ''}`.toLowerCase() });
  });
  items.sort((a, b) => b.ts - a.ts);
  return items.filter((it) => !state.pendingDeleteIds.has(it.id));
}

// Icône + couleur par type d'entrée — reconnaissable d'un coup d'œil, sans
// avoir à lire le petit texte "Ronde"/"Fiche"/"Action"/"MES".
const HIST_ENTITY_STYLE = {
  ronde: { icon: 'clipboard', bg: 'var(--accent-soft)', fg: 'var(--accent)' },
  fiche: { icon: 'wrench', bg: 'var(--warning-soft)', fg: 'var(--warning)' },
  action: { icon: 'alertTriangle', bg: 'var(--danger-soft)', fg: 'var(--danger)' },
  mes_session: { icon: 'gauge', bg: 'var(--success-soft)', fg: 'var(--success)' },
};

const HIST_STATUT_BADGE = {
  operationnel: '<span class="badge a_surveiller" style="background:var(--success-soft);color:var(--success);">OK</span>',
  reserve: '<span class="badge a_planifier">Réserve</span>',
  arret: '<span class="badge immediat">Arrêt</span>',
};

// Deuxième refonte, volontairement différente de la première (plus de
// regroupement par jour) : un seul flux mélangeant rondes/fiches/actions/MES
// restait dur à comprendre même trié et illustré d'icônes — le vrai problème
// était de mélanger 4 types de choses très différentes dans un seul flux.
// Chaque type a maintenant sa PROPRE section, sous forme de lignes compactes
// (une ligne par défaut) qui ne se déplient qu'au tap — le détail (texte
// complet, photos, suppression) ne prend de la place que si on le demande.
const HIST_SECTIONS = [
  { entityType: 'ronde', label: 'Rondes' },
  { entityType: 'action', label: 'Actions' },
  { entityType: 'fiche', label: 'Fiches' },
  { entityType: 'mes_session', label: 'Mises en service' },
];

let expandedHistoriqueId = null;
let lastHistFilter = 'tous';
let lastHistSearchTerm = '';

// onRender par défaut : re-rendre l'onglet Historique. Un autre contexte qui
// réutilise renderHistoriqueItem() (ex. la fiche d'un site) passe son propre
// re-rendu, sinon basculer un élément là-bas re-rendrait le mauvais écran.
export function toggleHistoriqueDetail(id, onRender = () => renderHistorique(lastHistFilter, lastHistSearchTerm)) {
  expandedHistoriqueId = expandedHistoriqueId === id ? null : id;
  onRender();
}

// "Aujourd'hui" / "Hier" / "14 oct" — compact (pas de jour de semaine, pas
// de regroupement) puisque chaque ligne porte sa propre date.
function formatHistShortDate(ts) {
  const d = new Date(ts);
  const now = new Date();
  const startOfDay = (date) => new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
  const diffDays = Math.round((startOfDay(now) - startOfDay(d)) / 86400000);
  if (diffDays === 0) return "Aujourd'hui";
  if (diffDays === 1) return 'Hier';
  const opts = { day: 'numeric', month: 'short' };
  if (d.getFullYear() !== now.getFullYear()) opts.year = 'numeric';
  return d.toLocaleDateString('fr-FR', opts);
}

function renderHistoriqueItem(it) {
  const style = HIST_ENTITY_STYLE[it.entityType] || HIST_ENTITY_STYLE.ronde;
  const expanded = expandedHistoriqueId === it.id;
  // Étiquette de problème claire ("Fuite") pour une action créée depuis une
  // anomalie de ronde — voir controlIdFromActionId() et CONTROL_PROBLEM_LABEL.
  const problem = it.entityType === 'action' && it.source === 'ronde' ? CONTROL_PROBLEM_LABEL[controlIdFromActionId(it.id)] : null;
  return `
    <div class="hist-row" data-action="toggle-hist-detail" data-id="${it.id}">
      <div class="hist-icon" style="background:${style.bg};color:${style.fg};">${icon(style.icon, 14)}</div>
      <div class="hist-row-body">
        <div class="hist-row-top">
          <div class="hist-row-title ${it.entityType === 'action' && it.done ? 'done' : ''}">
            ${problem ? `<span class="problem-tag">${escapeHtml(problem)}</span>` : escapeHtml(it.title)}
          </div>
          <div class="hist-row-date">${formatHistShortDate(it.ts)}</div>
        </div>
        <div class="item-meta">${escapeHtml(it.meta)}${it.statut ? ' ' + (HIST_STATUT_BADGE[it.statut] || '') : ''}</div>
        ${syncPendingMark(it.entityType, it.id)}
        ${
          expanded
            ? `<div class="hist-row-detail">
                 ${problem ? `<div class="item-title">${escapeHtml(it.title)}</div>` : ''}
                 ${it.body ? `<div class="item-body">${escapeHtml(it.body)}</div>` : ''}
                 ${
                   it.meterVolumeValue != null || it.meterEnergieValue != null
                     ? `<div class="item-meta">${it.meterVolumeValue != null ? `Volume : ${it.meterVolumeValue} m³` : ''}${it.meterVolumeValue != null && it.meterEnergieValue != null ? ' · ' : ''}${it.meterEnergieValue != null ? `Énergie : ${it.meterEnergieValue} MWh` : ''}</div>`
                     : ''
                 }
                 ${
                   it.meterPuissance || it.meterEnergie
                     ? `<div class="photo-row">
                          ${it.meterPuissance ? `<div class="photo-thumb"><img src="${it.meterPuissance}"></div>` : ''}
                          ${it.meterEnergie ? `<div class="photo-thumb"><img src="${it.meterEnergie}"></div>` : ''}
                        </div>`
                     : ''
                 }
                 ${
                   it.entityType === 'mes_session' || it.entityType === 'ronde' || it.owned
                     ? `<div class="item-actions">
                         ${it.entityType === 'mes_session' ? `<button class="btn-ghost" data-action="view-mes" data-id="${it.id}" style="color:var(--accent);">Voir la fiche</button>` : ''}
                         ${it.entityType === 'ronde' ? `<button class="btn-ghost" data-action="view-ronde" data-id="${it.id}" style="color:var(--accent);">Voir le rapport</button>` : ''}
                         ${it.owned ? `<button class="btn-ghost" data-action="${it.deleteAction}" data-id="${it.id}">Supprimer</button>` : ''}
                       </div>`
                     : ''
                 }
               </div>`
            : ''
        }
      </div>
    </div>`;
}

// Rendu paginé : au-delà de quelques mois d'usage quotidien sur 140 sites,
// afficher tout l'historique d'un coup finit par ralentir l'appli (surtout
// sur téléphone ancien). On affiche par lots, avec un bouton "Afficher
// plus". Le lot courant se réinitialise seulement quand la recherche/le
// filtre changent réellement, pas à chaque re-render (ex: après suppression).
const HISTORIQUE_PAGE_SIZE = 60;
let historiqueVisibleCount = HISTORIQUE_PAGE_SIZE;
let historiqueLastQuery = null;

export function loadMoreHistorique() {
  historiqueVisibleCount += HISTORIQUE_PAGE_SIZE;
}

export function renderHistorique(filter = 'tous', searchTerm = '') {
  const content = document.getElementById('historiqueContent');
  const needle = searchTerm.trim().toLowerCase();

  // Filtres avancés (date/intervenant) : lus directement sur le DOM plutôt
  // que passés en paramètre, pour ne pas avoir à modifier tous les appels
  // existants de renderHistorique() éparpillés dans app.js (après chaque
  // ajout/suppression, changement d'onglet, etc.) — chacun continue de
  // passer seulement le filtre de statut et la recherche texte comme avant.
  const dateFromEl = document.getElementById('histDateFrom');
  const dateToEl = document.getElementById('histDateTo');
  const techEl = document.getElementById('histTechFilter');
  const dateFrom = dateFromEl?.value || '';
  const dateTo = dateToEl?.value || '';
  const techValue = techEl?.value || '';

  const queryKey = `${filter}::${needle}::${dateFrom}::${dateTo}::${techValue}`;
  if (queryKey !== historiqueLastQuery) {
    historiqueVisibleCount = HISTORIQUE_PAGE_SIZE;
    historiqueLastQuery = queryKey;
  }

  let items = buildHistoriqueItems();

  if (techEl) {
    const techs = Array.from(new Set(items.map((it) => it.tech).filter(Boolean))).sort((a, b) => a.localeCompare(b, 'fr'));
    const currentOptions = Array.from(techEl.options).map((o) => o.value);
    if (currentOptions.slice(1).join('|') !== techs.join('|')) {
      const selected = techEl.value;
      techEl.innerHTML = '<option value="">Tous les intervenants</option>' + techs.map((t) => `<option value="${escapeHtml(t)}">${escapeHtml(t)}</option>`).join('');
      if (techs.includes(selected)) techEl.value = selected;
    }
  }

  if (filter === 'anomalies') items = items.filter((it) => it.anomalies > 0);
  else if (filter !== 'tous') items = items.filter((it) => it.statut === filter);
  if (needle) items = items.filter((it) => it.searchable.includes(needle));
  if (techValue) items = items.filter((it) => it.tech === techValue);
  if (dateFrom) {
    const fromTs = new Date(`${dateFrom}T00:00:00`).getTime();
    items = items.filter((it) => it.ts >= fromTs);
  }
  if (dateTo) {
    const toTs = new Date(`${dateTo}T23:59:59.999`).getTime();
    items = items.filter((it) => it.ts <= toTs);
  }

  if (items.length === 0) {
    content.innerHTML = `<div class="empty-state">${icon('search', 32)}<p>Aucune activité trouvée</p></div>`;
    return;
  }

  lastHistFilter = filter;
  lastHistSearchTerm = searchTerm;

  const visible = items.slice(0, historiqueVisibleCount);
  const remaining = items.length - visible.length;

  // Sectionné par type (voir HIST_SECTIONS) : l'ordre chronologique global
  // (le plus récent en premier) reste celui de la pagination, chaque section
  // ne fait qu'en afficher le sous-ensemble qui la concerne, dans le même
  // ordre. Une section sans entrée visible n'est pas affichée.
  content.innerHTML =
    HIST_SECTIONS.map((section) => {
      const sectionItems = visible.filter((it) => it.entityType === section.entityType);
      if (sectionItems.length === 0) return '';
      return `
    <div class="hist-section">
      <div class="hist-section-header">${escapeHtml(section.label)} <span class="hist-date-count">${sectionItems.length}</span></div>
      ${sectionItems.map((it) => renderHistoriqueItem(it)).join('')}
    </div>`;
    }).join('') +
    (remaining > 0
      ? `<button class="btn-secondary" style="width:100%; margin-top:10px;" data-action="load-more-historique">Afficher plus (${remaining} restant${remaining > 1 ? 's' : ''})</button>`
      : '');
}

// Recherche unifiée (icône loupe dans l'en-tête) : jusqu'ici il fallait
// savoir dans quel onglet chercher (Sites/Fiches/Historique avaient chacun
// leur propre champ, cherchant uniquement dans leurs propres données) — une
// seule saisie ici cherche dans les trois à la fois, groupée par type.
const SEARCH_RESULTS_PER_GROUP = 8;

export function renderGlobalSearchResults(query) {
  const el = document.getElementById('globalSearchResults');
  const needle = query.trim().toLowerCase();
  if (!needle) {
    el.innerHTML = '';
    return;
  }

  const sites = state.substations.filter((s) => s.name.toLowerCase().includes(needle)).slice(0, SEARCH_RESULTS_PER_GROUP);
  const fiches = state.fiches
    .filter((f) => f.title.toLowerCase().includes(needle) || (f.cause_probable || '').toLowerCase().includes(needle) || (f.solution || '').toLowerCase().includes(needle))
    .slice(0, SEARCH_RESULTS_PER_GROUP);
  const histItems = buildHistoriqueItems()
    .filter((it) => it.entityType !== 'fiche' && it.searchable.includes(needle))
    .slice(0, SEARCH_RESULTS_PER_GROUP);

  if (sites.length === 0 && fiches.length === 0 && histItems.length === 0) {
    el.innerHTML = `<div class="empty-state">${icon('search', 32)}<p>Aucun résultat pour "${escapeHtml(query)}"</p></div>`;
    return;
  }

  const sitesHtml = sites.length
    ? `<div class="search-group-header">Sites (${sites.length})</div>` +
      sites.map((s) => `<div class="search-result-item" data-action="goto-search-site" data-id="${s.id}">${icon('building', 16)}<div><div class="name">${escapeHtml(s.name)}</div></div></div>`).join('')
    : '';
  const fichesHtml = fiches.length
    ? `<div class="search-group-header">Fiches (${fiches.length})</div>` +
      fiches.map((f) => `<div class="search-result-item" data-action="goto-search-fiche">${icon('clipboard', 16)}<div><div class="name">${escapeHtml(f.title)}</div></div></div>`).join('')
    : '';
  const histHtml = histItems.length
    ? `<div class="search-group-header">Historique (${histItems.length})</div>` +
      histItems.map((it) => `<div class="search-result-item" data-action="goto-search-hist"><span style="flex-shrink:0;">${icon('barChart', 16)}</span><div><div class="name">${escapeHtml(it.title)}</div><div class="sub">${it.type} · ${escapeHtml(it.meta)}</div></div></div>`).join('')
    : '';

  el.innerHTML = sitesHtml + fichesHtml + histHtml;
}

export async function renderStorageUsage() {
  const el = document.getElementById('storageUsage');
  if (!el) return;
  if (!navigator.storage || !navigator.storage.estimate) {
    el.textContent = '';
    return;
  }
  try {
    const { usage, quota } = await navigator.storage.estimate();
    const usageKo = Math.round((usage || 0) / 1024);
    const pct = quota ? Math.round(((usage || 0) / quota) * 1000) / 10 : null;
    el.textContent = `${usageKo} Ko utilisés${pct !== null ? ` (~${pct}% du quota navigateur)` : ''}`;
  } catch {
    el.textContent = '';
  }
}

// ===== BILAN AVANCÉ =====
function weekKey(date) {
  const d = new Date(date);
  const onejan = new Date(d.getFullYear(), 0, 1);
  const week = Math.ceil(((d - onejan) / 86400000 + onejan.getDay() + 1) / 7);
  return `${d.getFullYear()}-${week}`;
}

export function renderBilanTrend() {
  const el = document.getElementById('bilanTrend');
  const weeks = [];
  const now = new Date();
  for (let i = 7; i >= 0; i--) {
    const d = new Date(now);
    d.setDate(d.getDate() - i * 7);
    weeks.push(d);
  }
  const counts = weeks.map((d) => {
    const key = weekKey(d);
    return state.rondes.filter((r) => r.date && weekKey(r.date) === key).length;
  });

  if (counts.every((c) => c === 0)) {
    el.innerHTML = '<div class="trend-empty">Aucune ronde sur les 8 dernières semaines</div>';
    return;
  }

  const max = Math.max(...counts, 1);
  const w = 340, h = 110, pad = 20, barW = (w - pad * 2) / weeks.length - 6;
  const bars = counts
    .map((c, i) => {
      const x = pad + i * ((w - pad * 2) / weeks.length);
      const barH = (c / max) * (h - 30);
      const y = h - 20 - barH;
      const label = `${weeks[i].getDate().toString().padStart(2, '0')}/${(weeks[i].getMonth() + 1).toString().padStart(2, '0')}`;
      return `<rect x="${x}" y="${y}" width="${barW}" height="${barH}" fill="var(--accent)" rx="2"></rect><text x="${x + barW / 2}" y="${h - 6}" text-anchor="middle">${label}</text>${c > 0 ? `<text x="${x + barW / 2}" y="${y - 4}" text-anchor="middle">${c}</text>` : ''}`;
    })
    .join('');

  el.innerHTML = `<svg class="trend-chart" viewBox="0 0 ${w} ${h}">${bars}</svg>`;
}

// Vue d'ensemble visuelle de l'état du parc (donut) plutôt qu'une simple
// liste de chiffres : en un coup d'œil, la proportion de contrôles OK vs
// dégradés vs défaillants sur les 30 derniers jours.
export function renderBilanStatusChart() {
  const el = document.getElementById('bilanStatusChart');
  const recentRondes = state.rondes.filter((r) => isWithinDays(r.date, 30));
  const counts = { ok: 0, warning: 0, danger: 0, na: 0 };
  recentRondes.forEach((r) => {
    (r.controls || []).forEach((c) => {
      if (c.status && counts[c.status] !== undefined) counts[c.status]++;
    });
  });
  const total = counts.ok + counts.warning + counts.danger + counts.na;

  if (total === 0) {
    el.innerHTML = '<div class="trend-empty">Aucun contrôle enregistré sur les 30 derniers jours</div>';
    return;
  }

  const segments = [
    { label: 'OK', count: counts.ok, color: 'var(--success)' },
    { label: 'Dégradé', count: counts.warning, color: 'var(--warning)' },
    { label: 'Défaillant', count: counts.danger, color: 'var(--danger)' },
    { label: 'N/A', count: counts.na, color: 'var(--text-muted)' },
  ].filter((s) => s.count > 0);

  const size = 140, radius = 52, center = size / 2, circumference = 2 * Math.PI * radius;
  let offset = 0;
  const arcs = segments
    .map((s) => {
      const dash = (s.count / total) * circumference;
      const circle = `<circle cx="${center}" cy="${center}" r="${radius}" fill="none" stroke="${s.color}" stroke-width="18" stroke-dasharray="${dash} ${circumference - dash}" stroke-dashoffset="${-offset}" transform="rotate(-90 ${center} ${center})"></circle>`;
      offset += dash;
      return circle;
    })
    .join('');
  const okPct = Math.round((counts.ok / total) * 100);

  const legend = segments
    .map((s) => `<div class="donut-legend-row"><span class="donut-legend-dot" style="background:${s.color};"></span>${escapeHtml(s.label)} <strong>${s.count}</strong> <span class="hint">(${Math.round((s.count / total) * 100)}%)</span></div>`)
    .join('');

  el.innerHTML = `
    <div class="donut-wrap">
      <svg class="donut-chart" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}">
        ${arcs}
        <text x="${center}" y="${center - 2}" text-anchor="middle" class="donut-center-value">${okPct}%</text>
        <text x="${center}" y="${center + 15}" text-anchor="middle" class="donut-center-label">OK</text>
      </svg>
      <div class="donut-legend">${legend}</div>
    </div>`;
}

// Affiche un petit compteur dans l'en-tête d'une carte Bilan repliable, pour
// savoir s'il y a quelque chose à regarder dedans sans avoir à la déplier —
// l'intérêt même de les avoir repliées par défaut.
function setCardHeaderCount(elId, n) {
  const el = document.getElementById(elId);
  if (!el) return;
  el.hidden = n === 0;
  el.textContent = n;
}

// "Points d'attention" fusionne 3 listes (actions en retard, sites à
// surveiller, points récurrents) dans une seule carte repliable plutôt que
// 3 accordéons distincts à ouvrir un par un (retour d'Axel : présentation du
// Bilan "trop complexe"). Chaque fonction de rendu garde sa propre logique
// (inchangée) mais signale juste son nombre d'éléments ici, pour afficher un
// seul badge agrégé sur la carte et un seul message "rien à signaler" quand
// les 3 sont vides — au lieu de 3 messages verts redondants.
const attentionCounts = { retard: 0, surveiller: 0, recurrents: 0 };

function refreshAttentionEmptyState() {
  const total = attentionCounts.retard + attentionCounts.surveiller + attentionCounts.recurrents;
  const emptyEl = document.getElementById('bilanAttentionEmpty');
  const countEl = document.getElementById('attentionCount');
  if (emptyEl) emptyEl.hidden = total > 0;
  if (countEl) {
    countEl.hidden = total === 0;
    countEl.textContent = total;
  }
}

export function renderSitesNonVisites(thresholdDays) {
  const el = document.getElementById('sitesNonVisites');
  const lastVisit = {};
  state.rondes.forEach((r) => {
    if (!r.date) return;
    const t = new Date(r.date).getTime();
    if (!lastVisit[r.substation_id] || t > lastVisit[r.substation_id]) lastVisit[r.substation_id] = t;
  });

  const now = Date.now();
  const overdue = state.substations
    .map((s) => {
      const last = lastVisit[s.id];
      const days = last ? Math.floor((now - last) / 86400000) : null;
      return { s, days };
    })
    .filter((x) => x.days === null || x.days > thresholdDays)
    .sort((a, b) => (b.days ?? 99999) - (a.days ?? 99999));

  setCardHeaderCount('sitesNonVisitesCount', overdue.length);
  if (overdue.length === 0) {
    el.innerHTML = '<div class="alert success">✅ Tout est à jour</div>';
    return;
  }

  el.innerHTML = overdue
    .slice(0, 20)
    .map((x) => `<div class="alert warning">${escapeHtml(x.s.name)} — ${x.days === null ? 'jamais visitée' : `${x.days} j sans visite`}</div>`)
    .join('') + (overdue.length > 20 ? `<p class="hint">+ ${overdue.length - 20} autre${overdue.length - 20 > 1 ? 's' : ''}</p>` : '');
}

export function renderPointsRecurrents() {
  const el = document.getElementById('pointsRecurrents');
  // Groupé par id de contrôle (pas par libellé) pour pouvoir afficher le
  // libellé court du problème (controlProblemLabel) plutôt que la phrase
  // complète du point de contrôle.
  const counts = {};
  state.rondes.forEach((r) => {
    (r.controls || []).forEach((c) => {
      if (c.status === 'warning' || c.status === 'danger') {
        const key = c.id || c.label;
        counts[key] = counts[key] || { label: controlProblemLabel(c), n: 0 };
        counts[key].n++;
      }
    });
  });
  const recurrent = Object.values(counts)
    .filter((c) => c.n >= 2)
    .sort((a, b) => b.n - a.n);

  attentionCounts.recurrents = recurrent.length;
  refreshAttentionEmptyState();
  if (recurrent.length === 0) {
    el.innerHTML = '';
    return;
  }
  el.innerHTML =
    `<div class="attention-section-label">Points récurrents dégradés</div>` +
    recurrent.map((c) => `<div class="alert warning"><strong>${escapeHtml(c.label)}</strong> — ${c.n} ronde${c.n > 1 ? 's' : ''}</div>`).join('');
}

// ===== ALERTES PRÉDICTIVES (anomalies récurrentes par site) =====
// Un même point de contrôle relevé dégradé/défaillant à plusieurs reprises
// récemment sur un site est un signal qu'il vaut mieux traiter avant que ça
// ne devienne une panne franche, plutôt que d'attendre. Fenêtre glissante
// sur les dernières visites du site (pas une durée fixe) : un point qui
// redevient OK sort naturellement de la fenêtre et l'alerte disparaît.
const RECURRING_LOOKBACK = 5;
const RECURRING_THRESHOLD = 2;

export function computeSiteAlerts() {
  const bySite = {};
  state.rondes.forEach((r) => {
    if (!r.substation_id) return;
    (bySite[r.substation_id] ||= []).push(r);
  });

  const alerts = [];
  Object.entries(bySite).forEach(([substationId, rondes]) => {
    const recent = rondes
      .slice()
      .sort((a, b) => (b.ts || 0) - (a.ts || 0))
      .slice(0, RECURRING_LOOKBACK);
    const byControl = {};
    recent.forEach((r) => {
      (r.controls || []).forEach((c) => {
        if (c.status !== 'warning' && c.status !== 'danger') return;
        const key = c.id || c.label;
        const entry = (byControl[key] ||= { label: controlProblemLabel(c), occurrences: [], maxSeverity: 'warning' });
        entry.occurrences.push({ date: r.date, comment: c.comment });
        if (c.status === 'danger') entry.maxSeverity = 'danger';
      });
    });
    Object.values(byControl).forEach((entry) => {
      if (entry.occurrences.length >= RECURRING_THRESHOLD) {
        alerts.push({
          substation_id: substationId,
          label: entry.label,
          count: entry.occurrences.length,
          outOf: recent.length,
          severity: entry.maxSeverity,
          lastDate: entry.occurrences[0].date,
          lastComment: entry.occurrences[0].comment,
        });
      }
    });
  });

  alerts.sort((a, b) => (b.severity === 'danger' ? 1 : 0) - (a.severity === 'danger' ? 1 : 0) || b.count - a.count);
  return alerts;
}

export function getSiteAlertsFor(substationId) {
  return computeSiteAlerts().filter((a) => a.substation_id === substationId);
}

export function renderSitesASurveiller() {
  const el = document.getElementById('sitesASurveiller');
  if (!el) return;
  const alerts = computeSiteAlerts();
  attentionCounts.surveiller = alerts.length;
  refreshAttentionEmptyState();
  if (alerts.length === 0) {
    el.innerHTML = '';
    return;
  }
  el.innerHTML =
    `<div class="attention-section-label">Sites à surveiller</div>` +
    `<p class="hint" style="margin-top:-2px;">Un même point dégradé plusieurs fois de suite sur un site — à traiter avant que ça ne devienne une vraie panne.</p>` +
    alerts
      .map((a) => {
        const s = state.substations.find((x) => x.id === a.substation_id);
        return `<div class="alert ${a.severity === 'danger' ? 'danger' : 'warning'}" data-action="goto-site-alert" data-id="${a.substation_id}" style="cursor:pointer;">
          <strong>${escapeHtml(s ? s.name : a.substation_id)}</strong> — ${escapeHtml(a.label)}
          <br><span style="font-size:12px;opacity:.85;">${a.count}/${a.outOf} dernières visites${a.lastComment ? ` · "${escapeHtml(a.lastComment)}"` : ''}</span>
        </div>`;
      })
      .join('');
}

// Affiché dans l'onglet Ronde dès qu'une sous-station à risque est
// sélectionnée : avertir AVANT la visite plutôt que de laisser le
// technicien découvrir le problème en cours de ronde.
export function renderRondeSiteAlert(substation) {
  const el = document.getElementById('rondeSiteAlert');
  if (!el) return;
  if (!substation) {
    el.innerHTML = '';
    return;
  }
  const alerts = getSiteAlertsFor(substation.id);
  if (alerts.length === 0) {
    el.innerHTML = '';
    return;
  }
  el.innerHTML = alerts
    .map(
      (a) => `<div class="alert ${a.severity === 'danger' ? 'danger' : 'warning'}" style="margin-bottom:6px;">
      ${icon('alertTriangle', 13)} <strong>${escapeHtml(a.label)}</strong> dégradé sur ${a.count}/${a.outOf} dernières visites de ce site — à vérifier en priorité.
    </div>`
    )
    .join('');
}

export function renderActionsRetardSite(thresholdDays = 7) {
  const el = document.getElementById('actionsRetardSite');
  const now = Date.now();
  const overdue = state.actions.filter((a) => !a.done && a.ts && (now - a.ts) / 86400000 > thresholdDays);

  attentionCounts.retard = overdue.length;
  refreshAttentionEmptyState();
  if (overdue.length === 0) {
    el.innerHTML = '';
    return;
  }

  const bySite = {};
  overdue.forEach((a) => {
    const substation = state.substations.find((s) => s.id === a.substation_id);
    const name = substation ? substation.name : 'Sans site';
    bySite[name] = (bySite[name] || 0) + 1;
  });

  el.innerHTML =
    `<div class="attention-section-label">Actions en retard par site</div>` +
    Object.entries(bySite)
      .sort((a, b) => b[1] - a[1])
      .map(([name, n]) => `<div class="alert danger">${escapeHtml(name)} — ${n} action${n > 1 ? 's' : ''} en retard</div>`)
      .join('');
}

// ===== SITES (fiche technique par sous-station) =====
let selectedSiteId = null;
let editingSiteInfo = false;
let editingCommentId = null;
// Position capturée via GPS pendant l'édition, en attente d'enregistrement —
// distincte de site.lat/lon tant que "Enregistrer" n'a pas été cliqué, pour
// pouvoir annuler l'édition sans avoir déjà modifié la position du site.
let editSiteGeoCoords = null;

export function toggleSiteInfoEdit(on) {
  editingSiteInfo = on;
  editSiteGeoCoords = null;
  if (on) editingCommentId = null;
  renderSiteDetail();
}

export function setEditSiteGeoCoords(lat, lon) {
  editSiteGeoCoords = { lat, lon };
  renderSiteDetail();
}

export function getEditSiteGeoCoords() {
  return editSiteGeoCoords;
}

export function setEditingComment(id) {
  editingCommentId = id;
  if (id) editingSiteInfo = false;
  renderSiteDetail();
}

const SITE_STATUT_BADGE = {
  operationnel: '<span class="badge a_surveiller" style="background:var(--success-soft);color:var(--success);">Opérationnel</span>',
  reserve: '<span class="badge a_planifier">Réserve</span>',
  arret: '<span class="badge immediat">Arrêt</span>',
};


// Les 3 vraies stations principales du réseau (Bergère/Puteaux, Garenne et
// Hanriot/Nanterre), vers lesquelles remontent toutes les sous-stations —
// mêmes coordonnées que le schéma de réseau déjà validé avec Axel. Le
// rattachement se fait par plus proche voisin (approximation plan : à
// l'échelle de La Défense/Nanterre/Puteaux, la courbure terrestre est
// négligeable).
const SECTOR_HUBS = [
  { name: 'Bergère', lat: 48.8862364794624, lon: 2.230592976725403 },
  { name: 'Garenne', lat: 48.89785729326517, lon: 2.231933033859941 },
  { name: 'Hanriot', lat: 48.9027321959182, lon: 2.228193764238062 },
];
function siteSector(site) {
  if (site.lat == null || site.lon == null) return null;
  const latRad = (site.lat * Math.PI) / 180;
  let best = null;
  let bestDist = Infinity;
  SECTOR_HUBS.forEach((hub) => {
    const dLat = site.lat - hub.lat;
    const dLon = (site.lon - hub.lon) * Math.cos(latRad);
    const dist = Math.hypot(dLat, dLon);
    if (dist < bestDist) {
      bestDist = dist;
      best = hub.name;
    }
  });
  return best;
}

// "jamais" (jamais visitée) n'est pas un statut de ronde — c'est l'état par
// défaut tant qu'aucune ronde n'existe pour le site. Priorité = ce qui mérite
// l'attention d'abord (arrêt avant réserve avant jamais visité), opérationnel
// en dernier.
const SITE_STATUS_PRIORITY = { arret: 0, reserve: 1, jamais: 2, operationnel: 3 };
const SITE_STATUS_DOT_COLOR = {
  arret: 'var(--danger)',
  reserve: 'var(--warning)',
  operationnel: 'var(--success)',
  jamais: 'var(--text-muted)',
};
const SITE_STATUS_DOT_LABEL = {
  arret: 'Arrêt / intervention requise',
  reserve: 'Opérationnel avec réserve',
  operationnel: 'Opérationnel',
  jamais: 'Jamais visitée',
};

// Affiché à la toute première ouverture de l'appli sur un appareil (cache
// local encore vide) le temps que les sous-stations arrivent du serveur —
// remplace le "Aucun site trouvé" trompeur qui donnait l'impression
// d'un résultat vide plutôt que d'un chargement en cours (voir loadAppData()
// dans app.js).
export function renderSiteListSkeleton() {
  const listEl = document.getElementById('siteList');
  const row = `<div class="skeleton-row">
    <div style="flex:1;">
      <div class="skeleton-bar" style="width:60%;height:13px;margin-bottom:6px;"></div>
      <div class="skeleton-bar" style="width:35%;height:10px;"></div>
    </div>
  </div>`;
  listEl.innerHTML = row.repeat(6);
}

export function renderSiteList(searchTerm = '', sectorFilter = 'tous') {
  const listEl = document.getElementById('siteList');
  const needle = searchTerm.trim().toLowerCase();

  const lastRondeInfo = {};
  state.rondes.forEach((r) => {
    if (!r.date) return;
    const t = new Date(r.date).getTime();
    if (!lastRondeInfo[r.substation_id] || t > lastRondeInfo[r.substation_id].t) {
      lastRondeInfo[r.substation_id] = { t, statut: r.statut || 'operationnel' };
    }
  });
  const alertedSiteIds = new Set(computeSiteAlerts().map((a) => a.substation_id));

  const entries = state.substations
    .filter((s) => !needle || s.name.toLowerCase().includes(needle))
    .map((s) => {
      const info = lastRondeInfo[s.id];
      return { site: s, sector: siteSector(s), statusKey: info ? info.statut : 'jamais', lastTs: info ? info.t : null };
    })
    .filter((entry) => sectorFilter === 'tous' || entry.sector === sectorFilter);

  if (entries.length === 0) {
    listEl.innerHTML = `<div class="empty-state">${icon('building', 32)}<p>Aucun site trouvé</p></div>`;
    return;
  }

  // À secteur égal, ce qui a besoin d'attention remonte en premier (arrêt >
  // réserve > jamais visité > opérationnel) ; à priorité égale, ordre
  // alphabétique.
  const byPriorityThenName = (a, b) => {
    const diff = (SITE_STATUS_PRIORITY[a.statusKey] ?? 2) - (SITE_STATUS_PRIORITY[b.statusKey] ?? 2);
    return diff !== 0 ? diff : a.site.name.localeCompare(b.site.name, 'fr');
  };

  function renderRow({ site: s, statusKey, lastTs }) {
    const days = lastTs ? Math.floor((Date.now() - lastTs) / 86400000) : null;
    const sub = days === null ? 'Jamais visitée' : days === 0 ? "Vue aujourd'hui" : `Vue il y a ${days} j`;
    const needsPositionReview = s.needs_review || s.lat == null || s.lon == null;
    return `<div class="site-list-item" data-action="select-site" data-id="${s.id}">
        <div style="display:flex;align-items:center;gap:9px;min-width:0;">
          <span class="site-status-dot" style="background:${SITE_STATUS_DOT_COLOR[statusKey]};" title="${SITE_STATUS_DOT_LABEL[statusKey]}"></span>
          <div style="min-width:0;">
            <div class="name">${escapeHtml(s.name)}${alertedSiteIds.has(s.id) ? ` <span style="color:var(--warning);vertical-align:middle;" title="Anomalie récurrente détectée">${icon('alertTriangle', 13)}</span>` : ''}${needsPositionReview ? ` <span class="site-review-dot" title="Position à vérifier"></span>` : ''}</div>
            <div class="sub">${sub}</div>
          </div>
        </div>
        ${icon('chevronRight', 16)}
      </div>`;
  }

  // Un secteur précis est actif (chip Bergère/Garenne/Hanriot) : tous les
  // résultats restants appartiennent déjà à ce seul secteur, pas besoin
  // d'en-têtes de groupe. "Tous" : regroupe par station principale réelle
  // (ordre géographique fixe) puis les sites sans position GPS à part.
  if (sectorFilter !== 'tous') {
    listEl.innerHTML = entries.slice().sort(byPriorityThenName).map(renderRow).join('');
    return;
  }

  const groups = [
    ['Bergère', entries.filter((e) => e.sector === 'Bergère')],
    ['Garenne', entries.filter((e) => e.sector === 'Garenne')],
    ['Hanriot', entries.filter((e) => e.sector === 'Hanriot')],
    [null, entries.filter((e) => e.sector === null)],
  ].filter(([, list]) => list.length > 0);

  listEl.innerHTML = groups
    .map(([sector, list]) => {
      const header = sector
        ? `<div class="search-group-header">${sector} · ${list.length}</div>`
        : `<div class="search-group-header">Sans position GPS · ${list.length}</div>
           <p class="hint" style="padding:0 14px 8px;">Créés en tapant juste un nom pendant une ronde. Ouvre la fiche du site, touche l'icône crayon pour lui ajouter sa position (bouton GPS) — il rejoindra alors son secteur.</p>`;
      return header + list.slice().sort(byPriorityThenName).map(renderRow).join('');
    })
    .join('');
}

// ===== AUJOURD'HUI (écran d'accueil) =====
// Vue unique à l'ouverture de l'appli : ce qu'il y a à faire aujourd'hui,
// sans avoir à recouper soi-même Bilan + Actions + Sites. Résumé seulement —
// chaque ligne renvoie vers la page complète pour agir (voir goto-site /
// goto-aujourdhui-action côté app.js). Alimentée par renderAllData() comme
// le reste de l'appli, donc toujours à jour sans logique à part.
const AUJOURDHUI_SITES_LIMIT = 6;
const AUJOURDHUI_ACTIONS_LIMIT = 5;

export function renderAujourdhui() {
  renderAujourdhuiTournee();
  renderAujourdhuiActions();
}

function renderAujourdhuiTournee() {
  const el = document.getElementById('aujourdhuiTournee');
  if (!el) return;
  if (state.substations.length === 0) {
    el.innerHTML = `<p class="hint">Aucun site enregistré.</p>`;
    return;
  }
  const lastRondeInfo = {};
  state.rondes.forEach((r) => {
    if (!r.date) return;
    const t = new Date(r.date).getTime();
    if (!lastRondeInfo[r.substation_id] || t > lastRondeInfo[r.substation_id].t) {
      lastRondeInfo[r.substation_id] = { t, statut: r.statut || 'operationnel' };
    }
  });
  const entries = state.substations.map((s) => {
    const info = lastRondeInfo[s.id];
    return { site: s, statusKey: info ? info.statut : 'jamais', lastTs: info ? info.t : null };
  });
  // Même priorité que la liste des sites (arrêt > réserve > jamais visité >
  // opérationnel) ; à égalité, le moins visité récemment remonte en premier
  // — jamais visité (lastTs null) toujours avant un site déjà vu.
  const top = entries
    .sort((a, b) => {
      const diff = (SITE_STATUS_PRIORITY[a.statusKey] ?? 2) - (SITE_STATUS_PRIORITY[b.statusKey] ?? 2);
      if (diff !== 0) return diff;
      return (a.lastTs ?? -1) - (b.lastTs ?? -1);
    })
    .slice(0, AUJOURDHUI_SITES_LIMIT);

  el.innerHTML = top
    .map((e) => {
      const days = e.lastTs ? Math.floor((Date.now() - e.lastTs) / 86400000) : null;
      const sub = days === null ? 'Jamais visitée' : days === 0 ? "Vue aujourd'hui" : `Vue il y a ${days} j`;
      return `<div class="site-list-item" data-action="select-site" data-id="${e.site.id}">
          <div style="display:flex;align-items:center;gap:9px;min-width:0;">
            <span class="site-status-dot" style="background:${SITE_STATUS_DOT_COLOR[e.statusKey]};" title="${SITE_STATUS_DOT_LABEL[e.statusKey]}"></span>
            <div style="min-width:0;">
              <div class="name">${escapeHtml(e.site.name)}</div>
              <div class="sub">${sub}</div>
            </div>
          </div>
          ${icon('chevronRight', 16)}
        </div>`;
    })
    .join('');
}

function renderAujourdhuiActions() {
  const el = document.getElementById('aujourdhuiActions');
  if (!el) return;
  const open = state.actions
    .filter((a) => !a.done && a.severity !== 'none')
    .sort((a, b) => (SEVERITY_ORDER[a.severity] ?? 2) - (SEVERITY_ORDER[b.severity] ?? 2) || (b.ts || 0) - (a.ts || 0));
  const top = open.slice(0, AUJOURDHUI_ACTIONS_LIMIT);

  if (top.length === 0) {
    el.innerHTML = `<p class="hint">${icon('check', 13)} Aucune action urgente</p>`;
    return;
  }
  el.innerHTML = top
    .map((a) => {
      const substation = state.substations.find((s) => s.id === a.substation_id);
      const problem = a.source === 'ronde' ? CONTROL_PROBLEM_LABEL[controlIdFromActionId(a.id)] : null;
      return `<div class="item" data-action="goto-aujourdhui-action" data-id="${a.id}" style="cursor:pointer;">
        <div class="action-headline">
          <span class="badge ${a.severity === 'danger' ? 'immediat' : 'a_planifier'}">${a.severity === 'danger' ? icon('alertTriangle', 10) : ''}${a.severity === 'danger' ? 'Urgent' : 'À surveiller'}</span>
          ${problem ? `<span class="problem-tag">${escapeHtml(problem)}</span>` : ''}
        </div>
        <div class="item-title">${escapeHtml(a.text)}</div>
        ${substation ? `<div class="item-meta">${icon('mapPin', 11)} ${escapeHtml(substation.name)}</div>` : ''}
      </div>`;
    })
    .join('');
}

export function renderSiteDetail() {
  const el = document.getElementById('siteDetail');
  const listCard = document.getElementById('siteListCard');
  if (!selectedSiteId) {
    el.innerHTML = '';
    listCard.style.display = '';
    return;
  }
  const site = state.substations.find((s) => s.id === selectedSiteId);
  if (!site) {
    selectedSiteId = null;
    el.innerHTML = '';
    listCard.style.display = '';
    return;
  }
  listCard.style.display = 'none';

  const siteRondes = state.rondes.filter((r) => r.substation_id === site.id).sort((a, b) => (b.ts || 0) - (a.ts || 0));
  const siteActions = state.actions.filter((a) => a.substation_id === site.id);
  const siteMes = state.mesSessions.filter((m) => m.substation_id === site.id).sort((a, b) => (b.ts || 0) - (a.ts || 0));
  const lastRonde = siteRondes[0];
  const openActions = siteActions.filter((a) => !a.done).length;
  const lastMes = siteMes[0];

  let posteCard = `<div class="card"><div class="card-header">Dernière configuration MES connue</div><div class="card-body"><div class="alert neutral">Aucune session MES enregistrée pour ce site</div></div></div>`;
  if (lastMes && lastMes.poste) {
    const poste = lastMes.poste;
    const cas = CAS_POSTE_TYPES.find((c) => String(c.cas) === String(poste.cas_poste));
    const echRows = (poste.echangeurs || [])
      .map(
        (e, i) =>
          `<div class="row"><span>Éch. ${i + 1} (${e.type_boucle === 'glacee' ? 'eau glacée' : 'eau chaude'})</span><span class="val">${escapeHtml(e.puissance_nominale || '—')} kW · ${escapeHtml(e.debit_nominal || '—')} m³/h</span></div>`
      )
      .join('');
    posteCard = `<div class="card"><div class="card-header">Dernière configuration MES connue</div><div class="card-body nominal-recap">
      <div class="row"><span>Type de poste</span><span class="val">${cas ? `${cas.code} — ${escapeHtml(cas.designation)}` : '—'}</span></div>
      <div class="row"><span>Relevée le</span><span class="val">${escapeHtml(lastMes.date || '')}</span></div>
      ${echRows}
      <button class="btn-secondary" data-action="view-mes" data-id="${lastMes.id}" style="width:100%; margin-top:10px;">Voir la fiche complète</button>
    </div></div>`;
  }

  const siteAlerts = getSiteAlertsFor(site.id);
  const alertsHtml = siteAlerts.length
    ? `<div class="card">
        <div class="card-header">${icon('alertTriangle', 13)} Anomalies récurrentes</div>
        <div class="card-body">
          ${siteAlerts
            .map(
              (a) => `<div class="alert ${a.severity === 'danger' ? 'danger' : 'warning'}" style="margin-bottom:6px;">
                <strong>${escapeHtml(a.label)}</strong> — ${a.count}/${a.outOf} dernières visites${a.lastComment ? `<br><span style="font-size:12px;opacity:.85;">"${escapeHtml(a.lastComment)}"</span>` : ''}
              </div>`
            )
            .join('')}
        </div>
      </div>`
    : '';

  // Réutilise renderHistoriqueItem() (même rendu que l'onglet Historique :
  // dépliable, boutons "Voir le rapport"/"Voir la fiche"/Supprimer) plutôt
  // qu'un simple texte statique — demandé par Axel : accéder au détail
  // depuis n'importe où, pas seulement depuis l'onglet Historique.
  const historiqueItems = buildHistoriqueItems().filter((it) => it.substation_id === site.id);
  const historiqueHtml = historiqueItems.length
    ? historiqueItems.slice(0, 30).map(renderHistoriqueItem).join('')
    : `<div class="empty-state">${icon('search', 28)}<p>Aucune activité enregistrée sur ce site</p></div>`;

  el.innerHTML = `
    <button class="site-back" data-action="back-to-sites">${icon('arrowLeft', 14)} Retour à la liste</button>
    <div class="card">
      <div class="card-body">
        ${
          editingSiteInfo
            ? `<div class="form-group">
                 <label>Nom du site</label>
                 <input type="text" id="editSiteName" value="${escapeHtml(site.name)}">
               </div>
               <div class="form-group">
                 <label>Notes d'accès</label>
                 <textarea id="editSiteNotes" placeholder="Code portail, accès, etc.">${escapeHtml(site.notes_acces || '')}</textarea>
               </div>
               <div class="form-group">
                 <label>Position GPS</label>
                 <p class="hint" id="editSiteGeoStatus" style="margin:0 0 8px;">${
                   editSiteGeoCoords
                     ? `Nouvelle position capturée (${editSiteGeoCoords.lat.toFixed(5)}, ${editSiteGeoCoords.lon.toFixed(5)}) — sera enregistrée.`
                     : site.lat != null && site.lon != null
                       ? `Position actuelle : ${site.lat.toFixed(5)}, ${site.lon.toFixed(5)}`
                       : 'Aucune position enregistrée pour ce site.'
                 }</p>
                 <button class="btn btn-secondary" data-action="edit-site-geo-btn" type="button" style="width:100%;">${icon('mapPin', 14)} Mettre à jour avec ma position actuelle</button>
               </div>
               <div class="btn-row" style="margin-top:4px;">
                 <button class="btn" data-action="save-site-info">Enregistrer</button>
                 <button class="btn btn-secondary" data-action="cancel-site-info">Annuler</button>
               </div>`
            : `<div class="site-detail-header">
                 <h3>${escapeHtml(site.name)}</h3>
                 ${lastRonde ? SITE_STATUT_BADGE[lastRonde.statut || 'operationnel'] : ''}
                 <div class="site-detail-header-actions">
                   ${
                     site.lat != null && site.lon != null
                       ? `<a class="icon-btn" href="https://www.google.com/maps/dir/?api=1&destination=${site.lat},${site.lon}" target="_blank" rel="noopener" title="Itinéraire vers ce site" aria-label="Itinéraire">${icon('mapPin', 15)}</a>`
                       : ''
                   }
                   <button class="icon-btn" data-action="edit-site-info" title="Modifier le nom / les notes d'accès" aria-label="Modifier">${icon('pencil', 15)}</button>
                 </div>
               </div>
               ${site.notes_acces ? `<div class="alert warning" style="margin-top:10px;">${escapeHtml(site.notes_acces)}</div>` : ''}
               ${site.needs_review || site.lat == null || site.lon == null ? '<span class="badge review">Position à vérifier</span>' : ''}`
        }
      </div>
    </div>
    ${alertsHtml}
    <div class="card">
      <div class="card-header">${icon('image', 12)} Photos du site</div>
      <div class="card-body">
        ${site.photos === undefined ? `<p class="hint" style="margin:0 0 8px;">Chargement des photos...</p>` : ''}
        <div class="photo-row">
          ${(site.photos || [])
            .map(
              (p) => `<div class="photo-thumb"><img src="${p.url}" data-action="view-site-photo" data-url="${p.url}"><button class="remove-photo" data-action="remove-site-photo" data-photo-id="${p.id}">${icon('xCircle', 11)}</button></div>`
            )
            .join('')}
          <label class="photo-btn">${icon('image', 14)} Ajouter<input type="file" accept="image/*" data-action="add-site-photo"></label>
        </div>
      </div>
    </div>
    <div class="card">
      <div class="card-header">${icon('clipboard', 12)} Commentaires</div>
      <div class="card-body">
        ${site.comments === undefined ? `<p class="hint" style="margin:0 0 8px;">Chargement des commentaires...</p>` : ''}
        ${
          (site.comments || []).length
            ? (site.comments || [])
                .slice()
                .sort((a, b) => new Date(b.date) - new Date(a.date))
                .map((c) => {
                  const meta = `${escapeHtml(c.tech || 'Technicien')} · ${new Date(c.date).toLocaleString('fr-FR', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' })}${c.edited_at ? ' · modifié' : ''}`;
                  if (editingCommentId === c.id) {
                    return `<div class="item" style="margin-bottom:8px;">
                      <div class="item-meta">${meta}</div>
                      <div class="form-group" style="margin:6px 0 0;">
                        <textarea id="editCommentInput" data-comment-id="${c.id}">${escapeHtml(c.text)}</textarea>
                      </div>
                      <div class="btn-row" style="margin-top:6px;">
                        <button class="btn" data-action="save-site-comment" data-comment-id="${c.id}">Enregistrer</button>
                        <button class="btn btn-secondary" data-action="cancel-site-comment">Annuler</button>
                      </div>
                    </div>`;
                  }
                  return `<div class="item" style="margin-bottom:8px;">
                    <div class="item-meta">${meta}</div>
                    <div class="item-body" style="margin-top:2px;">${escapeHtml(c.text)}</div>
                    ${
                      isOwned(c)
                        ? `<button class="btn-ghost" data-action="edit-site-comment" data-comment-id="${c.id}" style="margin-top:2px;">Modifier</button>
                           <button class="btn-ghost" data-action="remove-site-comment" data-comment-id="${c.id}" style="margin-top:2px;">Supprimer</button>`
                        : ''
                    }
                  </div>`;
                })
                .join('')
            : `<p class="hint" style="margin:0 0 10px;">Aucun commentaire pour ce site.</p>`
        }
        <div class="form-group" style="margin:10px 0 0;">
          <textarea id="siteCommentInput" placeholder="Ajouter un commentaire (remarque générale, historique, point de vigilance...)"></textarea>
        </div>
        <button class="btn-secondary" data-action="add-site-comment" style="width:100%;">Ajouter le commentaire</button>
      </div>
    </div>
    <div class="card">
      <div class="card-header">Activité</div>
      <div class="card-body stat-grid">
        <div class="stat-tile"><div class="value">${siteRondes.length}</div><div class="label">Rondes enregistrées</div></div>
        <div class="stat-tile"><div class="value">${openActions}</div><div class="label">Actions ouvertes</div></div>
      </div>
    </div>
    ${posteCard}
    <div class="card">
      <div class="card-header">Historique du site</div>
      <div class="card-body">${historiqueHtml}</div>
    </div>
    ${
      isAxel()
        ? `<div class="card">
            <div class="card-header">${icon('alertTriangle', 12)} Zone sensible</div>
            <div class="card-body">
              <p class="hint" style="margin:0 0 10px;">Réservé à ton compte — pour supprimer un site créé en double (ex. avant la correction de la recherche de site insensible aux espaces).</p>
              <button class="btn-ghost" data-action="delete-site" data-id="${site.id}" style="padding:10px 0;">${icon('trash', 13)} Supprimer définitivement ce site</button>
            </div>
          </div>`
        : ''
    }
  `;
  el.querySelectorAll('.stat-tile .value').forEach(animateCountUp);
}

export function selectSite(id) {
  selectedSiteId = id;
  editingSiteInfo = false;
  editingCommentId = null;
  renderSiteDetail();
}

export function backToSiteList() {
  selectedSiteId = null;
  editingSiteInfo = false;
  editingCommentId = null;
  renderSiteDetail();
}

export function getSelectedSite() {
  return state.substations.find((s) => s.id === selectedSiteId) || null;
}

// ===== EXPORTS PROFESSIONNELS (PDF ronde / rapport hebdomadaire) =====
// Gabarit dédié (pas une capture de l'écran mobile) : couleurs figées en dur
// (indépendantes du thème clair/sombre courant) pour un document imprimable
// cohérent quel que soit le thème actif au moment de l'export.
const REPORT_COLORS = {
  text: '#17171A', muted: '#6B6B72', accent: '#9F1247',
  success: '#1F9D55', successSoft: '#E7F7ED',
  warning: '#B7791F', warningSoft: '#FDF3E3',
  danger: '#C53030', dangerSoft: '#FCEAEA',
  neutralSoft: '#EEEEF0', border: '#E6E6E9', bgAlt: '#F7F7F9',
};

const STATUS_REPORT_LABEL = { ok: 'OK', warning: 'Dégradé', danger: 'Défaillant', na: 'N/A' };

function reportStatusBadge(status) {
  const c = REPORT_COLORS;
  const map = {
    ok: [c.success, c.successSoft], warning: [c.warning, c.warningSoft],
    danger: [c.danger, c.dangerSoft], na: [c.muted, c.neutralSoft],
  };
  const [fg, bg] = map[status] || [c.muted, c.neutralSoft];
  return `<span style="display:inline-block;padding:2px 9px;border-radius:10px;font-size:9.5px;font-weight:700;background:${bg};color:${fg};">${STATUS_REPORT_LABEL[status] || '—'}</span>`;
}

function statutColors(statut) {
  const c = REPORT_COLORS;
  if (statut === 'arret') return [c.danger, c.dangerSoft];
  if (statut === 'reserve') return [c.warning, c.warningSoft];
  return [c.success, c.successSoft];
}

function reportHeader(title, subtitle) {
  const c = REPORT_COLORS;
  return `
    <div style="display:flex;align-items:center;gap:12px;border-bottom:3px solid ${c.accent};padding-bottom:12px;margin-bottom:18px;">
      <div style="width:42px;height:42px;border-radius:11px;background:${c.accent};color:#fff;display:flex;align-items:center;justify-content:center;font-weight:800;font-size:17px;flex:none;">ID</div>
      <div>
        <div style="font-size:16px;font-weight:800;color:${c.text};">${title}</div>
        <div style="font-size:10px;color:${c.muted};">${subtitle}</div>
      </div>
    </div>`;
}

function reportFooter() {
  const c = REPORT_COLORS;
  return `<div style="margin-top:22px;padding-top:8px;border-top:1px solid ${c.border};font-size:8px;color:${c.muted};text-align:center;">
    Généré automatiquement par Ronde V6 — IDEX · ${new Date().toLocaleString('fr-FR')}
  </div>`;
}

function reportSectionTitle(label) {
  return `<div style="font-size:10.5px;font-weight:800;color:${REPORT_COLORS.accent};text-transform:uppercase;letter-spacing:.4px;margin:18px 0 8px;">${label}</div>`;
}

// substation/tech/date/heure/observations : valeurs de la ronde en cours de
// saisie (pas encore forcément enregistrées), passées par l'appelant plutôt
// que relues dans le DOM pour garder ce module découplé du formulaire.
// controls/statut/type/meter* : passés explicitement plutôt que lus dans
// state.controls/state.rondeStatut/etc., pour pouvoir générer le rapport
// d'une ronde ARCHIVÉE (state.rondes), pas seulement de celle en cours de
// saisie dans le formulaire — voir openRondeReportPreview() dans app.js,
// demandé par Axel pour accéder au détail d'une ronde depuis n'importe où.
export function buildRondeReportHtml({
  substation,
  tech,
  date,
  heure,
  observations,
  controls = [],
  statut,
  type,
  meterPuissance,
  meterEnergie,
  meterVolumeValue,
  meterEnergieValue,
}) {
  const c = REPORT_COLORS;
  const statutMeta = RONDE_STATUTS.find((s) => s.id === statut) || RONDE_STATUTS[0];
  const [statutColor, statutBg] = statutColors(statut);
  const typeMeta = RONDE_TYPES.find((t) => t.id === type) || RONDE_TYPES[0];

  // "Relevé de compteur" n'a aucun point de contrôle (voir
  // controlsDefForType() dans state.js) : pas de tableau vide et inutile
  // dans ce cas, la section disparaît simplement.
  const controlsSection = controls.length
    ? `${reportSectionTitle('Contrôles réalisés')}
      <table style="width:100%;border-collapse:collapse;">
        <tr style="background:${c.accent};color:#fff;">
          <th style="text-align:left;padding:7px 8px;font-size:9.5px;">Point de contrôle</th>
          <th style="text-align:left;padding:7px 8px;font-size:9.5px;width:80px;">Statut</th>
          <th style="text-align:left;padding:7px 8px;font-size:9.5px;">Commentaire</th>
        </tr>
        ${controls
          .map(
            (ctrl) => `
          <tr style="border-bottom:1px solid ${c.border};">
            <td style="padding:7px 8px;font-size:10px;color:${c.text};">${escapeHtml(ctrl.label)}</td>
            <td style="padding:7px 8px;">${reportStatusBadge(ctrl.status)}</td>
            <td style="padding:7px 8px;font-size:9.5px;color:${c.muted};">${escapeHtml(ctrl.comment || '—')}</td>
          </tr>`
          )
          .join('')}
      </table>`
    : '';

  const withPhotos = controls.filter((ctrl) => ctrl.photo || ctrl.photoApres);
  const photosHtml = withPhotos.length
    ? `${reportSectionTitle('Photos')}
      <div style="display:flex;flex-wrap:wrap;gap:8px;">
        ${withPhotos
          .map(
            (ctrl) => `
          ${ctrl.photo ? `<div style="width:100px;"><img src="${ctrl.photo}" style="width:100%;border-radius:6px;border:1px solid ${c.border};display:block;"><div style="font-size:7.5px;color:${c.muted};text-align:center;margin-top:2px;">${escapeHtml(ctrl.label)} — avant</div></div>` : ''}
          ${ctrl.photoApres ? `<div style="width:100px;"><img src="${ctrl.photoApres}" style="width:100%;border-radius:6px;border:1px solid ${c.border};display:block;"><div style="font-size:7.5px;color:${c.muted};text-align:center;margin-top:2px;">${escapeHtml(ctrl.label)} — après</div></div>` : ''}`
          )
          .join('')}
      </div>`
    : '';

  // Compteur (photos puissance/énergie + volume/énergie) : existait déjà
  // dans l'appli (sa propre carte "Compteur" sur l'onglet Ronde) mais
  // n'avait jamais été ajouté au compte-rendu — demandé par et pour MES
  // chaud/froid, Coupure chaud/froid et Relevé de compteur.
  const meterValueRow = (label, value, unit) =>
    value != null && value !== ''
      ? `<tr><td style="padding:3px 10px 3px 0;font-size:9.5px;font-weight:700;color:${c.muted};width:140px;">${label}</td><td style="padding:3px 0;font-size:10.5px;color:${c.text};">${escapeHtml(String(value))} ${unit}</td></tr>`
      : '';
  const meterPhotos = [
    meterPuissance ? { url: meterPuissance, label: 'Puissance' } : null,
    meterEnergie ? { url: meterEnergie, label: 'Énergie' } : null,
  ].filter(Boolean);
  const meterValuesHtml = `${meterValueRow('Volume du compteur', meterVolumeValue, 'm³')}${meterValueRow('Énergie', meterEnergieValue, 'MWh')}`;
  const meterSection = RONDE_TYPES_WITH_METER_PHOTOS.includes(type)
    ? `${reportSectionTitle('Compteur')}
      ${
        meterPhotos.length
          ? `<div style="display:flex;flex-wrap:wrap;gap:8px;margin-bottom:8px;">
              ${meterPhotos.map((p) => `<div style="width:120px;"><img src="${p.url}" style="width:100%;border-radius:6px;border:1px solid ${c.border};display:block;"><div style="font-size:7.5px;color:${c.muted};text-align:center;margin-top:2px;">${p.label}</div></div>`).join('')}
            </div>`
          : ''
      }
      ${meterValuesHtml ? `<table style="width:100%;border-collapse:collapse;">${meterValuesHtml}</table>` : ''}`
    : '';

  return `
    <div style="font-family:Arial,sans-serif;padding:6px;background:#fff;">
      ${reportHeader('Compte-rendu de ronde', "Ronde V6 — IDEX · Sites d'échange de chauffage urbain")}
      <table style="width:100%;border-collapse:collapse;margin-bottom:8px;">
        <tr><td style="padding:4px 10px 4px 0;font-size:9.5px;font-weight:700;color:${c.muted};width:120px;">Site</td><td style="padding:4px 0;font-size:11px;font-weight:700;color:${c.text};">${escapeHtml(substation ? substation.name : '—')}</td></tr>
        <tr><td style="padding:4px 10px 4px 0;font-size:9.5px;font-weight:700;color:${c.muted};">Type d'intervention</td><td style="padding:4px 0;font-size:10.5px;color:${c.text};">${escapeHtml(typeMeta.label)}</td></tr>
        <tr><td style="padding:4px 10px 4px 0;font-size:9.5px;font-weight:700;color:${c.muted};">Date / heure</td><td style="padding:4px 0;font-size:10.5px;color:${c.text};">${formatDateFr(date)}${heure ? ' — ' + heure : ''}</td></tr>
        <tr><td style="padding:4px 10px 4px 0;font-size:9.5px;font-weight:700;color:${c.muted};">Intervenant</td><td style="padding:4px 0;font-size:10.5px;color:${c.text};">${escapeHtml(tech || '—')}</td></tr>
        <tr><td style="padding:4px 10px 4px 0;font-size:9.5px;font-weight:700;color:${c.muted};">Statut à l'issue</td><td style="padding:4px 0;"><span style="display:inline-block;padding:3px 10px;border-radius:10px;font-size:10px;font-weight:700;background:${statutBg};color:${statutColor};">${statutMeta.label}</span></td></tr>
      </table>

      ${controlsSection}
      ${meterSection}

      ${reportSectionTitle('Observations')}
      <div style="font-size:10px;background:${c.bgAlt};border:1px solid ${c.border};border-radius:8px;padding:10px 12px;min-height:20px;color:${c.text};white-space:pre-wrap;">${escapeHtml(observations) || '—'}</div>

      ${photosHtml}
      ${reportFooter()}
    </div>`;
}

export function buildWeeklyReportHtml() {
  const c = REPORT_COLORS;
  const now = Date.now();
  const rondesWeek = state.rondes
    .filter((r) => {
      if (!r.date) return false;
      const diff = (now - new Date(r.date).getTime()) / 86400000;
      return diff >= 0 && diff <= 7;
    })
    .sort((a, b) => (b.ts || 0) - (a.ts || 0));

  const anomaliesCount = rondesWeek.reduce(
    (sum, r) => sum + (r.controls || []).filter((ct) => ct.status === 'warning' || ct.status === 'danger').length,
    0
  );
  const sitesVisited = new Set(rondesWeek.map((r) => r.substation_id)).size;
  const SEVERITY_ORDER_R = { danger: 0, warning: 1, none: 2 };
  const actionsPending = state.actions
    .filter((a) => !a.done)
    .sort((a, b) => (SEVERITY_ORDER_R[a.severity] ?? 2) - (SEVERITY_ORDER_R[b.severity] ?? 2));

  const statTile = (value, label) => `
    <div style="flex:1;background:${c.bgAlt};border:1px solid ${c.border};border-radius:8px;padding:12px 6px;text-align:center;">
      <div style="font-size:20px;font-weight:800;color:${c.accent};">${value}</div>
      <div style="font-size:8.5px;color:${c.muted};margin-top:2px;">${label}</div>
    </div>`;

  const rondesRows = rondesWeek
    .map((r) => {
      const s = state.substations.find((x) => x.id === r.substation_id);
      const anomalies = (r.controls || []).filter((ct) => ct.status === 'warning' || ct.status === 'danger').length;
      const statutMeta = RONDE_STATUTS.find((st) => st.id === (r.statut || 'operationnel')) || RONDE_STATUTS[0];
      const [statutColor, statutBg] = statutColors(r.statut);
      const typeMeta = RONDE_TYPES.find((t) => t.id === (r.type || 'ronde')) || RONDE_TYPES[0];
      return `<tr style="border-bottom:1px solid ${c.border};">
        <td style="padding:6px 8px;font-size:9.5px;color:${c.muted};white-space:nowrap;">${formatDateFr(r.date)}</td>
        <td style="padding:6px 8px;font-size:10px;color:${c.text};">${escapeHtml(s ? s.name : r.substation_id)}</td>
        <td style="padding:6px 8px;font-size:9px;color:${c.muted};">${escapeHtml(typeMeta.label)}</td>
        <td style="padding:6px 8px;font-size:9.5px;color:${c.muted};">${escapeHtml(r.tech || '—')}</td>
        <td style="padding:6px 8px;"><span style="display:inline-block;padding:2px 8px;border-radius:9px;font-size:8.5px;font-weight:700;background:${statutBg};color:${statutColor};">${statutMeta.label}</span></td>
        <td style="padding:6px 8px;font-size:9.5px;text-align:center;color:${anomalies ? c.danger : c.muted};font-weight:${anomalies ? '700' : '400'};">${anomalies || '—'}</td>
      </tr>`;
    })
    .join('');

  const SEVERITY_LABEL = { danger: 'Urgent', warning: 'À surveiller', none: 'Info' };
  const actionsRows = actionsPending
    .map((a) => {
      const sevColor = a.severity === 'danger' ? c.danger : a.severity === 'warning' ? c.warning : c.muted;
      const sevBg = a.severity === 'danger' ? c.dangerSoft : a.severity === 'warning' ? c.warningSoft : c.neutralSoft;
      // Étiquette claire ("Fuite") en tête quand on peut la retrouver —
      // fonctionne même pour une action créée avant CONTROL_PROBLEM_LABEL,
      // voir controlIdFromActionId().
      const problem = a.source === 'ronde' ? CONTROL_PROBLEM_LABEL[controlIdFromActionId(a.id)] : null;
      return `<tr style="border-bottom:1px solid ${c.border};">
        <td style="padding:6px 8px;"><span style="display:inline-block;padding:2px 8px;border-radius:9px;font-size:8.5px;font-weight:700;background:${sevBg};color:${sevColor};">${SEVERITY_LABEL[a.severity] || a.severity}</span></td>
        <td style="padding:6px 8px;font-size:9.5px;color:${c.text};">${problem ? `<span style="display:inline-block;padding:1px 7px;border-radius:8px;font-size:8px;font-weight:800;background:${c.danger};color:#fff;margin-right:5px;">${escapeHtml(problem)}</span>` : ''}${escapeHtml(a.text)}</td>
        <td style="padding:6px 8px;font-size:9px;color:${c.muted};white-space:nowrap;">${escapeHtml(a.tech || '—')}</td>
      </tr>`;
    })
    .join('');

  const periodeDebut = formatDateFr(new Date(now - 7 * 86400000).toISOString().slice(0, 10));
  const periodeFin = formatDateFr(new Date(now).toISOString().slice(0, 10));

  return `
    <div style="font-family:Arial,sans-serif;padding:6px;background:#fff;">
      ${reportHeader('Rapport hebdomadaire', `Ronde V6 — IDEX · Semaine du ${periodeDebut} au ${periodeFin}`)}

      <div style="display:flex;gap:10px;margin-bottom:6px;">
        ${statTile(rondesWeek.length, 'Rondes effectuées')}
        ${statTile(sitesVisited, 'Sites visités')}
        ${statTile(anomaliesCount, 'Anomalies relevées')}
        ${statTile(actionsPending.length, 'Actions en attente')}
      </div>

      ${reportSectionTitle('Rondes de la semaine')}
      ${
        rondesWeek.length
          ? `<table style="width:100%;border-collapse:collapse;">
        <tr style="background:${c.accent};color:#fff;">
          <th style="text-align:left;padding:7px 8px;font-size:9px;">Date</th>
          <th style="text-align:left;padding:7px 8px;font-size:9px;">Site</th>
          <th style="text-align:left;padding:7px 8px;font-size:9px;">Type</th>
          <th style="text-align:left;padding:7px 8px;font-size:9px;">Intervenant</th>
          <th style="text-align:left;padding:7px 8px;font-size:9px;">Statut</th>
          <th style="text-align:center;padding:7px 8px;font-size:9px;">Anomalies</th>
        </tr>
        ${rondesRows}
      </table>`
          : `<div style="font-size:10px;color:${c.muted};">Aucune ronde sur les 7 derniers jours.</div>`
      }

      ${reportSectionTitle(`Actions en attente (${actionsPending.length})`)}
      ${
        actionsPending.length
          ? `<table style="width:100%;border-collapse:collapse;">
        <tr style="background:${c.accent};color:#fff;">
          <th style="text-align:left;padding:7px 8px;font-size:9px;width:100px;">Gravité</th>
          <th style="text-align:left;padding:7px 8px;font-size:9px;">Description</th>
          <th style="text-align:left;padding:7px 8px;font-size:9px;width:90px;">Intervenant</th>
        </tr>
        ${actionsRows}
      </table>`
          : `<div style="font-size:10px;color:${c.muted};">Aucune action en attente.</div>`
      }

      ${reportFooter()}
    </div>`;
}

const MES_STATUS_REPORT_LABEL = { ok: 'OK', nok: 'NOK', na: 'N/A' };

function mesStatusBadge(status) {
  const c = REPORT_COLORS;
  const map = { ok: [c.success, c.successSoft], nok: [c.danger, c.dangerSoft], na: [c.muted, c.neutralSoft] };
  const [fg, bg] = map[status] || [c.muted, c.neutralSoft];
  return `<span style="display:inline-block;padding:2px 9px;border-radius:10px;font-size:9.5px;font-weight:700;background:${bg};color:${fg};">${MES_STATUS_REPORT_LABEL[status] || '—'}</span>`;
}

// Fiche de mise en service détaillée (demandée par Axel : "le but est d'avoir
// une fiche qu'on peut extraire ... pour voir ce qui est check et ce qui ne
// l'est pas") — même principe que buildRondeReportHtml/buildWeeklyReportHtml,
// réutilise la même modale d'aperçu + export PDF.
export function buildMesReportHtml(session, substation) {
  const c = REPORT_COLORS;
  const poste = session.poste || {};
  const cas = CAS_POSTE_TYPES.find((ct) => String(ct.cas) === String(poste.cas_poste));
  const checks = session.checks || [];
  const okCount = checks.filter((p) => p.status === 'ok').length;
  const nokCount = checks.filter((p) => p.status === 'nok').length;
  const naCount = checks.filter((p) => p.status === 'na').length;

  const echRows = (poste.echangeurs || [])
    .map(
      (e, i) => `
    <tr style="border-bottom:1px solid ${c.border};">
      <td style="padding:6px 8px;font-size:9.5px;color:${c.text};">Éch. ${i + 1} (${e.type_boucle === 'glacee' ? 'eau glacée' : 'eau chaude'})</td>
      <td style="padding:6px 8px;font-size:9px;color:${c.muted};">${escapeHtml(e.puissance_nominale || '—')} kW</td>
      <td style="padding:6px 8px;font-size:9px;color:${c.muted};">${escapeHtml(e.debit_nominal || '—')} m³/h</td>
      <td style="padding:6px 8px;font-size:9px;color:${c.muted};">${escapeHtml(e.t_aller_nominale || '—')} / ${escapeHtml(e.t_retour_nominale || '—')} °C</td>
      <td style="padding:6px 8px;font-size:9px;color:${c.muted};">${escapeHtml(e.n_contrat || '—')}</td>
      <td style="padding:6px 8px;font-size:9px;color:${c.muted};">${escapeHtml(e.type_compteur || '—')}</td>
    </tr>`
    )
    .join('');

  const byCategory = {};
  checks.forEach((p) => {
    if (!byCategory[p.category]) byCategory[p.category] = [];
    byCategory[p.category].push(p);
  });
  const checksHtml = Object.entries(byCategory)
    .map(
      ([category, points]) => `
    ${reportSectionTitle(category)}
    <table style="width:100%;border-collapse:collapse;margin-bottom:4px;">
      <tr style="background:${c.accent};color:#fff;">
        <th style="text-align:left;padding:6px 8px;font-size:9px;">Point</th>
        <th style="text-align:left;padding:6px 8px;font-size:9px;width:60px;">Statut</th>
        <th style="text-align:left;padding:6px 8px;font-size:9px;width:90px;">Valeur</th>
        <th style="text-align:left;padding:6px 8px;font-size:9px;">Commentaire</th>
      </tr>
      ${points
        .map(
          (p) => `
        <tr style="border-bottom:1px solid ${c.border};">
          <td style="padding:6px 8px;font-size:9.5px;color:${c.text};">${escapeHtml(p.label)}</td>
          <td style="padding:6px 8px;">${mesStatusBadge(p.status)}</td>
          <td style="padding:6px 8px;font-size:9px;color:${c.muted};">${escapeHtml(p.valeur || '—')}</td>
          <td style="padding:6px 8px;font-size:9px;color:${c.muted};">${escapeHtml(p.commentaire || '—')}</td>
        </tr>`
        )
        .join('')}
    </table>`
    )
    .join('');

  return `
    <div style="font-family:Arial,sans-serif;padding:6px;background:#fff;">
      ${reportHeader('Fiche de mise en service', "Ronde V6 — IDEX · Sites d'échange de chauffage urbain")}
      <table style="width:100%;border-collapse:collapse;margin-bottom:8px;">
        <tr><td style="padding:4px 10px 4px 0;font-size:9.5px;font-weight:700;color:${c.muted};width:140px;">Site</td><td style="padding:4px 0;font-size:11px;font-weight:700;color:${c.text};">${escapeHtml(substation ? substation.name : '—')}</td></tr>
        <tr><td style="padding:4px 10px 4px 0;font-size:9.5px;font-weight:700;color:${c.muted};">Date</td><td style="padding:4px 0;font-size:10.5px;color:${c.text};">${escapeHtml(session.date || '—')}</td></tr>
        <tr><td style="padding:4px 10px 4px 0;font-size:9.5px;font-weight:700;color:${c.muted};">Intervenant IDEX</td><td style="padding:4px 0;font-size:10.5px;color:${c.text};">${escapeHtml(session.tech || '—')}</td></tr>
        <tr><td style="padding:4px 10px 4px 0;font-size:9.5px;font-weight:700;color:${c.muted};">Représentant client</td><td style="padding:4px 0;font-size:10.5px;color:${c.text};">${escapeHtml(poste.representant_client || '—')}</td></tr>
        <tr><td style="padding:4px 10px 4px 0;font-size:9.5px;font-weight:700;color:${c.muted};">Type de poste</td><td style="padding:4px 0;font-size:10.5px;color:${c.text};">${cas ? `${cas.code} — ${escapeHtml(cas.designation)}` : '—'}</td></tr>
        <tr><td style="padding:4px 10px 4px 0;font-size:9.5px;font-weight:700;color:${c.muted};">Résultat</td><td style="padding:4px 0;font-size:10px;">${okCount} OK · ${nokCount} NOK · ${naCount} N/A</td></tr>
      </table>

      ${reportSectionTitle('Configuration du poste')}
      <table style="width:100%;border-collapse:collapse;">
        <tr style="background:${c.accent};color:#fff;">
          <th style="text-align:left;padding:6px 8px;font-size:9px;">Échangeur</th>
          <th style="text-align:left;padding:6px 8px;font-size:9px;">Puissance</th>
          <th style="text-align:left;padding:6px 8px;font-size:9px;">Débit</th>
          <th style="text-align:left;padding:6px 8px;font-size:9px;">T° aller/retour</th>
          <th style="text-align:left;padding:6px 8px;font-size:9px;">N° contrat</th>
          <th style="text-align:left;padding:6px 8px;font-size:9px;">Compteur</th>
        </tr>
        ${echRows || `<tr><td colspan="6" style="padding:6px 8px;font-size:9.5px;color:${c.muted};">Aucun échangeur renseigné</td></tr>`}
      </table>

      ${checksHtml}

      ${reportSectionTitle('Notes')}
      <div style="font-size:10px;background:${c.bgAlt};border:1px solid ${c.border};border-radius:8px;padding:10px 12px;min-height:20px;color:${c.text};white-space:pre-wrap;">${escapeHtml(session.notes) || '—'}</div>

      ${reportFooter()}
    </div>`;
}
