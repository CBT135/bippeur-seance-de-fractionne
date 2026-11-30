'use strict';
/* Bippeur fractionné
 * Toute la séance est pré-rendue dans un fichier WAV (bips + voix) puis lue par un élément <audio>.
 * Le lecteur média du téléphone continue de jouer écran verrouillé, contrairement aux minuteries JS
 * ou à la synthèse vocale du navigateur, qui sont suspendues en veille.
 */

const SR = 16000;            // fréquence d'échantillonnage du rendu
const VOIX_DELAI = 0.75;     // s après le top avant l'annonce vocale
const VOIX_ESPACE = 0.07;    // s entre deux mots concaténés
const VOIX_PAUSE = 0.45;     // s de pause entre l'étape (« Course ») et sa durée
const FIN_QUEUE = 4;         // s de silence après la fin
const NB_BIPS = 3;          // bips de décompte avant le top
const DUREE_MIN = 5;         // s, durée minimale d'une étape
const CLE_CFG = 'bippeur.config';
const CLE_SEANCES = 'bippeur.seances';

const $ = (s, r = document) => r.querySelector(s);

/* ------------------------------------------------------------------ Configuration */

const CFG_DEFAUT = {
  delai: 10,
  echauffement: 15 * 60,
  series: [{ reps: 10, course: 30, recup: 30, recupApres: 3 * 60 }],
  recupFinale: 10 * 60,
  annonceSerie: true,
  wakelock: true,
};

let cfg = chargerConfig();

function chargerConfig() {
  try {
    const c = JSON.parse(localStorage.getItem(CLE_CFG));
    if (c && Array.isArray(c.series) && c.series.length) return { ...CFG_DEFAUT, ...c };
  } catch (e) { /* stockage indisponible */ }
  return structuredClone(CFG_DEFAUT);
}
function sauverConfig() {
  try { localStorage.setItem(CLE_CFG, JSON.stringify(cfg)); } catch (e) { /* ignore */ }
}
function lireSeances() {
  try { return JSON.parse(localStorage.getItem(CLE_SEANCES)) || {}; } catch (e) { return {}; }
}
function ecrireSeances(s) {
  try { localStorage.setItem(CLE_SEANCES, JSON.stringify(s)); } catch (e) { /* ignore */ }
}

/* ------------------------------------------------------------------ Formatage */

function fmt(sec) {
  sec = Math.max(0, Math.round(sec));
  const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = sec % 60;
  return h ? `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}` : `${m}:${String(s).padStart(2, '0')}`;
}
function fmtLong(sec) {
  const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = sec % 60;
  const p = [];
  if (h) p.push(`${h} h`);
  if (m) p.push(`${m} min`);
  if (s || !p.length) p.push(`${s} s`);
  return p.join(' ');
}

/* ------------------------------------------------------------------ Plan de séance */

function clipsDuree(sec) {
  const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = sec % 60;
  const c = [];
  if (h) c.push('n' + h, h > 1 ? 'heures' : 'heure');
  if (m) c.push('n' + m, m > 1 ? 'minutes' : 'minute');
  if (s) c.push('n' + s, s > 1 ? 'secondes' : 'seconde');
  return c;
}

function construirePlan(c) {
  const etapes = [];
  let t = Math.max(c.delai, 6); // au moins 6 s pour placer le décompte du premier départ
  const ajoute = (type, label, duree, annonce, detail = '') => {
    duree = Math.max(DUREE_MIN, Math.round(duree));
    etapes.push({ type, label, detail, debut: t, duree, annonce: [...annonce, '|', ...clipsDuree(duree)] });
    t += duree;
  };
  if (c.echauffement > 0) ajoute('echauffement', 'Échauffement', c.echauffement, ['echauffement']);
  const nbS = c.series.length;
  c.series.forEach((s, i) => {
    for (let j = 0; j < s.reps; j++) {
      const pre = (j === 0 && nbS > 1 && c.annonceSerie && i < 20) ? ['serie' + (i + 1)] : [];
      const det = (nbS > 1 ? `Série ${i + 1}/${nbS} · ` : '') + `Fraction ${j + 1}/${s.reps}`;
      ajoute('course', 'Course', s.course, [...pre, 'course'], det);
      // la dernière récupération de chaque série est ignorée
      if (j < s.reps - 1) ajoute('recup', 'Récupération', s.recup, ['recuperation'], det);
    }
    if (i < nbS - 1 && s.recupApres > 0) {
      ajoute('recup-series', 'Récupération entre séries', s.recupApres, ['recup_series'], `Avant la série ${i + 2}/${nbS}`);
    }
  });
  if (c.recupFinale > 0) ajoute('recup-finale', 'Récupération finale', c.recupFinale, ['recup_finale']);
  const fin = t;
  return { etapes, fin, total: fin + FIN_QUEUE };
}

