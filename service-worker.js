const CACHE_NAME = "moti-go-v5";

const FILES_TO_CACHE = [

    // ==========================================
    // MOTI GO
    // ==========================================

    "./",
    "./index.html",
    "./manifest.json",

    "./assets/branding/moti-go-logo.png",
    "./assets/branding/icon-192.png",
    "./assets/branding/icon-512.png",
    "./assets/branding/favicon.png",
    "./assets/branding/apple-touch-icon.png",


    // ==========================================
    // 🎮 MOTI OFFLINE
    // ==========================================

    "./moti_offline/index.html",

    "./moti_offline/css/game.css",

    "./moti_offline/js/audio.js",
    "./moti_offline/js/game.js",
    "./moti_offline/js/missions.js",
    "./moti_offline/js/pedestrians.js",
    "./moti_offline/js/player.js",
    "./moti_offline/js/traffic.js",
    "./moti_offline/js/ui.js",
    "./moti_offline/js/world.js"

];


// ==========================================
// INSTALACIÓN
// ==========================================

self.addEventListener(
    "install",
    (event) => {

        event.waitUntil(

            caches
                .open(CACHE_NAME)
                .then((cache) => {

                    console.log(
                        "📦 MOTI GO: guardando archivos offline..."
                    );

                    return cache.addAll(
                        FILES_TO_CACHE
                    );

                })

        );

        self.skipWaiting();

    }
);


// ==========================================
// ACTIVACIÓN
// ==========================================

self.addEventListener(
    "activate",
    (event) => {

        event.waitUntil(

            caches
                .keys()
                .then((cacheNames) => {

                    return Promise.all(

                        cacheNames
                            .filter(
                                (cacheName) =>
                                    cacheName !== CACHE_NAME
                            )
                            .map(
                                (cacheName) =>
                                    caches.delete(
                                        cacheName
                                    )
                            )

                    );

                })

        );

        self.clients.claim();

    }
);


// ==========================================
// PETICIONES
// ==========================================

self.addEventListener(
    "fetch",
    (event) => {

        const request = event.request;

        // Solo interceptar GET. Las escrituras y APIs deben llegar a su destino.
        if (request.method !== "GET") return;

        let requestUrl;
        try {
            requestUrl = new URL(request.url);
        } catch {
            return;
        }

        // No interceptar servicios externos ni APIs dinámicas de Firebase.
        if (
            requestUrl.origin !== self.location.origin ||
            requestUrl.hostname.endsWith(".cloudfunctions.net") ||
            requestUrl.pathname.includes("/__/") ||
            requestUrl.pathname.includes("/identitytoolkit/") ||
            requestUrl.pathname.includes("/firestore/")
        ) {
            return;
        }

        const esDocumento =
            request.mode === "navigate" ||
            request.destination === "document";

        const esCodigoAplicacion =
            ["script", "style", "worker"].includes(request.destination) ||
            /\\.(?:js|mjs|css)(?:$|\\?)/i.test(requestUrl.pathname);

        // HTML y código: red primero para no servir indefinidamente una versión
        // antigua después de publicar cambios. Si no hay conexión, usar caché.
        if (esDocumento || esCodigoAplicacion) {
            event.respondWith(
                fetch(request)
                    .then((response) => {
                        if (response && response.ok) {
                            const copia = response.clone();
                            caches.open(CACHE_NAME).then(cache => cache.put(request, copia));
                        }
                        return response;
                    })
                    .catch(async () => {
                        const cache = await caches.open(CACHE_NAME);
                        const guardado = await cache.match(request);
                        if (guardado) return guardado;

                        if (esDocumento) {
                            return (await cache.match("./index.html")) ||
                                new Response("MOTI GO está sin conexión y esta página no está disponible.", {
                                    status: 503,
                                    statusText: "Offline",
                                    headers: { "Content-Type": "text/plain; charset=utf-8" }
                                });
                        }

                        return new Response("", {
                            status: 503,
                            statusText: "Offline"
                        });
                    })
            );
            return;
        }

        // Recursos estáticos: caché primero y actualización en segundo plano.
        event.respondWith(
            caches.match(request).then(async (guardado) => {
                const solicitudRed = fetch(request).then(response => {
                    if (response && response.ok) {
                        caches.open(CACHE_NAME).then(cache => cache.put(request, response.clone()));
                    }
                    return response;
                });

                if (guardado) {
                    event.waitUntil(solicitudRed.catch(() => {}));
                    return guardado;
                }

                try {
                    return await solicitudRed;
                } catch {
                    return new Response("", {
                        status: 503,
                        statusText: "Offline"
                    });
                }
            })
        );
    }
);
