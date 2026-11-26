// api/image.js
// A small server function on Vercel.
// The web page asks THIS function for a picture. This function asks Pollinations,
// using the secret key stored on Vercel, so the key never reaches the browser.

const MIN_SIZE = 256;               // smallest picture size allowed
const MAX_SIZE = 1280;              // biggest picture size allowed
const MAX_PROMPT = 600;             // longest prompt allowed (in characters)
const UPSTREAM_TIMEOUT_MS = 55000;  // give up on Pollinations after 55 seconds

// Send a JSON message (used for errors). Errors are never cached.
function sendJson(res, status, body) {
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("Cache-Control", "no-store");
  res.end(JSON.stringify(body));
}

// If a value was sent twice (?a=1&a=2), use the first one
function first(value) {
  return Array.isArray(value) ? value[0] : value;
}

// Turn a width/height into a whole number between MIN_SIZE and MAX_SIZE
function clampSize(value, fallback) {
  const raw = first(value);
  if (raw === undefined || raw === "") return fallback;
  const n = Math.round(Number(raw));
  if (!Number.isFinite(n)) return fallback;
  return Math.min(MAX_SIZE, Math.max(MIN_SIZE, n));
}

// Is this request coming from our own website?
// If the Referer (or Origin) says another website, the answer is no.
// If the browser sent neither, we allow it (some browsers hide them).
function fromSameSite(req) {
  const myHost = String(req.headers["x-forwarded-host"] || req.headers.host || "")
    .split(",")[0]
    .trim()
    .toLowerCase();
  const source = req.headers.referer || req.headers.origin;
  if (!source) return true;
  try {
    return new URL(source).host.toLowerCase() === myHost;
  } catch (err) {
    return false; // the Referer was not a real address
  }
}

module.exports = async (req, res) => {
  // Only GET is allowed
  if (req.method !== "GET") {
    res.setHeader("Allow", "GET");
    return sendJson(res, 405, { error: "Please use GET." });
  }

  // Block other websites from using our picture maker
  if (!fromSameSite(req)) {
    return sendJson(res, 403, { error: "This picture maker only works on its own website." });
  }

  // Read and check what was asked for
  const query = req.query || {};

  let prompt = String(first(query.prompt) || "").trim();
  if (!prompt) {
    return sendJson(res, 400, { error: "Please send a prompt." });
  }
  // Cut the prompt to 600 characters (Array.from avoids cutting an emoji in half)
  prompt = Array.from(prompt).slice(0, MAX_PROMPT).join("");

  const width = clampSize(query.width, 1024);
  const height = clampSize(query.height, 1024);

  let seed = parseInt(first(query.seed), 10);
  if (!Number.isFinite(seed) || seed < 0 || seed > 2147483647) {
    seed = Math.floor(Math.random() * 1000000);
  }

  // The secret key lives in Vercel's settings, never in this file
  const key = process.env.POLLINATIONS_SECRET_KEY;
  if (!key) {
    console.error("POLLINATIONS_SECRET_KEY is not set");
    return sendJson(res, 500, { error: "The picture service is not set up yet." });
  }

  const url =
    "https://gen.pollinations.ai/image/" + encodeURIComponent(prompt) +
    "?model=flux" +
    "&width=" + width +
    "&height=" + height +
    "&seed=" + seed +
    "&nologo=true";

  // Stop waiting if Pollinations takes too long
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), UPSTREAM_TIMEOUT_MS);

  try {
    const upstream = await fetch(url, {
      headers: { Authorization: "Bearer " + key },
      signal: controller.signal
    });

    if (!upstream.ok) {
      console.error("Pollinations replied with status", upstream.status);
      return sendJson(res, 502, {
        error: "The picture service could not make the picture.",
        status: upstream.status
      });
    }

    const contentType = upstream.headers.get("content-type") || "";
    if (!contentType.startsWith("image/")) {
      console.error("Pollinations did not send a picture. Type was:", contentType);
      return sendJson(res, 502, { error: "The picture service sent something unexpected." });
    }

    // Send the picture to the browser
    const picture = Buffer.from(await upstream.arrayBuffer());
    res.statusCode = 200;
    res.setHeader("Content-Type", contentType);
    res.setHeader("Cache-Control", "public, max-age=86400, s-maxage=31536000");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.end(picture);
  } catch (err) {
    console.error("Picture request failed:", err && err.name);
    return sendJson(res, 502, { error: "The picture service is not answering. Please try again." });
  } finally {
    clearTimeout(timer);
  }
};