/* ------------------------------------------------------------------ Voix (sprite WAV) */

let voix = null; // { pcm: Float32Array, clips: {cle: [debut, longueur]} }

async function chargerVoix() {
  const [buf, meta] = await Promise.all([
    fetch('audio/voix.wav').then(r => r.arrayBuffer()),
    fetch('audio/voix.json').then(r => r.json()),
  ]);
  const dv = new DataView(buf);
  let off = 12, dataOff = -1, dataLen = 0;
  while (off + 8 <= dv.byteLength) {
    const id = String.fromCharCode(dv.getUint8(off), dv.getUint8(off + 1), dv.getUint8(off + 2), dv.getUint8(off + 3));
    const len = dv.getUint32(off + 4, true);
    if (id === 'data') { dataOff = off + 8; dataLen = len; break; }
    off += 8 + len + (len & 1);
  }
  if (dataOff < 0) throw new Error('voix.wav invalide');
  const n = Math.min(dataLen, dv.byteLength - dataOff) >> 1;
  const pcm = new Float32Array(n);
  for (let i = 0; i < n; i++) pcm[i] = dv.getInt16(dataOff + 2 * i, true) / 32768;
  // normalisation de chaque mot à 0,98 crête : volume maximal
  for (const [d, l] of Object.values(meta.clips)) {
    let pic = 0;
    for (let i = d; i < d + l; i++) pic = Math.max(pic, Math.abs(pcm[i]));
    if (pic > 0) { const g = 0.98 / pic; for (let i = d; i < d + l; i++) pcm[i] *= g; }
  }
  voix = { pcm, clips: meta.clips };
}

/* ------------------------------------------------------------------ Synthèse des bips */

// Onde carrée à bande limitée (harmoniques impaires sous Nyquist) : timbre perçant, très audible dehors.
function bip(freq, duree, amp) {
  const n = Math.round(duree * SR), out = new Float32Array(n);
  const harm = [];
  for (let k = 1; k * freq < SR * 0.45; k += 2) harm.push(k);
  let norm = 0;
  for (const k of harm) norm += 1 / k;
  const att = Math.round(0.004 * SR), rel = Math.round(0.012 * SR);
  for (let i = 0; i < n; i++) {
    let v = 0;
    const ph = 2 * Math.PI * freq * i / SR;
    for (const k of harm) v += Math.sin(k * ph) / k;
    v = v / norm * 1.35; // léger écrêtage doux pour gonfler le niveau perçu
    v = Math.tanh(v);
    const env = Math.min(1, i / att, (n - i) / rel);
    out[i] = v * env * amp;
  }
  return out;
}

let SONS = null;
function sons() {
  if (!SONS) {
    const court = bip(880, 0.18, 0.97);
    const top1 = bip(1000, 0.25, 0.97);
    const top2 = bip(1320, 0.45, 0.97);
    const top = new Float32Array(top1.length + top2.length);
    top.set(top1); top.set(top2, top1.length);
    SONS = { court, top };
  }
  return SONS;
}

/* ------------------------------------------------------------------ Rendu WAV 8 bits */

function enteteWav(nEch) {
  const h = new DataView(new ArrayBuffer(44));
  const ecr = (o, s) => { for (let i = 0; i < 4; i++) h.setUint8(o + i, s.charCodeAt(i)); };
  ecr(0, 'RIFF'); h.setUint32(4, 36 + nEch, true); ecr(8, 'WAVE');
  ecr(12, 'fmt '); h.setUint32(16, 16, true); h.setUint16(20, 1, true); h.setUint16(22, 1, true);
  h.setUint32(24, SR, true); h.setUint32(28, SR, true); h.setUint16(32, 1, true); h.setUint16(34, 8, true);
  ecr(36, 'data'); h.setUint32(40, nEch, true);
  return new Uint8Array(h.buffer);
}

