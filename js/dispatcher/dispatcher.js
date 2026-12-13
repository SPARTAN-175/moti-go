// =====================================================
// MOTI GO - DISPATCHER
// =====================================================
//
// Asignación UNO POR UNO.
//
// El dispatcher:
// 1. recibe los grupos del motor;
// 2. toma un repartidor;
// 3. escribe la solicitud en Firestore;
// 4. espera respuesta REAL desde Firestore;
// 5. si acepta -> termina;
// 6. si rechaza -> siguiente;
// 7. si expira -> siguiente;
// 8. si no quedan candidatos -> sin_repartidor.
//
// =====================================================


import {
    db
}
from "../firebase-config.js";


import {
    doc,
    getDoc,
    runTransaction,
    updateDoc,
    onSnapshot,
    serverTimestamp
}
from "https://www.gstatic.com/firebasejs/12.0.0/firebase-firestore.js";


// =====================================================
// CONFIGURACIÓN
// =====================================================

const TIEMPO_ESPERA =
    20;


// =====================================================
// ESTADO
// =====================================================

// Cada pedido tiene su propio dispatcher. Un pedido no debe bloquear
// la búsqueda de otros clientes al mismo tiempo.
const dispatchersActivos = new Set();


// =====================================================
// ESPERAR RESPUESTA REAL DESDE FIREBASE
// =====================================================

function esperarRespuestaPedido(

    pedidoId,

    repartidorId

) {

    return new Promise(
        resolve => {

            console.log(
                "👂 MOTI GO: esperando respuesta Firebase:",
                pedidoId
            );


            const pedidoRef =
                doc(
                    db,
                    "pedidos",
                    pedidoId
                );


            let finalizado =
                false;


            let temporizador =
                null;


            // =============================================
            // FINALIZAR
            // =============================================

            const finalizar =
                respuesta => {

                    if (
                        finalizado
                    ) {

                        return;

                    }


                    finalizado =
                        true;


                    if (
                        temporizador
                    ) {

                        clearTimeout(
                            temporizador
                        );

                    }


                    if (
                        detenerListener
                    ) {

                        detenerListener();

                    }


                    resolve(
                        respuesta
                    );

                };


            // =============================================
            // LISTENER
            // =============================================

            const detenerListener =
                onSnapshot(

                    pedidoRef,

                    snapshot => {

                        if (
                            !snapshot.exists()
                        ) {

                            console.warn(
                                "⚠️ MOTI GO: el pedido ya no existe."
                            );


                            finalizar(
                                "cancelado"
                            );


                            return;

                        }


                        const pedido =
                            snapshot.data();


                        console.log(
                            "🔄 MOTI GO: cambio en pedido:",
                            {
                                id:
                                    pedidoId,

                                estado:
                                    pedido.estado,

                                repartidorId:
                                    pedido.repartidorId,

                                rechazo:
                                    pedido.solicitudRechazadaPor
                            }
                        );


                        // =================================
                        // ACEPTADO
                        // =================================

                        if (
                            pedido.estado ===
                            "asignado" &&

                            pedido.repartidorId ===
                            repartidorId
                        ) {

                            console.log(
                                "🎉 MOTI GO: repartidor aceptó:",
                                repartidorId
                            );


                            finalizar(
                                "aceptado"
                            );


                            return;

                        }


                        // =================================
                        // RECHAZADO
                        // =================================

                        if (
                            pedido.estado ===
                            "pendiente_asignacion" &&

                            pedido.solicitudRechazadaPor ===
                            repartidorId
                        ) {

                            console.log(
                                "❌ MOTI GO: repartidor rechazó:",
                                repartidorId
                            );


                            finalizar(
                                "rechazado"
                            );


                            return;

                        }


                        // =================================
                        // BÚSQUEDA AGOTADA / DETENIDA
                        // =================================

                        if (
                            pedido.estado ===
                            "sin_repartidor"
                        ) {

                            console.log(
                                "🛑 MOTI GO: búsqueda detenida; ya no se enviarán más solicitudes."
                            );

                            finalizar(
                                "cancelado"
                            );

                            return;

                        }


                        // =================================
                        // CLIENTE CANCELÓ
                        // =================================

                        if (
                            pedido.estado ===
                            "cancelado"
                        ) {

                            console.log(
                                "🛑 MOTI GO: cliente canceló el pedido."
                            );


                            finalizar(
                                "cancelado"
                            );


                            return;

                        }

                    },

                    error => {

                        console.error(
                            "❌ MOTI GO: error escuchando respuesta:",
                            error
                        );


                        finalizar(
                            "error"
                        );

                    }

                );


            // =============================================
            // TEMPORIZADOR
            // =============================================

            temporizador =
                setTimeout(

                    () => {

                        console.log(
                            "⌛ MOTI GO: solicitud expirada:",
                            repartidorId
                        );


                        finalizar(
                            "expirada"
                        );

                    },

                    TIEMPO_ESPERA * 1000

                );

        }
    );

}


