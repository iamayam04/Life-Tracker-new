const crypto = require("crypto");

// Derive a stable signing secret from env (falls back to a process-stable derived key if SESSION_SECRET is omitted)
const SESSION_SECRET = (
    process.env.SESSION_SECRET ||
    crypto
        .createHash("sha256")
        .update(`lifetracker-tathasthu-${process.env.CLOUDANT_APIKEY || "local-secret-salt"}`)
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
                res.status(401).json({
                    ok: false,
                    message: "Please login again to use TATHASTHU."
                });
                return;
            }

            const payload = verifySessionToken(token);
            if (!payload || !payload.userId) {
                res.status(401).json({
                    ok: false,
                    message: "Your session expired. Please login again."
                });
                return;
            }

            const user = await dbHelpers.getUserById(payload.userId);
            if (!user) {
                res.status(401).json({
                    ok: false,
                    message: "Account not found. Please login again."
                });
                return;
            }

            if (req.params && req.params.userId && req.params.userId !== user.userId) {
                res.status(403).json({
                    ok: false,
                    message: "Access denied. You can only access your own LifeTracker data."
                });
                return;
            }

            req.auth = { userId: user.userId };
            req.authenticatedUser = user;
            next();
        } catch (err) {
            console.error("TATHASTHU auth middleware error:", err);
            res.status(500).json({ ok: false, message: "Abhi connection mein thodi problem hai. Please dobara try karo." });
        }
    };
}

function createRateLimiter({ windowMs = 60 * 1000, maxRequests = 25 } = {}) {
    const buckets = new Map();

    setInterval(() => {
        const now = Date.now();
        for (const [key, entry] of buckets.entries()) {
            if (now - entry.windowStart > windowMs * 2) {
                buckets.delete(key);
            }
        }
    }, windowMs).unref();

    return function rateLimit(req, res, next) {
        const key = (req.auth && req.auth.userId) || req.ip || "anon";
        const now = Date.now();
        let entry = buckets.get(key);

        if (!entry || now - entry.windowStart >= windowMs) {
            entry = { count: 0, windowStart: now };
            buckets.set(key, entry);
        }

        entry.count += 1;
        const remaining = Math.max(0, maxRequests - entry.count);
        res.setHeader("X-RateLimit-Limit", String(maxRequests));
        res.setHeader("X-RateLimit-Remaining", String(remaining));

        if (entry.count > maxRequests) {
            const retryAfterSec = Math.ceil((windowMs - (now - entry.windowStart)) / 1000);
            res.setHeader("Retry-After", String(Math.max(1, retryAfterSec)));
            res.status(429).json({
                ok: false,
                retryable: true,
                message: `Thoda ruk jaiye — ${Math.max(1, retryAfterSec)} seconds baad dobara try karo.`
            });
            return;
        }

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