// Rendu en float sur une zone de travail, puis quantification 8 bits (PCM non signé, 128 = silence).
function rendre(evenements, dureeTotale) {
  const n = Math.ceil(dureeTotale * SR);
  const out = new Uint8Array(44 + n);
  out.set(enteteWav(n));
  out.fill(128, 44);
  // regroupe les événements proches pour les mixer ensemble en float (pas de double quantification)
  evenements.sort((a, b) => a.t - b.t);
  let i = 0;
  while (i < evenements.length) {
    let debut = Math.max(0, Math.round(evenements[i].t * SR));
    let fin = debut;
    const groupe = [];
    while (i < evenements.length) {
      const e = evenements[i], d = Math.max(0, Math.round(e.t * SR));
      if (groupe.length && d > fin) break;
      groupe.push([d, e.s]);
      fin = Math.max(fin, d + e.s.length);
      i++;
    }
    fin = Math.min(fin, n);
    const zone = new Float32Array(fin - debut);
    for (const [d, s] of groupe) {
      const o = d - debut;
      for (let k = 0; k < s.length && o + k < zone.length; k++) zone[o + k] += s[k];
    }
    for (let k = 0; k < zone.length; k++) {
      const v = Math.max(-1, Math.min(1, zone[k]));
      out[44 + debut + k] = Math.max(0, Math.min(255, Math.round(128 + v * 127)));
    }
  }
  return new Blob([out], { type: 'audio/wav' });
}

// '|' dans la liste des clés insère une pause plus longue
function phrase(cles) {
  const esp = Math.round(VOIX_ESPACE * SR), pause = Math.round(VOIX_PAUSE * SR);
  const morceaux = [];
  for (const c of cles) {
    if (c === '|') { if (morceaux.length) morceaux[morceaux.length - 1].apres = pause; }
    else if (voix.clips[c]) morceaux.push({ clip: voix.clips[c], apres: esp });
  }
  if (!morceaux.length) return new Float32Array(0);
  morceaux[morceaux.length - 1].apres = 0;
  const n = morceaux.reduce((a, m) => a + m.clip[1] + m.apres, 0);
  const out = new Float32Array(n);
  let o = 0;
  for (const { clip: [d, l], apres } of morceaux) { out.set(voix.pcm.subarray(d, d + l), o); o += l + apres; }
  return out;
}

function evenementsTop(t, cles, ev) {
  const { court, top } = sons();
  for (let k = NB_BIPS; k >= 1; k--) if (t - k >= 0) ev.push({ t: t - k, s: court });
  ev.push({ t, s: top });
  if (cles && cles.length) ev.push({ t: t + VOIX_DELAI, s: phrase(cles) });
}

function rendreSeance(plan) {
  const ev = [];
  for (const e of plan.etapes) evenementsTop(e.debut, e.annonce, ev);
  evenementsTop(plan.fin, ['fin'], ev);
  return rendre(ev, plan.total);
}

function rendreTest() {
  const ev = [];
  evenementsTop(5.3, ['course', '|', ...clipsDuree(90)], ev);
  return rendre(ev, 10);
}

/* ------------------------------------------------------------------ Interface : durées */

function creerDuree(span, obj, cle) {
  span.innerHTML = '';
  const v = obj[cle] || 0;
  const vals = [Math.floor(v / 3600), Math.floor((v % 3600) / 60), v % 60];
  const unites = ['h', 'min', 's'];
  const inputs = vals.map((val, k) => {
    const inp = document.createElement('input');
    inp.type = 'number'; inp.inputMode = 'numeric'; inp.min = 0; inp.max = k ? 59 : 9;
    inp.value = val;
    inp.setAttribute('aria-label', unites[k]);
    const u = document.createElement('i'); u.textContent = unites[k];
    span.append(inp, u);
    return inp;
  });
  const maj = () => {
    const [h, m, s] = inputs.map(x => Math.max(0, parseInt(x.value, 10) || 0));
    obj[cle] = h * 3600 + m * 60 + s;
    rafraichirResume();
  };
  inputs.forEach(x => {
    x.addEventListener('input', maj);
    x.addEventListener('focus', () => x.select());
    x.addEventListener('blur', () => { x.value = Math.max(0, parseInt(x.value, 10) || 0); });
  });
}