// =====================================================
// ENVIAR SOLICITUD A UN REPARTIDOR
// =====================================================

async function enviarSolicitudRepartidor(

    pedido,

    repartidor,

    indice

) {

    const pedidoRef =
        doc(
            db,
            "pedidos",
            pedido.id
        );


    console.log("");
    console.log(
        "📤 MOTI GO: enviando solicitud"
    );


    console.log(
        `🎯 Repartidor #${indice + 1}:`,
        repartidor.nombre ||
        repartidor.id
    );


    // =================================================
    // ESCRIBIR SOLICITUD DE FORMA ATÓMICA
    // =================================================
    //
    // IMPORTANTE:
    // Nunca sobrescribimos un pedido que ya fue asignado.
    // Esto evita que una carrera entre el dispatcher y
    // "Aceptar pedido" vuelva a crear la solicitud.
    // =================================================

    const solicitudCreada =
        await runTransaction(
            db,
            async transaction => {

                const repartidorRef = doc(db, "usuarios", repartidor.id);
                const [snapshot, perfilRepartidorSnapshot] = await Promise.all([
                    transaction.get(pedidoRef),
                    transaction.get(repartidorRef)
                ]);

                if (!snapshot.exists()) {
                    return { ok: false, motivo: "pedido_no_disponible" };
                }

                if (!perfilRepartidorSnapshot.exists()) {
                    return { ok: false, motivo: "repartidor_ocupado" };
                }

                const perfilRepartidor = perfilRepartidorSnapshot.data() || {};
                if (perfilRepartidor.estadoServicio !== "disponible"
                    || perfilRepartidor.viajeActivo
                    || perfilRepartidor.listaEsperaOfertaActiva) {
                    return { ok: false, motivo: "repartidor_ocupado" };
                }

                const actual =
                    snapshot.data();

                // El pedido ya terminó su asignación.
                if (
                    actual.estado !==
                    "pendiente_asignacion"
                ) {
                    console.log(
                        "🛑 MOTI GO: no se sobrescribe el pedido. Estado actual:",
                        actual.estado
                    );

                    return { ok: false, motivo: "pedido_no_disponible" };
                }

                // Nunca tomar un pedido que ya tenga otro repartidor.
                if (
                    actual.repartidorId &&
                    actual.repartidorId !== repartidor.id
                ) {
                    console.log(
                        "🛑 MOTI GO: pedido ya tiene repartidor:",
                        actual.repartidorId
                    );

                    return { ok: false, motivo: "pedido_no_disponible" };
                }

                transaction.update(
                    pedidoRef,
                    {
                        estado:
                            "solicitud_repartidor",

                        repartidorId:
                            repartidor.id,

                        repartidorNombre:
                            repartidor.nombre ||
                            "",

                        repartidorPlaca:
                            repartidor.placa ||
                            "",

                        indiceRepartidor:
                            indice,

                        solicitudEnviadaEn:
                            serverTimestamp(),

                        actualizadoEn:
                            serverTimestamp(),

                        solicitudRechazadaPor:
                            null,

                        solicitudRechazadaEn:
                            null

                    }
                );

                return { ok: true };

            }
        );

    if (!solicitudCreada?.ok) {
        if (solicitudCreada?.motivo === "repartidor_ocupado") {
            console.log("⏭️ MOTI GO: repartidor reservado u ocupado; se continúa con el siguiente.");
            return "repartidor_ocupado";
        }

        console.log("🛑 MOTI GO: el pedido ya no está disponible para este dispatcher.");
        return "ya_asignado";
    }


    console.log(
        "📨 MOTI GO: solicitud enviada:",
        repartidor.id
    );


    // =================================================
    // ESPERAR RESPUESTA
    // =================================================

    const respuesta =
        await esperarRespuestaPedido(

            pedido.id,

            repartidor.id

        );


    return respuesta;

}


// =====================================================
// INICIAR DISPATCHER
// =====================================================

