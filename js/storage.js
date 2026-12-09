// Speichern: Profile und Fittings im localStorage (nur in diesem Browser, keine Videos, keine Bilder).
// Reine Funktionen: Der Speicher (localStorage oder ein Ersatz im Test) wird übergeben; Änderungen liefern
// ein NEUES Datenobjekt – erst nach erfolgreichem Schreiben übernimmt die App es (kein halber Zustand).
//
// Format: { storeVersion, profiles: [{ id, name, createdAt }], fittings: [Fitting + { id, profileId, bike,
//           changesMade, savedAt }], lastProfileId }

import { CONFIG } from "./config.js";

export const STORE_VERSION = 1;

export const emptyData = () => ({ storeVersion: STORE_VERSION, profiles: [], fittings: [], lastProfileId: null });

// localStorage, falls erreichbar (in manchen privaten Fenstern wirft schon der Zugriff)
export function browserStorage() {
  try {
    const s = window.localStorage;
    return s ?? null;
  } catch {
    return null;
  }
}

export const newId = () => (globalThis.crypto?.randomUUID?.() ?? `id-${Date.now()}-${Math.random().toString(36).slice(2)}`);

// Daten lesen. Ergebnis: { ok: true, data } oder { ok: false, error } (dann nichts überschreiben!)
export function loadData(storage, key) {
  if (!storage) return { ok: false, error: "Speichern ist in diesem Browser nicht möglich (Speicher gesperrt, z. B. privates Fenster)." };
  let raw;
  try {
    raw = storage.getItem(key);
  } catch (e) {
    return { ok: false, error: `Gespeicherte Daten nicht lesbar (${e.message}).` };
  }
  if (raw == null) return { ok: true, data: emptyData() };
  let data;
  try {
    data = JSON.parse(raw);
  } catch {
    return { ok: false, error: "Gespeicherte Daten sind beschädigt (kein gültiges JSON). Sie werden nicht überschrieben." };
  }
  if (!data || typeof data !== "object" || !Array.isArray(data.profiles) || !Array.isArray(data.fittings)) {
    return { ok: false, error: "Gespeicherte Daten haben ein unbekanntes Format. Sie werden nicht überschrieben." };
  }
  if ((data.storeVersion ?? 0) > STORE_VERSION) {
    return { ok: false, error: `Gespeicherte Daten stammen aus einer neueren App-Version (${data.storeVersion}). Sie werden nicht überschrieben.` };
  }
  return { ok: true, data: { ...emptyData(), ...data, storeVersion: STORE_VERSION } };
}

// Daten schreiben. Ergebnis: { ok: true } oder { ok: false, error }
export function saveData(storage, key, data) {
  if (!storage) return { ok: false, error: "Speichern ist in diesem Browser nicht möglich." };
  try {
    storage.setItem(key, JSON.stringify(data));
    return { ok: true };
  } catch (e) {
    const full = e?.name === "QuotaExceededError" || e?.code === 22;
    return { ok: false, error: full ? "Der Speicher des Browsers ist voll – nicht gespeichert." : `Nicht gespeichert (${e.message}).` };
  }
}

// Neues Profil. Ergebnis: { data, profile } oder { error }
export function addProfile(data, name, now, maxLength = 40) {
  const n = String(name ?? "").trim();
  if (!n) return { error: "Bitte einen Namen eingeben." };
  if (n.length > maxLength) return { error: `Höchstens ${maxLength} Zeichen.` };
  if (data.profiles.some((p) => p.name.toLowerCase() === n.toLowerCase())) return { error: `Profil „${n}“ gibt es schon.` };
  const profile = { id: newId(), name: n, createdAt: now.toISOString() };
  return { data: { ...data, profiles: [...data.profiles, profile], lastProfileId: profile.id }, profile };
}

export const selectProfile = (data, profileId) => ({ ...data, lastProfileId: profileId });

