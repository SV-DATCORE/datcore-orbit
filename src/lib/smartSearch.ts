// Local "smart" search for Settings and the widget catalog: no model, no network, microseconds on any PC.
// Words in any order, accents / case ignored, one typo tolerated (two on long words), filler words
// dropped, and synonym groups (FR + EN) so « cacher la barre » finds « Masquer automatiquement le dock ».
// Self-check: node scripts/check-search.mjs

export function fold(text: string): string {
  return text.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
}

const STOP = new Set(
  "le la les l un une des de du d a au aux et ou en dans sur pour par avec sans que qui quoi je j tu il on me ma mon mes ce cet cette ces se sa son veux voudrais faire mettre comment est c the a an of to in on for with and or how i want my is be make set".split(" "),
);

/** Each group: words that mean the same thing here. Folded, singular. */
const GROUPS: string[][] = [
  ["cacher", "masquer", "disparaitre", "invisible", "hide", "hidden", "autohide", "auto", "retirer", "replier", "enlever", "effacer", "glisser", "vanish", "disappear", "collapse"],
  ["barre", "dock", "bar", "taskbar", "capsule", "pill", "tache", "panneau", "panel", "menu"],
  ["musique", "media", "lecteur", "chanson", "son", "music", "song", "player", "spotify", "liner", "pochette", "cover", "titre", "morceau", "track", "album", "artiste", "artist", "playlist", "lecture", "play", "pause", "suivant", "precedent", "next", "previous"],
  ["transparent", "transparence", "translucide", "clair", "verre", "glass", "frost", "givre", "flou", "blur", "opacite", "opacity", "liquide", "liquid", "vitre", "see", "through"],
  ["couleur", "teinte", "tint", "accent", "color", "colour", "ambiance", "nuance", "palette", "rouge", "bleu", "vert", "violet", "rose", "orange", "red", "blue", "green", "purple", "pink"],
  ["theme", "sombre", "dark", "noir", "black", "blanc", "white", "light", "mode", "style", "apparence", "appearance", "look", "design", "oled", "nuit", "night", "jour", "day"],
  ["demarrage", "demarrer", "lancer", "startup", "login", "boot", "session", "allumage", "ouverture", "automatique", "launch", "start", "autostart"],
  ["langue", "language", "francais", "anglais", "french", "english", "traduction", "translate", "arabe", "espagnol", "allemand", "lang"],
  ["taille", "hauteur", "grand", "petit", "grandeur", "size", "height", "big", "small", "large", "agrandir", "retrecir", "dimension", "epaisseur", "zoom"],
  ["position", "haut", "bas", "gauche", "droite", "top", "bottom", "left", "right", "bord", "edge", "cote", "side", "emplacement", "placer", "deplacer", "move", "ecran", "moniteur", "screen", "monitor"],
  ["pleinecran", "plein", "jeu", "game", "fullscreen", "film", "video", "gaming", "jouer"],
  ["notification", "dnd", "deranger", "silence", "toast", "alerte", "alert", "rappel", "reminder", "focus", "concentration", "muet", "notif"],
  ["animation", "genie", "minimiser", "reduire", "minimize", "effet", "effect", "transition", "fenetre", "window", "anime"],
  ["usb", "cle", "disque", "eject", "ejecter", "drive", "stick", "peripherique", "device", "externe", "external", "stockage", "storage"],
  ["meteo", "weather", "temps", "temperature", "pluie", "soleil", "sun", "rain", "ville", "city", "climat", "prevision", "forecast", "lever", "coucher", "sunrise", "sunset"],
  ["calendrier", "agenda", "evenement", "reunion", "meeting", "calendar", "rendezvous", "event", "planning", "ics", "outlook", "google", "jour"],
  ["ia", "ai", "claude", "chatgpt", "gemini", "quota", "usage", "limite", "limit", "openai", "anthropic", "deepseek", "grok", "glm", "token", "credit"],
  ["cpu", "processeur", "ram", "memoire", "gpu", "performance", "systeme", "system", "monitor", "moniteur", "carte", "graphique", "vram", "coeur", "core", "charge", "load", "utilisation", "ressource", "resource"],
  ["pressepapiers", "presse", "papiers", "clipboard", "copier", "coller", "copy", "paste", "historique", "history", "copie"],
  ["priere", "prayer", "mawaqit", "salat", "adhan", "mosquee", "mosque", "islam", "iqama", "fajr", "maghrib"],
  ["volume", "audio", "sound", "hautparleur", "speaker", "micro", "microphone", "casque", "headphone", "sortie", "output", "mixeur", "mixer", "bruit"],
  ["image", "gif", "photo", "banniere", "banner", "cadre", "frame", "picture", "fond", "wallpaper", "discord", "webp", "png"],
  ["arrondi", "coin", "rayon", "radius", "corner", "rond", "round", "courbe"],
  ["horloge", "heure", "clock", "time", "date", "montre", "minuteur", "timer", "chrono", "pomodoro", "compte", "countdown"],
  ["batterie", "battery", "charge", "energie", "power", "alimentation", "autonomie", "pile"],
  ["reseau", "wifi", "internet", "network", "ethernet", "connexion", "connection", "debit", "vitesse", "speed", "bluetooth", "vpn"],
  ["luminosite", "brightness", "lumiere", "eclairage", "sombre", "clarte"],
  ["application", "app", "logiciel", "programme", "icone", "icon", "epingle", "pin", "raccourci", "lanceur", "launcher", "ouvrir", "open"],
  ["restaurer", "restore", "reparer", "windows", "remettre", "retablir", "reset", "reinitialiser", "defaut", "default", "repair"],
  ["quitter", "fermer", "close", "quit", "exit", "arreter", "stop", "tuer", "kill"],
  ["bureau", "desktop", "fond", "afficher", "show", "windows"],
  ["recherche", "chercher", "trouver", "search", "find", "rechercher"],
  ["tache", "todo", "liste", "list", "note", "memo", "checklist", "rappel"],
  ["compte", "account", "connexion", "login", "signin", "identifiant", "cle", "key", "api", "token", "mot", "passe", "password"],
  ["argent", "revenu", "revenue", "money", "vente", "sale", "stripe", "paiement", "payment", "abonnement", "subscription", "budget", "euro", "dollar", "prix", "price"],
  ["social", "youtube", "instagram", "tiktok", "twitter", "github", "abonne", "follower", "vue", "view", "gmail", "mail", "email", "leetcode"],
  ["mise", "jour", "update", "version", "nouveau", "new", "telecharger", "download"],
  ["raccourci", "clavier", "keyboard", "shortcut", "hotkey", "touche", "key"],
  ["automatisation", "automation", "regle", "rule", "auto", "seuil", "threshold"],
];

