const CACHE_NAME = "lifetracker-cache-v6";
const urlsToCache = [
  "/",
  "/login.html",
  "/register.html",
  "/dashboard.html",
  "/pages/achievements.html",
  "/pages/profile.html",
  "/pages/setting.html",
  "/css/style.css",
  "/css/music.css",
  "/css/tathasthu.css",
  "/js/api.js",
  "/js/app.js",
  "/js/music.js",
  "/js/tathasthu.js",
  "/assets/image/alogo.jpg",
  "/assets/image/tathasthu-mascot.png"
];

// Install Event
self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => {
      // Use helper to ignore failed URLs so install event doesn't get stuck
      return cache.addAll(urlsToCache).catch(err => console.log("Caching setup warning:", err));
    })
  );
});

// Activate Event
self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys().then((cacheNames) => {
      return Promise.all(
        cacheNames.map((cache) => {
          if (cache !== CACHE_NAME) {
            return caches.delete(cache);
          }
        })
      );
    })
  );
});

// Fetch Event (Network First, fallback to cache)
self.addEventListener("fetch", (event) => {
  // Only cache GET requests to avoid API POST request caching issues
  if (event.request.method !== "GET" || event.request.url.includes("/api/")) {
    return;
  }
  
  // Bypass service worker for video/audio media files to allow native range requests
  const url = new URL(event.request.url);
  if (
    url.pathname.endsWith(".mp4") || 
    url.pathname.endsWith(".mp3") || 
    url.pathname.endsWith(".wav") || 
    url.pathname.endsWith(".ogg")
  ) {
    return;
  }

  event.respondWith(
    fetch(event.request).catch(() => {
      return caches.match(event.request);
    })
  );
});