function rendreSeries() {
  const box = $('#series');
  box.innerHTML = '';
  cfg.series.forEach((s, i) => {
    const el = $('#tpl-serie').content.firstElementChild.cloneNode(true);
    $('.num', el).textContent = cfg.series.length > 1 ? `${i + 1}/${cfg.series.length}` : '';
    const reps = $('.reps', el);
    reps.value = s.reps;
    const setReps = v => { s.reps = Math.max(1, Math.min(99, v || 1)); reps.value = s.reps; rafraichirResume(); };
    reps.addEventListener('input', () => { const v = parseInt(reps.value, 10); if (v > 0) { s.reps = Math.min(99, v); rafraichirResume(); } });
    reps.addEventListener('blur', () => setReps(parseInt(reps.value, 10)));
    $('.moins', el).onclick = e => { e.preventDefault(); setReps(s.reps - 1); };
    $('.plus', el).onclick = e => { e.preventDefault(); setReps(s.reps + 1); };
    el.querySelectorAll('.duree').forEach(sp => creerDuree(sp, s, sp.dataset.cle));
    $('.apres', el).hidden = i === cfg.series.length - 1;
    $('.recup', el).hidden = s.reps < 2;
    $('.supprimer', el).hidden = cfg.series.length === 1;
    $('.supprimer', el).onclick = () => { cfg.series.splice(i, 1); rendreSeries(); };
    $('.dupliquer', el).onclick = () => { cfg.series.splice(i + 1, 0, { ...s }); rendreSeries(); };
    box.append(el);
  });
  rafraichirResume();
}

function rendreConfig() {
  document.querySelectorAll('#ecran-config > .carte .duree').forEach(sp => creerDuree(sp, cfg, sp.dataset.cle));
  $('#opt-wakelock').checked = cfg.wakelock;
  $('#opt-serie').checked = cfg.annonceSerie;
  rendreSeries();
}

function rafraichirResume() {
  // masque la récup intra-série quand 1 seule répétition
  document.querySelectorAll('#series .serie').forEach((el, i) => {
    const s = cfg.series[i];
    if (s) $('.recup', el).hidden = s.reps < 2;
  });
  const plan = construirePlan(cfg);
  const nbFractions = cfg.series.reduce((a, s) => a + s.reps, 0);
  const tempsCourse = cfg.series.reduce((a, s) => a + s.reps * Math.max(DUREE_MIN, s.course), 0);
  const descr = cfg.series.map(s => `${s.reps} × ${fmt(s.course)}/${fmt(s.recup)}`).join(' + ');
  $('#resume').innerHTML =
    `<div><strong>${fmtLong(plan.fin - Math.max(cfg.delai, 6))}</strong> de séance</div>` +
    `<div>${descr}</div>` +
    `<div>${nbFractions} fraction${nbFractions > 1 ? 's' : ''} · ${fmtLong(tempsCourse)} de course rapide</div>`;
  sauverConfig();
}

/* ------------------------------------------------------------------ Séances enregistrées */