/** Word -> every word sharing a group with it (« cle » is both a USB stick and an API key). */
const SYNONYMS = new Map<string, string[]>();
for (const group of GROUPS) for (const word of group) SYNONYMS.set(word, [...new Set([...(SYNONYMS.get(word) ?? []), ...group])]);

function words(text: string): string[] {
  return fold(text)
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length > 0);
}

/** Plural / feminine endings are noise for matching (« icônes » = « icone », « cachée » = « cache »). */
function stem(word: string): string {
  return word.length > 4 ? word.replace(/(es|s|x|e)$/, "") : word;
}

/** Levenshtein distance, stopped early once it exceeds `max`. */
function distance(a: string, b: string, max: number): number {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const row = [i];
    let best = i;
    for (let j = 1; j <= b.length; j++) {
      row[j] = Math.min(prev[j] + 1, row[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      best = Math.min(best, row[j]);
    }
    if (best > max) return max + 1;
    prev = row;
  }
  return prev[b.length];
}

/** Synonym group of a word, also for its conjugations (« disparaisse » -> « disparaitre »: same first 6 letters). */
function groupOf(q: string): string[] | undefined {
  const direct = SYNONYMS.get(q) ?? SYNONYMS.get(stem(q));
  if (direct || q.length < 6) return direct;
  const head = q.slice(0, 6);
  for (const [word, group] of SYNONYMS) if (word.length >= 6 && word.startsWith(head)) return group;
  return undefined;
}

/** How well one query word matches one text word: 3 exact, 2 prefix / synonym, 1 typo, 0 none. */
function wordScore(q: string, w: string): number {
  if (q === w || stem(q) === stem(w)) return 3;
  if (q.length >= 3 && w.startsWith(q)) return 2;
  const group = groupOf(q);
  if (group && (group.includes(w) || group.includes(stem(w)))) return 2;
  if (q.length >= 4 && distance(q, w, q.length >= 7 ? 2 : 1) <= (q.length >= 7 ? 2 : 1)) return 1;
  return 0;
}

/**
 * Score of `texts` (label, hint, keywords…) for `query`; 0 means no match. Every meaningful query word
 * must match some word of the texts, so more words narrow the results like a normal search box.
 */
export function searchScore(query: string, texts: string[]): number {
  const qs = words(query).filter((w) => !STOP.has(w));
  if (qs.length === 0) return 0;
  const ws = [...new Set(texts.flatMap(words))];
  let total = 0;
  for (const q of qs) {
    let best = 0;
    for (const w of ws) best = Math.max(best, wordScore(q, w));
    if (best === 0) return 0;
    total += best;
  }
  return total;
}

/** `items` that match `query`, best first (stable for equal scores). */
export function smartFilter<T>(items: T[], query: string, texts: (item: T) => string[]): T[] {
  return items
    .map((item, i) => ({ item, i, score: searchScore(query, texts(item)) }))
    .filter((r) => r.score > 0)
    .sort((a, b) => b.score - a.score || a.i - b.i)
    .map((r) => r.item);
}
