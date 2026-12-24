const crypto = require("crypto");

// Derive a stable signing secret from env (falls back to a process-stable derived key if SESSION_SECRET is omitted)
const SESSION_SECRET = (
    process.env.SESSION_SECRET ||
    crypto
        .createHash("sha256")
        .update(`lifetracker-tashastu-${process.env.CLOUDANT_APIKEY || "local-secret-salt"}`)
        .digest("hex")
);

const TOKEN_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 days

function base64UrlEncode(str) {
    return Buffer.from(str, "utf8")
        .toString("base64")
        .replace(/=/g, "")
        .replace(/\+/g, "-")
        .replace(/\//g, "_");
}

function base64UrlDecode(str) {
    let padded = str.replace(/-/g, "+").replace(/_/g, "/");
    while (padded.length % 4) padded += "=";
    return Buffer.from(padded, "base64").toString("utf8");
}

function signSessionToken(user) {
    const header = base64UrlEncode(JSON.stringify({ alg: "HS256", typ: "JWT" }));
    const now = Date.now();
    const payload = base64UrlEncode(
        JSON.stringify({
            sub: user.userId,
            name: user.name,
            iat: now,
            exp: now + TOKEN_TTL_MS
        })
    );
    const signature = crypto
        .createHmac("sha256", SESSION_SECRET)
        .update(`${header}.${payload}`)
        .digest("base64")
        .replace(/=/g, "")
        .replace(/\+/g, "-")
        .replace(/\//g, "_");
    return `${header}.${payload}.${signature}`;
}

function verifySessionToken(token) {
    if (!token || typeof token !== "string") return null;
    const parts = token.split(".");
    if (parts.length !== 3) return null;
    const [header, payload, signature] = parts;

    const expectedSig = crypto
        .createHmac("sha256", SESSION_SECRET)
        .update(`${header}.${payload}`)
        .digest("base64")
        .replace(/=/g, "")
        .replace(/\+/g, "-")
        .replace(/\//g, "_");

    const sigBuf = Buffer.from(signature);
    const expBuf = Buffer.from(expectedSig);
    if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
        return null;
    }

    try {
        const decoded = JSON.parse(base64UrlDecode(payload));
        if (!decoded || !decoded.sub || !decoded.exp || Date.now() > decoded.exp) {
            return null;
        }
        return { userId: decoded.sub, name: decoded.name || "" };
    } catch {
        return null;
    }
}

function extractBearerToken(req) {
    const authHeader = String(req.headers.authorization || "");
    if (authHeader.startsWith("Bearer ")) {
        return authHeader.slice(7).trim();
    }
    return null;
}

function createAuthMiddleware(dbHelpers) {
    return async function requireAuth(req, res, next) {
        try {
            const token = extractBearerToken(req);
            if (!token) {
                res.status(401).json({ message: "Authentication required. Please log in to use TASHASTU." });
                return;
            }

            const decoded = verifySessionToken(token);
            if (!decoded || !decoded.userId) {
                res.status(401).json({ message: "Session expired or invalid token. Please log in again." });
                return;
            }

            const user = await dbHelpers.getUserById(decoded.userId);
            if (!user) {
                res.status(401).json({ message: "Authenticated user account not found." });
                return;
            }

            // Enforce strict user isolation if route specifies :userId
            if (req.params && req.params.userId && req.params.userId !== user.userId) {
                res.status(403).json({ message: "Forbidden: You can only access your own LifeTracker data." });
                return;
            }

            req.auth = {
                userId: user.userId,
                name: user.name
            };
            req.authenticatedUser = user;
            next();
        } catch (err) {
            console.error("Auth middleware error:", err);
            res.status(500).json({ message: "Authentication verification failed." });
        }
    };
}

function createRateLimiter({ windowMs = 60000, maxRequests = 25 } = {}) {
    const buckets = new Map();

    // Periodic cleanup every 5 minutes
    setInterval(() => {
        const now = Date.now();
        for (const [key, timestamps] of buckets.entries()) {
            const active = timestamps.filter(ts => now - ts < windowMs);
            if (active.length === 0) buckets.delete(key);
            else buckets.set(key, active);
        }
    }, 5 * 60 * 1000).unref();

    return function rateLimit(req, res, next) {
        const key = (req.auth && req.auth.userId) || req.ip || "anon";
        const now = Date.now();
        const history = (buckets.get(key) || []).filter(ts => now - ts < windowMs);

        if (history.length >= maxRequests) {
            const retryAfterSec = Math.max(1, Math.ceil((windowMs - (now - history[0])) / 1000));
            res.setHeader("Retry-After", String(retryAfterSec));
            res.status(429).json({
                message: `Too many requests to TASHASTU. Please wait ${retryAfterSec} seconds and try again.`,
                retryAfter: retryAfterSec
            });
            return;
        }

        history.push(now);
        buckets.set(key, history);
        res.setHeader("X-RateLimit-Remaining", String(Math.max(0, maxRequests - history.length)));
        next();
    };
}

module.exports = {
    signSessionToken,
    verifySessionToken,
    extractBearerToken,
    createAuthMiddleware,
    createRateLimiter
};