// Fitting speichern oder (gleiche id) ersetzen. meta: { id, profileId, bike, changesMade }
export function upsertFitting(data, fitting, meta, now) {
  const entry = {
    ...fitting,
    id: meta.id, profileId: meta.profileId, bike: String(meta.bike ?? "").trim(),
    changesMade: String(meta.changesMade ?? "").trim(), savedAt: now.toISOString(),
  };
  const others = data.fittings.filter((f) => f.id !== meta.id);
  return { ...data, fittings: [...others, entry], lastProfileId: meta.profileId };
}

// Fitting löschen (neues Datenobjekt)
export const removeFitting = (data, id) => ({ ...data, fittings: data.fittings.filter((f) => f.id !== id) });

// Fittings eines Profils, neuestes zuerst
export const fittingsOf = (data, profileId) =>
  data.fittings.filter((f) => f.profileId === profileId).sort((a, b) => b.date.localeCompare(a.date));

// Räder eines Profils (für die Vorschläge), zuletzt benutzte zuerst
export function bikesOf(data, profileId) {
  const out = [];
  for (const f of fittingsOf(data, profileId)) if (f.bike && !out.includes(f.bike)) out.push(f.bike);
  return out;
}

// --- Export / Import (Meilenstein 7c) ----------------------------------------
// Exportdatei: alle Profile und Fittings dieses Browsers (keine Videos). Kennung "app", damit fremde
// JSON-Dateien erkannt werden.
export const EXPORT_APP = "bikefitting";

export const exportPayload = (data, now) => ({
  app: EXPORT_APP, storeVersion: STORE_VERSION, exportedAt: now.toISOString(),
  profiles: data.profiles, fittings: data.fittings,
});

// Importdatei prüfen. Importierte Daten sind fremd: alles, was die App später benutzt, wird geprüft.
// Ergebnis: { ok: true, profiles, fittings } oder { ok: false, error } (dann wird nichts übernommen).
export function parseImport(text) {
  let d;
  try {
    d = JSON.parse(text);
  } catch {
    return { ok: false, error: "Die Datei ist kein gültiges JSON." };
  }
  if (!d || typeof d !== "object" || d.app !== EXPORT_APP || !Array.isArray(d.profiles) || !Array.isArray(d.fittings)) {
    return { ok: false, error: "Das ist keine Export-Datei dieser App." };
  }
  if (typeof d.storeVersion !== "number" || d.storeVersion > STORE_VERSION) {
    return { ok: false, error: `Die Datei stammt aus einer neueren App-Version (${d.storeVersion}) und kann nicht gelesen werden.` };
  }
  const S = CONFIG.storage;
  const isStr = (x, max = 200) => typeof x === "string" && x.length <= max;
  const isDate = (x) => isStr(x, 40) && Number.isFinite(Date.parse(x));
  const isNum = (x) => typeof x === "number" && Number.isFinite(x);
  const numOrNull = (x) => x == null || isNum(x);
  const fail = (what) => ({ ok: false, error: `Die Datei ist ungültig: ${what}. Es wurde nichts übernommen.` });

  const ids = new Set(), names = new Set();
  for (const [k, p] of d.profiles.entries()) {
    const name = typeof p?.name === "string" ? p.name.trim() : "";
    if (!isStr(p?.id, 100) || !p.id || !name || name.length > S.profileNameMax || !isDate(p.createdAt)) return fail(`Profil ${k + 1}`);
    if (ids.has(p.id) || names.has(name.toLowerCase())) return fail(`Profil „${name}“ doppelt`);
    ids.add(p.id);
    names.add(name.toLowerCase());
  }
  const goals = Object.keys(CONFIG.inputs.goal.options), intensities = Object.keys(CONFIG.inputs.intensity.options);
  const fids = new Set();
  for (const [k, f] of d.fittings.entries()) {
    const at = `Fitting ${k + 1}`;
    if (!f || typeof f !== "object" || !isStr(f.id, 100) || !f.id || fids.has(f.id)) return fail(`${at} (Kennung fehlt oder doppelt)`);
    fids.add(f.id);
    if (!ids.has(f.profileId)) return fail(`${at} gehört zu keinem Profil der Datei`);
    if (!isDate(f.date) || (f.savedAt != null && !isDate(f.savedAt))) return fail(`${at} (Datum)`);
    if (!isStr(f.bike ?? "", S.bikeNameMax) || !isStr(f.changesMade ?? "", S.changesMax)) return fail(`${at} (Rad oder Änderung zu lang)`);
    if (!f.model || !isStr(f.model.model, 100) || !isStr(f.model.backend, 100)) return fail(`${at} (Modell)`);
    const inp = f.inputs;
    if (!inp || !goals.includes(inp.goal) || !intensities.includes(inp.intensity) || !isNum(inp.crankLengthMm)) return fail(`${at} (Eingaben)`);
    const sv = f.sideViews;
    const sides = sv && typeof sv === "object" ? ["left", "right"].filter((s) => sv[s] != null) : [];
    if (sides.length !== 1) return fail(`${at} (genau eine Körperseite erwartet)`);
    const view = sv[sides[0]];
    if (!view || typeof view !== "object" || !view.metrics || typeof view.metrics !== "object") return fail(`${at} (Metriken)`);
    for (const [key, m] of Object.entries(view.metrics)) {
      if (!m || typeof m !== "object" || !numOrNull(m.median) || !numOrNull(m.iqr) || !numOrNull(m.n)) return fail(`${at}, Metrik ${key}`);
      if (m.values != null && (!Array.isArray(m.values) || !m.values.every(isNum))) return fail(`${at}, Einzelwerte ${key}`);
    }
    for (const list of [view.warnings, view.recommendations]) {
      if (list != null && !Array.isArray(list)) return fail(`${at} (Hinweise/Empfehlungen)`);
    }
    if ((view.warnings ?? []).some((w) => typeof w !== "string")) return fail(`${at} (Hinweise)`);
    if ((view.recommendations ?? []).some((r) => !r || typeof r !== "object" || (r.action != null && typeof r.action !== "string"))) {
      return fail(`${at} (Empfehlungen)`);
    }
  }
  return { ok: true, profiles: d.profiles, fittings: d.fittings };
}

