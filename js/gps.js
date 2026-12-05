import { auth, db, rtdb } from "./firebase-config.js";

import { onAuthStateChanged }
from "https://www.gstatic.com/firebasejs/12.0.0/firebase-auth.js";

import { doc, getDoc, onSnapshot, updateDoc }
from "https://www.gstatic.com/firebasejs/12.0.0/firebase-firestore.js";

import {
    ref,
    update,
    onDisconnect,
    serverTimestamp
} from "https://www.gstatic.com/firebasejs/12.0.0/firebase-database.js";

let watchId = null;
let uidActivo = null;
let ultimaActualizacion = 0;
let intervaloActualizacion = 30000;
let estadoServicioActual = null;
let unsubscribeEstadoServicio = null;
let referenciaUbicacion = null;
let desconexionConfigurada = false;

async function marcarGPSInactivo(uid) {
    if (!uid) return;

    try {
        await update(
            ref(rtdb, `ubicacionesRepartidores/${uid}`),
            {
                activo: false,
                actualizadoEn: serverTimestamp()
            }
        );
    } catch (error) {
        if (auth.currentUser) {
            console.warn(
                "📍 GPS RTDB: no se pudo marcar inactivo:",
                error
            );
        }
    }
}

function detenerGPS() {
    const uidAnterior = uidActivo;

    if (watchId !== null && navigator.geolocation) {
        navigator.geolocation.clearWatch(watchId);
        watchId = null;
    }

    if (unsubscribeEstadoServicio) {
        unsubscribeEstadoServicio();
        unsubscribeEstadoServicio = null;
    }

    if (referenciaUbicacion && desconexionConfigurada) {
        try {
            onDisconnect(referenciaUbicacion).cancel();
        } catch (_) {}
    }

    referenciaUbicacion = null;
    desconexionConfigurada = false;
    uidActivo = null;
    estadoServicioActual = null;
    ultimaActualizacion = 0;

    if (uidAnterior) {
        marcarGPSInactivo(uidAnterior);
    }

    console.log("📍 GPS RTDB MOTI GO: detenido.");
}

async function actualizarUbicacionAhora() {
    const user = auth.currentUser;
    const uid = user?.uid;

    if (!uid || uid !== uidActivo || !referenciaUbicacion) {
        throw new Error("El GPS del repartidor todavía no está inicializado.");
    }

    if (!navigator.geolocation) {
        throw new Error("Este dispositivo no permite obtener ubicación GPS.");
    }

    const position = await new Promise((resolve, reject) => {
        navigator.geolocation.getCurrentPosition(
            resolve,
            reject,
            {
                enableHighAccuracy: true,
                maximumAge: 0,
                timeout: 20000
            }
        );
    });

    if (!auth.currentUser || auth.currentUser.uid !== uid) {
        throw new Error("La sesión cambió; vuelve a intentarlo.");
    }

    const lat = Number(position.coords.latitude);
    const lng = Number(position.coords.longitude);
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) {
        throw new Error("El GPS devolvió coordenadas no válidas.");
    }

    const precision = Number.isFinite(position.coords.accuracy)
        ? position.coords.accuracy : null;
    const rumbo = Number.isFinite(position.coords.heading)
        ? position.coords.heading : null;
    const velocidad = Number.isFinite(position.coords.speed)
        ? position.coords.speed : null;

    // Sincroniza RTDB (telemetría) y Firestore (fuente que hoy consulta el mapa).
    await update(referenciaUbicacion, {
        uid,
        latitud: lat,
        longitud: lng,
        precision,
        rumbo,
        velocidad,
        activo: true,
        actualizadoEn: serverTimestamp()
    });

    // Las reglas actuales de Firestore permiten al repartidor actualizar
    // latitud, longitud y actualizadoEn. No enviar campos de telemetría aquí.
    await updateDoc(doc(db, "usuarios", uid), {
        latitud: lat,
        longitud: lng,
        actualizadoEn: new Date()
    });

    ultimaActualizacion = Date.now();
    console.log("📍 GPS MOTI GO: ubicación actualizada manualmente", {
        latitud: lat,
        longitud: lng,
        precision
    });

    return { latitud: lat, longitud: lng, precision };
}

window.motiGoGPS = {
    detener: detenerGPS,
    actualizarAhora: actualizarUbicacionAhora
};
window.addEventListener("moti-go:logout", detenerGPS);

onAuthStateChanged(auth, async (user) => {
    if (!user) {
        detenerGPS();
        return;
    }

    try {
        const usuarioSnap = await getDoc(doc(db, "usuarios", user.uid));

        if (!auth.currentUser || auth.currentUser.uid !== user.uid) return;

        if (!usuarioSnap.exists()) {
            detenerGPS();
            return;
        }

        const usuario = usuarioSnap.data() || {};

        // El canal ubicacionesRepartidores es exclusivo de repartidores.
        // Los clientes conservan su ubicación de entrega por el flujo propio
        // de dashboard-pasajero.js y no publican telemetría en RTDB.
        if (usuario.tipo !== "repartidor") {
            detenerGPS();
            console.log("📍 GPS RTDB: usuario no repartidor; publicación RTDB omitida.");
            return;
        }

        iniciarGPS(user.uid);
    } catch (error) {
        if (auth.currentUser?.uid !== user.uid) return;
        console.warn("📍 GPS RTDB: no se pudo verificar el tipo de usuario:", error);
        detenerGPS();
    }
});