function rendreListeSeances(sel = '') {
  const s = lireSeances(), select = $('#sel-seance');
  select.innerHTML = '<option value="">— Séance non enregistrée —</option>';
  Object.keys(s).sort((a, b) => a.localeCompare(b, 'fr')).forEach(nom => {
    const o = document.createElement('option'); o.value = o.textContent = nom; select.append(o);
  });
  select.value = sel;
}
$('#sel-seance').addEventListener('change', e => {
  const s = lireSeances()[e.target.value];
  if (!s) return;
  cfg = { ...CFG_DEFAUT, ...structuredClone(s), wakelock: cfg.wakelock };
  $('#nom-seance').value = e.target.value;
  rendreConfig();
});
$('#btn-enregistrer').addEventListener('click', () => {
  const nom = $('#nom-seance').value.trim();
  if (!nom) { $('#nom-seance').focus(); return; }
  const s = lireSeances(); s[nom] = structuredClone(cfg); ecrireSeances(s);
  rendreListeSeances(nom);
});
$('#btn-supprimer-seance').addEventListener('click', () => {
  const nom = $('#sel-seance').value;
  if (!nom || !confirm(`Supprimer la séance « ${nom} » ?`)) return;
  const s = lireSeances(); delete s[nom]; ecrireSeances(s);
  rendreListeSeances(); $('#nom-seance').value = '';
});
$('#btn-ajout-serie').addEventListener('click', () => {
  const der = cfg.series[cfg.series.length - 1];
  cfg.series.push({ ...der });
  rendreSeries();
});
$('#opt-wakelock').addEventListener('change', e => { cfg.wakelock = e.target.checked; sauverConfig(); });
$('#opt-serie').addEventListener('change', e => { cfg.annonceSerie = e.target.checked; sauverConfig(); });

/* ------------------------------------------------------------------ Lecture */

const lecteur = $('#lecteur');
let planCourant = null, urlCourante = null, minuterie = null, verrou = null, enTest = false;

function charger(blob) {
  if (urlCourante) URL.revokeObjectURL(urlCourante);
  urlCourante = URL.createObjectURL(blob);
  lecteur.src = urlCourante;
  lecteur.volume = 1;
}

$('#btn-test').addEventListener('click', () => {
  if (!voix) return;
  enTest = true; planCourant = null;
  charger(rendreTest());
  lecteur.play().catch(err => alert('Lecture impossible : ' + err.message));
});

$('#btn-go').addEventListener('click', () => {
  if (!voix) return;
  enTest = false;
  planCourant = construirePlan(cfg);
  charger(rendreSeance(planCourant)); // synchrone : play() reste dans le geste utilisateur (iOS)
  lecteur.play().then(() => {
    afficherSeance(true);
    mediaSession();
    verrouEcran();
  }).catch(err => alert('Lecture impossible : ' + err.message));
});

$('#btn-pause').addEventListener('click', () => {
  if (lecteur.paused) lecteur.play(); else lecteur.pause();
});
$('#btn-stop').addEventListener('click', () => {
  if (!lecteur.paused && !confirm('Arrêter la séance ?')) return;
  arreter();
});

function arreter() {
  lecteur.pause();
  lecteur.removeAttribute('src'); lecteur.load();
  if (urlCourante) { URL.revokeObjectURL(urlCourante); urlCourante = null; }
  planCourant = null;
  libererVerrou();
  if ('mediaSession' in navigator) navigator.mediaSession.playbackState = 'none';
  afficherSeance(false);
}

lecteur.addEventListener('play', () => { $('#btn-pause').textContent = '⏸ Pause'; verrouEcran(); });
lecteur.addEventListener('pause', () => { $('#btn-pause').textContent = '▶ Reprendre'; });
lecteur.addEventListener('ended', () => {
  if (enTest) return;
  $('#btn-pause').textContent = '▶ Rejouer';
  libererVerrou();
});

function mediaSession() {
  if (!('mediaSession' in navigator)) return;
  const ms = navigator.mediaSession;
  ms.metadata = new MediaMetadata({
    title: 'Séance de fractionné',
    artist: cfg.series.map(s => `${s.reps} × ${fmt(s.course)}/${fmt(s.recup)}`).join(' + '),
    album: 'Bippeur',
    artwork: [{ src: 'icons/icon-512.png', sizes: '512x512', type: 'image/png' }],
  });
  ms.setActionHandler('play', () => lecteur.play());
  ms.setActionHandler('pause', () => lecteur.pause());
  try { ms.setActionHandler('stop', arreter); } catch (e) { /* non supporté */ }
  for (const a of ['seekbackward', 'seekforward', 'previoustrack', 'nexttrack']) {
    try { ms.setActionHandler(a, null); } catch (e) { /* ignore */ }
  }
}

