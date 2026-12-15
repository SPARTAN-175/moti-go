import { auth, db } from "./firebase-config.js";

import { signOut }
from "https://www.gstatic.com/firebasejs/12.0.0/firebase-auth.js";

import { doc, getDoc, updateDoc }
from "https://www.gstatic.com/firebasejs/12.0.0/firebase-firestore.js";

const btnLogout = document.getElementById("btnLogout");

if (btnLogout) {
    btnLogout.addEventListener("click", async (e) => {
        e.preventDefault();
        if (btnLogout.dataset.loggingOut === "1") return;
        btnLogout.dataset.loggingOut = "1";
        btnLogout.style.pointerEvents = "none";

        // Detener listeners/GPS antes de perder la sesión.
        window.dispatchEvent(new CustomEvent("moti-go:logout"));

        const user = auth.currentUser;

        try {
            // Nunca borrar viajeActivo al cerrar sesión: puede existir un pedido
            // en curso que debe recuperarse cuando el repartidor vuelva a entrar.
            // Solo marcar como no disponible si el perfil no tiene viaje activo.
            if (user) {
                try {
                    const usuarioRef = doc(db, "usuarios", user.uid);
                    const perfilSnap = await getDoc(usuarioRef);

                    if (perfilSnap.exists()) {
                        const perfil = perfilSnap.data();

                        // Mantener el comportamiento anterior para los demás tipos
                        // de cuenta; esta protección aplica solo a repartidores.
                        if (perfil.tipo !== "repartidor") {
                            await updateDoc(usuarioRef, {
                                estadoServicio: "no_disponible",
                                viajeActivo: null
                            });
                        } else {
                            const viajeActivo = perfil.viajeActivo;
                            const pedidoActivoId =
                                typeof viajeActivo === "string"
                                    ? viajeActivo
                                    : viajeActivo?.pedidoId;
                            const tieneViajeActivo =
                                typeof pedidoActivoId === "string" &&
                                pedidoActivoId.trim() !== "";

                            if (!tieneViajeActivo) {
                                await updateDoc(usuarioRef, {
                                    estadoServicio: "no_disponible"
                                });
                            } else {
                                console.log(
                                    "🔒 MOTI GO: se conserva el viaje activo al cerrar sesión:",
                                    pedidoActivoId
                                );
                            }
                        }
                    }
                } catch (error) {
                    console.warn(
                        "⚠️ MOTI GO: no se pudo actualizar el estado antes de salir; se conservarán los datos del viaje:",
                        error
                    );
                }
            }
        } finally {
            try {
                await signOut(auth);
            } catch (error) {
                console.error("❌ MOTI GO: error cerrando sesión:", error);
            }

            window.location.replace("login.html");
        }
    });
}
