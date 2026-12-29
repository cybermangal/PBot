// Public art paths returned by the game are relative to its asset server,
// not the Pbot UI running on localhost.
const ASSET_ORIGIN = "https://oldprison-prod-assets-cdn-yandex.luckygem.online";

function gameAssetUrl(raw) {
  if (typeof raw !== "string") return null;
  const text = raw.trim().replaceAll("\\", "/");
  if (!text || text.startsWith("//")) return null;
  try {
    if (/^https:\/\//i.test(text)) {
      const url = new URL(text);
      if (url.username || url.password) return null;
      return url.href;
    }
    const relative = text.replace(/^(?:\.\/|\/)/, "");
    if (!relative.startsWith("assets/")) return null;
    const url = new URL(relative, ASSET_ORIGIN);
    return url.origin === ASSET_ORIGIN && url.pathname.startsWith("/assets/") ? url.href : null;
  } catch { return null; }
}

module.exports = { gameAssetUrl, ASSET_ORIGIN };