// Import in die vorhandenen Daten einfügen – nichts wird gelöscht oder überschrieben:
// Profile mit gleichem Namen (ohne Groß/Klein) werden zusammengelegt, Fittings mit vorhandener Kennung übersprungen.
// Ergebnis: { data, stats: { profilesNew, profilesMerged, fittingsNew, fittingsSkipped } }
export function mergeImport(data, imported) {
  const profiles = [...data.profiles];
  const usedIds = new Set(profiles.map((p) => p.id));
  const idMap = new Map();
  const stats = { profilesNew: 0, profilesMerged: 0, fittingsNew: 0, fittingsSkipped: 0 };
  for (const p of imported.profiles) {
    const name = p.name.trim();
    const same = profiles.find((q) => q.name.toLowerCase() === name.toLowerCase());
    if (same) {
      idMap.set(p.id, same.id);
      stats.profilesMerged++;
      continue;
    }
    const id = usedIds.has(p.id) ? newId() : p.id;   // Kennung schon vergeben (anderer Name) -> neue
    usedIds.add(id);
    idMap.set(p.id, id);
    profiles.push({ id, name, createdAt: p.createdAt });
    stats.profilesNew++;
  }
  const have = new Set(data.fittings.map((f) => f.id));
  const fittings = [...data.fittings];
  for (const f of imported.fittings) {
    if (have.has(f.id)) { stats.fittingsSkipped++; continue; }
    fittings.push({ ...f, profileId: idMap.get(f.profileId) });
    have.add(f.id);
    stats.fittingsNew++;
  }
  const lastProfileId = data.lastProfileId ?? profiles[0]?.id ?? null;
  return { data: { ...data, profiles, fittings, lastProfileId }, stats };
}