async function verrouEcran() {
  if (!cfg.wakelock || !planCourant || verrou || !('wakeLock' in navigator)) return;
  try {
    verrou = await navigator.wakeLock.request('screen');
    verrou.addEventListener('release', () => { verrou = null; });
  } catch (e) { verrou = null; }
}
function libererVerrou() { if (verrou) { verrou.release(); verrou = null; } }
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && planCourant && !lecteur.paused) verrouEcran();
});

/* ------------------------------------------------------------------ Affichage séance */

function afficherSeance(on) {
  $('#ecran-seance').hidden = !on;
  $('#ecran-config').hidden = on;
  clearInterval(minuterie);
  if (on) {
    const ol = $('#plan-live');
    ol.innerHTML = '';
    planCourant.etapes.forEach(e => {
      const li = document.createElement('li');
      li.className = e.type;
      li.innerHTML = `<span>${e.label}${e.detail ? ` <small>${e.detail}</small>` : ''}</span><b>${fmt(e.duree)}</b>`;
      ol.append(li);
    });
    minuterie = setInterval(majSeance, 200);
    majSeance();
    window.scrollTo(0, 0);
  }
}

let indexAffiche = -2;
function majSeance() {
  const p = planCourant;
  if (!p) return;
  const t = lecteur.currentTime || 0;
  let idx = -1;
  for (let i = 0; i < p.etapes.length; i++) if (t >= p.etapes[i].debut) idx = i;
  const termine = t >= p.fin;
  const bloc = $('#etape-courante');
  let label, reste, detail = '', frac = 0, type;
  if (termine) {
    label = 'Terminé'; reste = 0; type = 'fin'; detail = 'Bravo !'; frac = 1;
  } else if (idx < 0) {
    const d = p.etapes[0];
    label = 'Départ dans'; reste = d.debut - t; type = 'attente'; detail = d.label;
    frac = 1 - reste / d.debut;
  } else {
    const e = p.etapes[idx];
    label = e.label; type = e.type; detail = e.detail;
    reste = e.debut + e.duree - t; frac = (t - e.debut) / e.duree;
  }
  bloc.className = 'etape-courante ' + type;
  $('#etape-label').textContent = label;
  $('#etape-reste').textContent = fmt(Math.ceil(reste - 0.05));
  $('#etape-detail').textContent = detail;
  $('#etape-barre').style.width = (Math.min(1, Math.max(0, frac)) * 100) + '%';
  const suiv = termine ? null : p.etapes[idx + 1];
  $('#etape-suivante').textContent = suiv ? `${suiv.label} · ${fmt(suiv.duree)}` : (termine ? '—' : 'Fin de la séance');
  const t0 = p.etapes.length ? p.etapes[0].debut : 0;
  $('#g-ecoule').textContent = fmt(Math.max(0, t - t0));
  $('#g-reste').textContent = fmt(Math.max(0, p.fin - t));
  $('#g-barre').style.width = (Math.min(1, Math.max(0, (t - t0) / (p.fin - t0))) * 100) + '%';
  if (idx !== indexAffiche) {
    indexAffiche = idx;
    const lis = $('#plan-live').children;
    for (let i = 0; i < lis.length; i++) {
      lis[i].classList.toggle('faite', i < idx || termine);
      lis[i].classList.toggle('active', i === idx && !termine);
    }
    if (idx >= 0 && lis[idx]) lis[idx].scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }
  if ('mediaSession' in navigator && navigator.mediaSession.setPositionState && lecteur.duration) {
    try { navigator.mediaSession.setPositionState({ duration: lecteur.duration, position: Math.min(t, lecteur.duration), playbackRate: 1 }); } catch (e) { /* ignore */ }
  }
}

/* ------------------------------------------------------------------ Démarrage */

rendreConfig();
rendreListeSeances();
chargerVoix().then(() => {
  const b = $('#btn-go'); b.disabled = false; b.textContent = '▶ Démarrer la séance';
}).catch(err => {
  $('#btn-go').textContent = 'Erreur de chargement';
  console.error(err);
});

if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => navigator.serviceWorker.register('sw.js').catch(() => {}));
}

// expose pour les tests
window.__bippeur = { construirePlan, clipsDuree, rendreSeance, get voix() { return voix; } };