function iniciarGPS(uid) {
    if (!("geolocation" in navigator)) {
        console.log("GPS no compatible");
        return;
    }

    if (watchId !== null && uidActivo === uid) return;

    detenerGPS();
    uidActivo = uid;
    referenciaUbicacion = ref(
        rtdb,
        `ubicacionesRepartidores/${uid}`
    );

    unsubscribeEstadoServicio = onSnapshot(
        doc(db, "usuarios", uid),
        (snapshot) => {
            if (!snapshot.exists()) return;

            const usuario = snapshot.data() || {};

            estadoServicioActual = usuario.estadoServicio || null;
            intervaloActualizacion =
                estadoServicioActual === "en_viaje"
                    ? 5000
                    : 30000;
        },
        (error) => {
            if (auth.currentUser?.uid !== uid) return;
            console.warn(
                "📍 GPS RTDB: no se pudo escuchar el estado del servicio:",
                error
            );
        }
    );

    onDisconnect(referenciaUbicacion)
        .update({
            activo: false,
            actualizadoEn: serverTimestamp()
        })
        .then(() => {
            desconexionConfigurada = true;
        })
        .catch((error) => {
            console.warn(
                "📍 GPS RTDB: no se pudo configurar onDisconnect:",
                error
            );
        });

    watchId = navigator.geolocation.watchPosition(
        async (position) => {
            if (!auth.currentUser || auth.currentUser.uid !== uidActivo) return;

            try {
                const lat = Number(position.coords.latitude);
                const lng = Number(position.coords.longitude);
                const ahora = Date.now();

                if (!Number.isFinite(lat) || !Number.isFinite(lng)) return;

                if (ahora - ultimaActualizacion < intervaloActualizacion) return;
                ultimaActualizacion = ahora;

                await update(
                    referenciaUbicacion,
                    {
                        uid,
                        latitud: lat,
                        longitud: lng,
                        precision: Number.isFinite(position.coords.accuracy)
                            ? position.coords.accuracy
                            : null,
                        rumbo: Number.isFinite(position.coords.heading)
                            ? position.coords.heading
                            : null,
                        velocidad: Number.isFinite(position.coords.speed)
                            ? position.coords.speed
                            : null,
                        activo: true,
                        actualizadoEn: serverTimestamp()
                    }
                );

                console.log(
                    "📍 GPS RTDB:",
                    uid,
                    lat,
                    lng,
                    estadoServicioActual || "sin_estado"
                );
            } catch (error) {
                if (error?.code === "permission-denied" || !auth.currentUser) return;

                console.error(
                    "📍 GPS RTDB MOTI GO: error actualizando ubicación:",
                    error
                );
            }
        },
        (error) => {
            if (error?.code === 1) {
                console.warn(
                    "📍 GPS MOTI GO: permiso de ubicación no concedido."
                );
                return;
            }

            console.error(
                "📍 GPS MOTI GO: error de geolocalización:",
                error
            );
        },
        {
            enableHighAccuracy: true,
            maximumAge: 5000,
            timeout: 10000
        }
    );

    console.log("📍 GPS RTDB: iniciado para", uid);
}


// Botón exclusivo para solicitar una lectura GPS nueva y sincronizarla.
const botonActualizarUbicacion = document.getElementById("btnActualizarUbicacion");
if (botonActualizarUbicacion) {
    botonActualizarUbicacion.addEventListener("click", async () => {
        const textoOriginal = botonActualizarUbicacion.textContent;
        botonActualizarUbicacion.disabled = true;
        botonActualizarUbicacion.textContent = "Obteniendo ubicación…";
        try {
            const ubicacion = await actualizarUbicacionAhora();
            botonActualizarUbicacion.textContent = "Ubicación actualizada";
            botonActualizarUbicacion.title = `Precisión GPS aproximada: ${Math.round(ubicacion.precision ?? 0)} m`;
        } catch (error) {
            console.error("📍 MOTI GO: no se pudo actualizar la ubicación manualmente:", error);
            botonActualizarUbicacion.textContent = error?.code === 1
                ? "Permite el acceso al GPS"
                : "No se pudo actualizar";
            botonActualizarUbicacion.title = error?.message || "Comprueba el GPS y los permisos del dispositivo.";
        } finally {
            setTimeout(() => {
                botonActualizarUbicacion.disabled = false;
                botonActualizarUbicacion.textContent = textoOriginal;
            }, 2500);
        }
    });
}