export async function iniciarDispatcher(

    pedido,

    grupos

) {

    const pedidoIdDispatcher = pedido?.id;

    if (!pedidoIdDispatcher) {
        console.error("MOTI GO: no se puede iniciar dispatcher sin ID de pedido.");
        return { asignado: false, motivo: "pedido_sin_id" };
    }

    if (dispatchersActivos.has(pedidoIdDispatcher)) {
        console.warn("MOTI GO: ya existe un dispatcher para este mismo pedido.", pedidoIdDispatcher);
        return { asignado: false, motivo: "dispatcher_activo" };
    }

    dispatchersActivos.add(pedidoIdDispatcher);


    console.log("");
    console.log(
        "🚖 MOTI GO - DISPATCHER INICIADO"
    );


    try {

        // =================================================
        // APLANAR GRUPOS
        // =================================================

        const candidatos =
            [];


        for (
            const grupo of
            (grupos || [])
        ) {

            for (
                const repartidor of
                (grupo || [])
            ) {

                if (
                    !repartidor?.id
                ) {

                    continue;

                }


                // =========================================
                // EVITAR DUPLICADOS
                // =========================================

                if (
                    candidatos.some(
                        item =>
                            item.id ===
                            repartidor.id
                    )
                ) {

                    continue;

                }


                candidatos.push(
                    repartidor
                );

            }

        }


        console.log(
            "👥 MOTI GO: candidatos:",
            candidatos.length
        );


        // =================================================
        // SIN CANDIDATOS
        // =================================================

        if (
            candidatos.length ===
            0
        ) {

            await marcarSinRepartidor(
                pedido
            );


            return {

                asignado:
                    false,

                motivo:
                    "sin_candidatos"

            };

        }


        // =================================================
        // RECORRER UNO POR UNO
        // =================================================

        for (
            let indice = 0;

            indice <
            candidatos.length;

            indice++
        ) {

            const repartidor =
                candidatos[indice];


            console.log("");
            console.log(
                `🔄 MOTI GO: ronda ${indice + 1}/${candidatos.length}`
            );


            const respuesta =
                await enviarSolicitudRepartidor(

                    pedido,

                    repartidor,

                    indice

                );


            console.log(
                "📥 MOTI GO: respuesta recibida:",
                respuesta
            );


            // =============================================
            // REPARTIDOR OCUPADO / RESERVADO POR LISTA
            // =============================================

            if (respuesta === "repartidor_ocupado") {
                console.log("➡️ MOTI GO: se omite este repartidor y continúa el radar.");
                continue;
            }

            // =============================================
            // PEDIDO YA ASIGNADO
            // =============================================

            if (
                respuesta ===
                "ya_asignado"
            ) {

                console.log(
                    "🛑 MOTI GO: el pedido ya fue asignado. Dispatcher detenido."
                );

                return {
                    asignado:
                        true
                };

            }


            // =============================================
            // ACEPTADO
            // =============================================

            if (
                respuesta ===
                "aceptado"
            ) {

                console.log(
                    "🎉 MOTI GO: PEDIDO ASIGNADO"
                );


                return {

                    asignado:
                        true,

                    repartidor

                };

            }


            // =============================================
            // CANCELADO
            // =============================================

            if (
                respuesta ===
                "cancelado"
            ) {

                console.log(
                    "🛑 MOTI GO: dispatcher detenido por cancelación."
                );


                return {

                    asignado:
                        false,

                    motivo:
                        "cancelado"

                };

            }


            // =============================================
            // RECHAZADO / EXPIRADO
            // =============================================

            console.log(
                "➡️ MOTI GO: pasando al siguiente repartidor..."
            );

        }


        // =================================================
        // TERMINAR CANDIDATOS
        // =================================================

        await marcarSinRepartidor(
            pedido
        );


        return {

            asignado:
                false,

            motivo:
                "sin_respuesta"

        };

    }
    catch (
        error
    ) {

        console.error(
            "❌ MOTI GO: error en dispatcher:",
            error
        );


        return {

            asignado:
                false,

            motivo:
                "error",

            error

        };

    }
    finally {
        dispatchersActivos.delete(pedidoIdDispatcher);
    }

}


// =====================================================
// SIN REPARTIDOR
// =====================================================

async function marcarSinRepartidor(
    pedido
) {

    try {

        await updateDoc(

            doc(
                db,
                "pedidos",
                pedido.id
            ),

            {

                estado:
                    "sin_repartidor",

                repartidorId:
                    null,

                repartidorNombre:
                    null,

                actualizadoEn:
                    serverTimestamp()

            }

        );


        console.log(
            "😕 MOTI GO: no quedan repartidores."
        );

    }
    catch (
        error
    ) {

        console.error(
            "❌ MOTI GO: error marcando sin repartidor:",
            error
        );

    }

}
