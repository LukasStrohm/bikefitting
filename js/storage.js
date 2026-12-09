// Speichern: Profile und Fittings im localStorage (nur in diesem Browser, keine Videos, keine Bilder).
// Reine Funktionen: Der Speicher (localStorage oder ein Ersatz im Test) wird übergeben; Änderungen liefern
// ein NEUES Datenobjekt – erst nach erfolgreichem Schreiben übernimmt die App es (kein halber Zustand).
//
// Format: { storeVersion, profiles: [{ id, name, createdAt }], fittings: [Fitting + { id, profileId, bike,
//           changesMade, savedAt }], lastProfileId }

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
