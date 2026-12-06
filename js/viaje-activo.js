import { auth, db }
from "./firebase-config.js"; 

import {
    doc,
    getDoc,
    updateDoc,
    onSnapshot,
    increment,
    runTransaction,
    serverTimestamp
}
from "https://www.gstatic.com/firebasejs/12.0.0/firebase-firestore.js";

import {
    onAuthStateChanged
}
from "https://www.gstatic.com/firebasejs/12.0.0/firebase-auth.js";


// =====================================================
// VARIABLES
// =====================================================

let viajeActual = null;
let viajeId = null;

let usuarioActual = null;

let map = null;

let conductorMarker = null;
let destinoMarker = null;

let rutaControl = null;

let listenerPedido = null;
let listenerMovimiento = false;


// =====================================================
// CONTROL DE TIENDAS
// =====================================================

let tiendasPedido = [];
let indiceTiendaActual = 0;

let productosPedido = [];


// =====================================================
// ICONOS
// =====================================================

const motoIcon = L.icon({

    iconUrl:
        "../assets/icons/mototaxi.svg",

    iconSize: [42, 42],

    iconAnchor: [21, 21],

    popupAnchor: [0, -18]

});


const tiendaIcon = L.icon({

    iconUrl:
        "../assets/icons/destino.svg",

    iconSize: [40, 40],

    iconAnchor: [20, 20],

    popupAnchor: [0, -18]

});


const clienteIcon = L.icon({

    iconUrl:
        "../assets/icons/pasajero.svg",

    iconSize: [40, 40],

    iconAnchor: [20, 20],

    popupAnchor: [0, -18]

});


// =====================================================
// INICIO
// =====================================================

onAuthStateChanged(

    auth,

    async (user) => {

        if (!user) {

            volverAlDashboard();

            return;

        }


        try {

            const usuarioRef =
                doc(
                    db,
                    "usuarios",
                    user.uid
                );


            const usuarioSnap =
                await getDoc(
                    usuarioRef
                );


            if (!usuarioSnap.exists()) {

                volverAlDashboard();

                return;

            }


            usuarioActual =
                usuarioSnap.data();


            const viajeActivo =
                usuarioActual.viajeActivo;


            const pedidoId =
                typeof viajeActivo === "string"
                    ? viajeActivo
                    : viajeActivo?.pedidoId;


            console.log(
                "🚗 MOTI GO: pedido activo:",
                pedidoId
            );


            if (!pedidoId) {

                console.warn(
                    "⚠️ MOTI GO: no existe pedido activo."
                );

                volverAlDashboard();

                return;

            }


            viajeId =
                pedidoId;


            escucharPedidoActivo(
                pedidoId
            );


            escucharMovimientoConductor();

        }

        catch (error) {

            console.error(
                "❌ MOTI GO: error iniciando viaje activo:",
                error
            );

            volverAlDashboard();

        }

    }

);


// =====================================================
// ESCUCHAR PEDIDO EN TIEMPO REAL
// =====================================================

function escucharPedidoActivo(
    pedidoId
) {

    if (listenerPedido) {

        listenerPedido();

        listenerPedido = null;

    }


    listenerPedido =
        onSnapshot(

            doc(
                db,
                "pedidos",
                pedidoId
            ),

            async (snapshot) => {

                if (!snapshot.exists()) {

                    console.warn(
                        "⚠️ MOTI GO: el pedido ya no existe."
                    );

                    manejarCancelacion();

                    return;

                }


                viajeActual = {

                    id:
                        snapshot.id,

                    ...snapshot.data()

                };


                console.log(
                    "🔄 MOTI GO: pedido actualizado:",
                    viajeActual
                );


                // =====================================
                // CANCELADO
                // =====================================

                if (
                    viajeActual.estado ===
                    "cancelado"
                ) {

                    manejarCancelacion();

                    return;

                }


                // =====================================
                // CARGAR ESTRUCTURA
                // =====================================

                prepararDatosPedido();


                // =====================================
                // ACTUALIZAR INTERFAZ
                // =====================================

                actualizarInterfaz();


                await actualizarDatosVisuales();


                // =====================================
                // ENTREGADO
                // =====================================

                if (
                    viajeActual.estado ===
                    "entregado"
                ) {

                    mostrarEntregaFinalizada();

                }

            },

            (error) => {

                console.error(
                    "❌ MOTI GO: error escuchando pedido:",
                    error
                );

            }

        );

}


// =====================================================
// PREPARAR DATOS DEL PEDIDO
// =====================================================

function prepararDatosPedido() {

    productosPedido =
        Array.isArray(
            viajeActual.productos
        )
            ? viajeActual.productos
            : [];


    tiendasPedido =
        Array.isArray(
            viajeActual.tiendas
        )
            ? viajeActual.tiendas
            : [];


    /*
     * Si las tiendas vienen como objeto,
     * las convertimos a arreglo.
     */

    if (
        !Array.isArray(
            viajeActual.tiendas
        ) &&
        viajeActual.tiendas &&
        typeof viajeActual.tiendas === "object"
    ) {

        tiendasPedido =
            Object.entries(
                viajeActual.tiendas
            )
            .map(
                ([id, tienda]) => ({

                    id,

                    ...(tienda || {})

                })
            );

    }


    /*
     * Orden de las tiendas.
     */

    tiendasPedido.sort(

        (a, b) => {

            const ordenA =
                Number(
                    a.orden ??
                    a.ordenCompra ??
                    a.posicion ??
                    999
                );


            const ordenB =
                Number(
                    b.orden ??
                    b.ordenCompra ??
                    b.posicion ??
                    999
                );


            return ordenA - ordenB;

        }

    );


    /*
     * Conservamos la tienda actual
     * durante el proceso de compra.
     */

    const estadosCompra = [

        "asignado",

        "en_camino_tienda",

        "en_compra"

    ];


    if (
        estadosCompra.includes(
            viajeActual.estado
        )
    ) {

        indiceTiendaActual =
            Math.min(

                indiceTiendaActual,

                Math.max(
                    tiendasPedido.length - 1,
                    0
                )

            );

    }


    console.log(
        "🏪 MOTI GO: tiendas del pedido:",
        tiendasPedido
    );


    console.log(
        "📦 MOTI GO: productos del pedido:",
        productosPedido
    );

}


// =====================================================
// ACTUALIZAR DATOS VISUALES
// =====================================================

async function actualizarDatosVisuales() {

    if (!viajeActual) {
        return;
    }


    // =====================================
    // CLIENTE
    // =====================================

    const nombreCliente =
        viajeActual.clienteNombre ||
        "Cliente";


    const nombreElement =
        document.getElementById(
            "nombrePasajero"
        );


    if (nombreElement) {

        nombreElement.textContent =
            nombreCliente;

    }


    // =====================================
    // DESTINO
    // =====================================

    const ubicacionEntrega =
        obtenerUbicacionEntrega();


    const localidad =
        ubicacionEntrega.localidad ||
        viajeActual.localidad ||
        "Destino de entrega";


    const referencia =
        ubicacionEntrega.referencia ||
        viajeActual.referencia ||
        viajeActual.observaciones ||
        "Sin referencia";


    const destinoElement =
        document.getElementById(
            "destinoViaje"
        );


    const referenciaElement =
        document.getElementById(
            "referenciaViaje"
        );


    if (destinoElement) {

        destinoElement.textContent =
            localidad;

    }


    if (referenciaElement) {

        referenciaElement.textContent =
            referencia;

    }


    // =====================================
    // FOLIO
    // =====================================

    const numeroPedido =
        document.getElementById(
            "numeroPedido"
        );


    if (numeroPedido) {

        numeroPedido.textContent =
            viajeActual.folio ||
            `#${viajeActual.id.slice(0, 6)}`;

    }


    // =====================================
    // PEDIDO
    // =====================================

    renderizarPedido();


    // =====================================
    // MAPA
    // =====================================

    try {

        await cargarMapa();

    }

    catch (error) {

        console.error(
            "⚠️ MOTI GO: error actualizando mapa:",
            error
        );

    }

}


// =====================================================
// INTERFAZ SEGÚN ESTADO
// =====================================================

function actualizarInterfaz() {

    if (!viajeActual) {
        return;
    }


    const estado =
        viajeActual.estado;


    const estadoTitulo =
        document.getElementById(
            "estadoTitulo"
        );


    const estadoDescripcion =
        document.getElementById(
            "estadoDescripcion"
        );


    const estadoIcono =
        document.getElementById(
            "estadoIcono"
        );


    const estadoBox =
        document.getElementById(
            "estadoViaje"
        );


    const boton =
        document.getElementById(
            "btnAccion"
        );


    if (boton) {

        boton.disabled =
            false;

    }


    limpiarClasesEstado(
        estadoBox
    );

    actualizarBotonIncidencia(estado);


    switch (estado) {


        // =====================================
        // REPARTIDOR ASIGNADO
        // =====================================

        case "asignado":

            setEstadoVisual(

                "Repartidor asignado",

                "Dirígete a la primera tienda para realizar la compra.",

                "shopping_bag",

                "estado-asignado"

            );


            setBoton(

                "Ir a la tienda",

                "navigation",

                ""

            );


            actualizarProgreso(
                0
            );

            break;


        // =====================================
        // EN CAMINO A TIENDA
        // =====================================

        case "en_camino_tienda":

            setEstadoVisual(

                "En camino a la tienda",

                obtenerNombreTiendaActual(),

                "store",

                "estado-compra"

            );


            setBoton(

                "Llegué a la tienda",

                "store",

                "estado-compra"

            );


            actualizarProgreso(
                20
            );

            break;


        // =====================================
        // COMPRANDO
        // =====================================

        case "en_compra":

            setEstadoVisual(

                "Comprando productos",

                `Verifica los productos en ${obtenerNombreTiendaActual()}.`,

                "shopping_cart",

                "estado-compra"

            );


            setBoton(

                "Verificar productos",

                "fact_check",

                "estado-compra"

            );


            actualizarProgreso(
                40
            );

            break;


        // =====================================
        // PEDIDO LISTO
        // =====================================

        case "listo_entrega":

            setEstadoVisual(

                "Pedido listo",

                "Todas las compras fueron verificadas. Ya puedes dirigirte al cliente.",

                "inventory_2",

                "estado-entrega"

            );


            setBoton(

                "Ir al cliente",

                "navigation",

                "estado-entrega"

            );


            actualizarProgreso(
                60
            );

            break;


        // =====================================
        // EN CAMINO AL CLIENTE
        // =====================================

        case "en_camino_cliente":

            setEstadoVisual(

                "En camino al cliente",

                "Sigue la ruta hasta el punto de entrega.",

                "local_shipping",

                "estado-entrega"

            );


            setBoton(

                "Llegué al cliente",

                "location_on",

                "estado-entrega"

            );


            actualizarProgreso(
                80
            );

            break;


        // =====================================
        // ENTREGANDO
        // =====================================

        case "entregando":

            setEstadoVisual(

                "Confirmando entrega",

                "Solicita al cliente su código de entrega.",

                "verified_user",

                "estado-confirmacion"

            );


            setBoton(

                "Confirmar entrega",

                "verified",

                "estado-confirmacion"

            );


            actualizarProgreso(
                90
            );


            /*
             * Mostramos automáticamente
             * el panel del código.
             */

            mostrarConfirmacionEntrega();

            break;


        // =====================================
        // INCIDENCIA DE ENTREGA
        // =====================================

        case "incidencia_entrega":

            setEstadoVisual(
                "Entrega con incidencia",
                "El reporte fue registrado y el pedido quedó pendiente de revisión.",
                "report_problem",
                "estado-finalizado"
            );

            setBoton(
                "Incidencia registrada",
                "check_circle",
                ""
            );

            if (boton) boton.disabled = true;
            actualizarProgreso(100);
            break;


        // =====================================
        // ENTREGADO
        // =====================================

        case "entregado":

            setEstadoVisual(

                "Pedido entregado",

                "La entrega fue confirmada correctamente.",

                "check_circle",

                "estado-finalizado"

            );


            setBoton(

                "Pedido entregado",

                "check_circle",

                ""

            );


            if (boton) {

                boton.disabled =
                    true;

            }


            actualizarProgreso(
                100
            );

            break;


        // =====================================
        // CANCELADO
        // =====================================

        case "cancelado":

            setEstadoVisual(

                "Pedido cancelado",

                "El pedido fue cancelado por el cliente.",

                "cancel",

                "estado-finalizado"

            );


            setBoton(

                "Pedido cancelado",

                "cancel",

                ""

            );


            if (boton) {

                boton.disabled =
                    true;

            }

            break;


        // =====================================
        // DESCONOCIDO
        // =====================================

        default:

            console.warn(
                "⚠️ MOTI GO: estado desconocido:",
                estado
            );


            setEstadoVisual(

                "Pedido asignado",

                "Revisa el pedido y dirígete a la tienda.",

                "shopping_bag",

                "estado-asignado"

            );


            setBoton(

                "Ir a la tienda",

                "navigation",

                ""

            );

    }

}


// =====================================================
// ESTADO VISUAL
// =====================================================

function actualizarBotonIncidencia(estado) {

    const boton = document.getElementById("btnIncidencia");

    if (!boton) return;

    const estadosPermitidos = [
        "asignado",
        "en_camino_tienda",
        "en_compra",
        "listo_entrega",
        "en_camino_cliente",
        "entregando"
    ];

    boton.hidden = !estadosPermitidos.includes(estado);

}


// =====================================================
// PANEL DE INCIDENCIA
// =====================================================

function mostrarPanelIncidencia() {

    const panel = document.getElementById("panelIncidencia");
    const motivo = document.getElementById("incidenciaMotivo");
    const comentario = document.getElementById("incidenciaComentario");
    const mensaje = document.getElementById("incidenciaMensaje");

    if (!panel) return;

    if (motivo) motivo.value = "";
    if (comentario) comentario.value = "";
    if (mensaje) { mensaje.hidden = true; mensaje.textContent = ""; }

    panel.classList.remove("oculto");
    panel.setAttribute("aria-hidden", "false");

    setTimeout(() => motivo?.focus(), 80);
}

function cerrarPanelIncidencia() {

    const panel = document.getElementById("panelIncidencia");

    if (!panel) return;

    panel.classList.add("oculto");
    panel.setAttribute("aria-hidden", "true");
}

function mostrarErrorIncidencia(mensajeTexto) {

    const mensaje = document.getElementById("incidenciaMensaje");

    if (!mensaje) return;

    mensaje.textContent = mensajeTexto;
    mensaje.hidden = false;
}

async function reportarIncidenciaEntrega() {

    if (!viajeId || !viajeActual || !auth.currentUser) return;

    const boton = document.getElementById("btnConfirmarIncidencia");
    const motivo = document.getElementById("incidenciaMotivo")?.value || "";
    const comentario = (document.getElementById("incidenciaComentario")?.value || "").trim();

    if (!motivo) {
        mostrarErrorIncidencia("Selecciona el motivo de la incidencia.");
        return;
    }

    if (boton) {
        boton.disabled = true;
        boton.innerHTML = '<span class="material-symbols-outlined">progress_activity</span> Registrando...';
    }

    try {

        const ahoraCliente = new Date().toISOString();
        const incidenciaRef = doc(db, "incidenciasEntrega", viajeId);
        const devolucionRef = doc(db, "devolucionesInventario", viajeId);

        await runTransaction(db, async (transaction) => {

            const pedidoRef = doc(db, "pedidos", viajeId);
            const repartidorRef = doc(db, "usuarios", auth.currentUser.uid);

            const pedidoSnap = await transaction.get(pedidoRef);
            const repartidorSnap = await transaction.get(repartidorRef);
            const incidenciaSnap = await transaction.get(incidenciaRef);
            const devolucionSnap = await transaction.get(devolucionRef);

            if (!pedidoSnap.exists()) {
                throw new Error("El pedido ya no existe.");
            }

            if (!repartidorSnap.exists()) {
                throw new Error("No se encontró el perfil del repartidor.");
            }

            const pedido = pedidoSnap.data();

            if (pedido.estado === "entregado") {
                throw new Error("Este pedido ya fue entregado.");
            }

            // =============================================
            // IDEMPOTENCIA
            // =============================================
            // Si el reporte ya se registró, solamente
            // aseguramos que el repartidor quede disponible.
            // No volvemos a tocar inventario.
            // =============================================

            if (
                incidenciaSnap.exists() &&
                incidenciaSnap.data().inventarioProcesado === true
            ) {

                transaction.update(
                    repartidorRef,
                    {
                        viajeActivo: null,
                        estadoServicio: "disponible",
                        actualizadoEn: serverTimestamp(),
                        viajeCanceladoEn: serverTimestamp(),
                        viajeCanceladoMotivo: "incidencia_entrega"
                    }
                );

                return;

            }

            const productos = Array.isArray(pedido.productos)
                ? pedido.productos
                : [];

            const operaciones = new Map();

            productos.forEach((producto) => {

                const tiendaId =
                    producto.tiendaId ||
                    producto.idTienda ||
                    producto.tienda_id;

                const productoId =
                    producto.productoId ||
                    producto.id;

                if (!tiendaId || !productoId) return;

                const inventarioId =
                    `${tiendaId}_${productoId}`;

                const cantidadSolicitada = Math.max(
                    0,
                    Number(
                        producto.cantidad ??
                        producto.qty ??
                        producto.cantidadSolicitada ??
                        1
                    )
                );

                const cantidadComprada = Math.max(
                    0,
                    Number(
                        producto.cantidadComprada ??
                        0
                    )
                );

                const procesado =
                    producto.inventarioProcesado === true;

                const estadoCompra =
                    producto.estadoCompra ||
                    producto.estado ||
                    "pendiente";

                const actual =
                    operaciones.get(inventarioId) ||
                    {
                        inventarioId,
                        tiendaId,
                        productoId,
                        nombre: producto.nombre || "Producto",
                        liberarReserva: 0,
                        devolucionPendiente: 0
                    };

                // -----------------------------------------
                // AÚN NO SE HABÍA PROCESADO EN LA TIENDA
                // -----------------------------------------
                // La reserva sigue ocupando stock, pero el
                // producto físicamente continúa en la tienda.
                // Por eso solamente liberamos reservado.
                // -----------------------------------------

                if (!procesado) {

                    actual.liberarReserva +=
                        cantidadSolicitada;

                }

                // -----------------------------------------
                // YA SE HABÍA COMPRADO
                // -----------------------------------------
                // existencia ya fue reducida y reservado ya
                // fue liberado. El producto está físicamente
                // con el repartidor, así que NO lo volvemos a
                // existencia todavía.
                // -----------------------------------------

                else if (
                    estadoCompra === "disponible" &&
                    cantidadComprada > 0
                ) {

                    actual.devolucionPendiente +=
                        cantidadComprada;

                }

                operaciones.set(
                    inventarioId,
                    actual
                );

            });

            const inventarios = [];

            for (const operacion of operaciones.values()) {

                const inventarioRef = doc(
                    db,
                    "inventarios",
                    operacion.inventarioId
                );

                const inventarioSnap =
                    await transaction.get(
                        inventarioRef
                    );

                if (!inventarioSnap.exists()) {
                    throw new Error(
                        `No se encontró el inventario de "${operacion.nombre}".`
                    );
                }

                inventarios.push({
                    ...operacion,
                    referencia: inventarioRef,
                    snapshot: inventarioSnap
                });

            }

            // =============================================
            // LIBERAR SOLAMENTE LAS RESERVAS NO PROCESADAS
            // =============================================

            inventarios.forEach((item) => {

                if (item.liberarReserva <= 0) return;

                const datos = item.snapshot.data();

                const existencia = Math.max(
                    0,
                    Number(datos.existencia || 0)
                );

                const reservado = Math.max(
                    0,
                    Number(datos.reservado || 0)
                );

                const nuevoReservado = Math.max(
                    0,
                    reservado - item.liberarReserva
                );

                transaction.update(
                    item.referencia,
                    {
                        reservado: nuevoReservado,
                        disponible: existencia > 0,
                        actualizadoEn: serverTimestamp()
                    }
                );

            });

            // =============================================
            // PREPARAR DEVOLUCIÓN FÍSICA PENDIENTE
            // =============================================

            const itemsPendientes = [];

            const tiendaIdsDevolucion = new Set();

            inventarios.forEach((item) => {

                if (item.devolucionPendiente <= 0) return;

                tiendaIdsDevolucion.add(item.tiendaId);

                itemsPendientes.push({
                    inventarioId: item.inventarioId,
                    tiendaId: item.tiendaId,
                    productoId: item.productoId,
                    nombre: item.nombre,
                    cantidad: item.devolucionPendiente,
                    estado: "pendiente_recepcion"
                });

            });

            const tieneDevolucionPendiente =
                itemsPendientes.length > 0;

            const devolucion = {
                pedidoId: viajeId,
                repartidorId: auth.currentUser.uid,
                estado: tieneDevolucionPendiente
                    ? "pendiente_recepcion"
                    : "sin_productos_fisicos",
                requiereRecepcionTienda:
                    tieneDevolucionPendiente,
                inventarioRestituido: false,
                tiendaIds:
                    Array.from(tiendaIdsDevolucion),
                items: itemsPendientes,
                creadaEn: serverTimestamp(),
                actualizadaEn: serverTimestamp()
            };

            transaction.set(
                devolucionRef,
                devolucion,
                { merge: true }
            );

            // =============================================
            // REGISTRO DE INCIDENCIA
            // =============================================

            const incidencia = {
                pedidoId: viajeId,
                repartidorId: auth.currentUser.uid,
                clienteId:
                    pedido.clienteId ||
                    pedido.usuarioId ||
                    pedido.uidCliente ||
                    null,
                negocioIds:
                    Array.from(
                        new Set(
                            productos
                                .map(
                                    p =>
                                        p.tiendaId ||
                                        p.idTienda ||
                                        p.tienda_id
                                )
                                .filter(Boolean)
                        )
                    ),
                motivo,
                comentario:
                    comentario.slice(0, 500),
                estado: "pendiente",
                inventarioProcesado: true,
                reservasNoProcesadasLiberadas: true,
                devolucionPendiente:
                    tieneDevolucionPendiente,
                devolucionId: viajeId,
                creadaEn: serverTimestamp(),
                actualizadaEn: serverTimestamp(),
                fechaCliente: ahoraCliente
            };

            transaction.set(
                incidenciaRef,
                incidencia,
                { merge: true }
            );

            // =============================================
            // CERRAR PEDIDO COMO INCIDENCIA
            // =============================================

            transaction.update(
                pedidoRef,
                {
                    estado: "incidencia_entrega",
                    incidenciaId: viajeId,
                    incidenciaEntrega: incidencia,
                    entregaConfirmada: false,
                    devolucionInventarioPendiente:
                        tieneDevolucionPendiente,
                    actualizadoEn: serverTimestamp()
                }
            );

            // =============================================
            // LIBERAR REPARTIDOR
            // =============================================

            transaction.update(
                repartidorRef,
                {
                    viajeActivo: null,
                    estadoServicio: "disponible",
                    actualizadoEn: serverTimestamp(),
                    viajeCanceladoEn: serverTimestamp(),
                    viajeCanceladoMotivo: "incidencia_entrega"
                }
            );

        });

        cerrarPanelIncidencia();

        window.motiGoNotificar(
            "Incidencia registrada. Las reservas pendientes fueron liberadas y los productos recogidos quedaron registrados para devolución a la tienda. Ya estás disponible para otro servicio."
        );

        if (listenerPedido) {
            listenerPedido();
            listenerPedido = null;
        }

        setTimeout(() => {
            window.location.replace(
                "dashboard-repartidor.html"
            );
        }, 900);

    }
    catch (error) {

        console.error(
            "❌ MOTI GO: error registrando incidencia de entrega:",
            error
        );

        mostrarErrorIncidencia(
            error.message ||
            "No se pudo registrar la incidencia."
        );

        if (boton) {
            boton.disabled = false;
            boton.innerHTML =
                '<span class="material-symbols-outlined">send</span> Reportar y finalizar';
        }

    }

}

function setEstadoVisual(
    titulo,
    descripcion,
    icono,
    clase
) {

    const tituloElement =
        document.getElementById(
            "estadoTitulo"
        );


    const descripcionElement =
        document.getElementById(
            "estadoDescripcion"
        );


    const iconoElement =
        document.getElementById(
            "estadoIcono"
        );


    const estadoBox =
        document.getElementById(
            "estadoViaje"
        );


    if (tituloElement) {

        tituloElement.textContent =
            titulo;

    }


    if (descripcionElement) {

        descripcionElement.textContent =
            descripcion;

    }


    if (iconoElement) {

        iconoElement.textContent =
            icono;

    }


    if (estadoBox) {

        estadoBox.classList.add(
            clase
        );

    }

}


// =====================================================
// BOTÓN
// =====================================================

function setBoton(
    texto,
    icono,
    clase
) {

    const boton =
        document.getElementById(
            "btnAccion"
        );


    const textoElement =
        document.getElementById(
            "btnAccionTexto"
        );


    const iconoElement =
        document.getElementById(
            "btnAccionIcono"
        );


    if (textoElement) {

        textoElement.textContent =
            texto;

    }


    if (iconoElement) {

        iconoElement.textContent =
            icono;

    }


    if (boton) {

        boton.classList.remove(

            "estado-compra",

            "estado-entrega",

            "estado-confirmacion"

        );


        if (clase) {

            boton.classList.add(
                clase
            );

        }

    }

}


// =====================================================
// LIMPIAR CLASES DE ESTADO
// =====================================================

function limpiarClasesEstado(
    elemento
) {

    if (!elemento) {
        return;
    }


    elemento.classList.remove(

        "estado-asignado",

        "estado-compra",

        "estado-entrega",

        "estado-confirmacion",

        "estado-finalizado"

    );

}


// =====================================================
// PROGRESO VISUAL DEL REPARTIDOR
// =====================================================

function actualizarProgreso(
    porcentaje
) {

    const barra =
        document.getElementById(
            "progresoActivo"
        );


    if (barra) {

        barra.style.width =
            porcentaje + "%";

    }


    const pasos = [

        document.getElementById(
            "pasoCompra"
        ),

        document.getElementById(
            "pasoVerificacion"
        ),

        document.getElementById(
            "pasoEntrega"
        ),

        document.getElementById(
            "pasoFinal"
        )

    ];


    pasos.forEach(
        paso => {

            if (paso) {

                paso.classList.remove(

                    "activo",

                    "completado"

                );

            }

        }
    );


    if (porcentaje >= 100) {

        pasos.forEach(
            paso => {

                if (paso) {

                    paso.classList.add(
                        "completado"
                    );

                }

            }
        );

        return;

    }


    if (porcentaje >= 80) {

        marcarPaso(
            pasos,
            0,
            true
        );

        marcarPaso(
            pasos,
            1,
            true
        );

        marcarPaso(
            pasos,
            2,
            true
        );

        return;

    }


    if (porcentaje >= 40) {

        marcarPaso(
            pasos,
            0,
            true
        );

        marcarPaso(
            pasos,
            1,
            true
        );

        return;

    }


    marcarPaso(
        pasos,
        0,
        false
    );

}


// =====================================================
// MARCAR PASO
// =====================================================

function marcarPaso(
    pasos,
    indice,
    activo
) {

    const paso =
        pasos[indice];


    if (!paso) {
        return;
    }


    paso.classList.add(
        activo
            ? "activo"
            : "completado"
    );

}


// =====================================================
// RENDERIZAR PEDIDO
// =====================================================

function renderizarPedido() {

    const contenedor =
        document.getElementById(
            "tiendasPedido"
        );


    if (!contenedor) {
        return;
    }


    if (
        tiendasPedido.length === 0
    ) {

        contenedor.innerHTML = `

            <div class="pedido-cargando">

                <span class="material-symbols-outlined">
                    inventory_2
                </span>

                <span>
                    No se encontraron tiendas en el pedido.
                </span>

            </div>

        `;

        return;

    }


    let html = "";


    tiendasPedido.forEach(

        (tienda, indice) => {

            const tiendaId =
                tienda.id ||
                tienda.tiendaId ||
                tienda.idTienda ||
                "";


            const nombre =
                tienda.nombre ||
                tienda.nombreTienda ||
                tienda.tiendaNombre ||
                `Tienda ${indice + 1}`;


            const productos =
                obtenerProductosTienda(
                    tienda,
                    tiendaId
                );


            const activa =
                indice ===
                indiceTiendaActual;


            html += `

                <div
                    class="tienda-pedido"
                    data-tienda-index="${indice}"
                >

                    <div class="tienda-header">

                        <div class="tienda-identidad">

                            <div class="tienda-icono">

                                <span class="material-symbols-outlined">
                                    store
                                </span>

                            </div>

                            <div class="tienda-nombre">

                                <strong>
                                    ${escaparHTML(nombre)}
                                </strong>

                                <small>
                                    ${
                                        activa
                                            ? "Tienda actual"
                                            : `Tienda ${indice + 1}`
                                    }
                                </small>

                            </div>

                        </div>


                        <div class="tienda-numero">

                            ${indice + 1}/${tiendasPedido.length}

                        </div>

                    </div>


                    <div class="productos-lista">

                        ${
                            productos.length

                                ? productos.map(

                                    (
                                        producto,
                                        productoIndice
                                    ) =>

                                        renderizarProducto(

                                            producto,

                                            tienda,

                                            indice,

                                            productoIndice

                                        )

                                ).join("")

                                : `

                                    <div class="pedido-cargando">

                                        <span>
                                            No hay productos registrados para esta tienda.
                                        </span>

                                    </div>

                                `
                        }

                    </div>

                </div>

            `;

        }

    );


    contenedor.innerHTML =
        html;


    configurarBotonesProductos();


    actualizarResumenPedido();

}


// =====================================================
// OBTENER PRODUCTOS DE TIENDA
// =====================================================

function obtenerProductosTienda(
    tienda,
    tiendaId
) {

    const candidatos =
        productosPedido.filter(

            producto => {

                const productoTiendaId =
                    producto.tiendaId ||
                    producto.idTienda ||
                    producto.tienda_id ||
                    producto.tienda?.id ||
                    producto.tienda?.tiendaId;


                if (
                    productoTiendaId &&
                    tiendaId
                ) {

                    return String(
                        productoTiendaId
                    ) === String(
                        tiendaId
                    );

                }


                const nombreTiendaProducto =
                    producto.tiendaNombre ||
                    producto.nombreTienda ||
                    producto.tienda?.nombre;


                const nombreTienda =
                    tienda.nombre ||
                    tienda.nombreTienda;


                if (
                    nombreTiendaProducto &&
                    nombreTienda
                ) {

                    return (
                        nombreTiendaProducto ===
                        nombreTienda
                    );

                }


                return false;

            }

        );


    if (
        candidatos.length === 0 &&
        Array.isArray(
            tienda.productos
        )
    ) {

        return tienda.productos;

    }


    return candidatos;

}


// =====================================================
// RENDERIZAR PRODUCTO
// =====================================================

function renderizarProducto(
    producto,
    tienda,
    tiendaIndice,
    productoIndice
) {

    const estado =
        producto.estadoCompra ||
        producto.estado ||
        "pendiente";


    const disponible =
        estado === "disponible";


    const noDisponible =
        estado === "no_disponible";


    // Una vez que el producto deja de estar pendiente, queda verificado.
    // No permitimos alternar su estado después de marcarlo.
    const productoVerificado =
        estado !== "pendiente" || producto.inventarioProcesado === true;

    const claseEstado =
        disponible
            ? "disponible"
            : noDisponible
                ? "no-disponible"
                : "";

    const claseBloqueo = productoVerificado ? " producto-verificado" : "";


    const nombre =
        producto.nombre ||
        producto.productoNombre ||
        producto.descripcion ||
        "Producto";


    const cantidad =
        Number(
            producto.cantidad ??
            producto.qty ??
            producto.cantidadSolicitada ??
            1
        );


    const precio =
        Number(
            producto.precio ??
            producto.precioUnitario ??
            producto.precioVenta ??
            0
        );


    const estadoIcono =
        disponible
            ? "check"
            : noDisponible
                ? "close"
                : "remove";


    const etiqueta =
        disponible
            ? "Disponible"
            : noDisponible
                ? "No disponible"
                : "Pendiente";


    return `

        <div
            class="producto-item ${claseEstado}${claseBloqueo}"
            data-tienda-index="${tiendaIndice}"
            style="${productoVerificado ? 'opacity:.62;filter:grayscale(1);background:#f1f3f5;' : ''}"
            data-producto-index="${productoIndice}"
        >

            <div class="producto-info">

                <span class="producto-nombre">

                    ${escaparHTML(nombre)}

                </span>

                <span class="producto-cantidad">

                    Cantidad: ${cantidad}

                </span>

            </div>


            <div class="producto-precio">

                ${
                    precio > 0

                        ? "$" +
                          (
                              precio *
                              cantidad
                          ).toFixed(2)

                        : ""
                }

            </div>


            <button
                type="button"
                class="producto-estado"
                data-tienda-index="${tiendaIndice}"
                data-producto-index="${productoIndice}"
                title="${productoVerificado ? 'Producto verificado; ya no se puede modificar' : etiqueta}"
                ${productoVerificado ? 'disabled aria-disabled="true" style="opacity:.45;cursor:not-allowed;pointer-events:none;"' : ''}
            >

                <span class="material-symbols-outlined">

                    ${estadoIcono}

                </span>

            </button>

        </div>

    `;

}


// =====================================================
// BOTONES DE PRODUCTOS
// =====================================================

function configurarBotonesProductos() {

    const botones =
        document.querySelectorAll(
            ".producto-estado"
        );


    botones.forEach(

        boton => {

            boton.addEventListener(

                "click",

                async () => {

                    const tiendaIndice =
                        Number(
                            boton.dataset.tiendaIndex
                        );


                    const productoIndice =
                        Number(
                            boton.dataset.productoIndex
                        );


                    await cambiarDisponibilidadProducto(

                        tiendaIndice,

                        productoIndice

                    );

                }

            );

        }

    );

}


// =====================================================
// CAMBIAR DISPONIBILIDAD
// =====================================================

async function cambiarDisponibilidadProducto(
    tiendaIndice,
    productoIndice
) {

    const tienda =
        tiendasPedido[
            tiendaIndice
        ];


    if (!tienda) {
        return;
    }


    const productos =
        obtenerProductosTienda(

            tienda,

            tienda.id ||
            tienda.tiendaId ||
            tienda.idTienda ||
            ""

        );


    const producto =
        productos[
            productoIndice
        ];


    if (!producto) {

        console.warn(
            "⚠️ MOTI GO: producto no encontrado."
        );

        return;

    }

    const estadoGuardado = producto.estadoCompra || producto.estado || "pendiente";
    if (estadoGuardado !== "pendiente" || producto.inventarioProcesado === true) {
        console.warn("MOTI GO: producto ya verificado; se bloquea cualquier cambio.", producto.nombre);
        return;
    }

    const estadoActual =
        producto.estadoCompra ||
        producto.estado ||
        "pendiente";


    const nuevoEstado =
        estadoActual === "disponible"
            ? "no_disponible"
            : "disponible";


    const productoOriginalIndex =
        productosPedido.findIndex(

            p => {

                if (
                    producto.id &&
                    p.id
                ) {

                    return (
                        String(p.id) ===
                        String(producto.id)
                    );

                }


                return (
                    p === producto
                );

            }

        );


    if (
        productoOriginalIndex === -1
    ) {

        console.warn(
            "⚠️ MOTI GO: no se pudo localizar el producto original."
        );

        return;

    }


    const productosActualizados =
        productosPedido.map(

            (p, index) => {

                if (
                    index !==
                    productoOriginalIndex
                ) {

                    return p;

                }


                return {

                    ...p,

                    estadoCompra:
                        nuevoEstado,

                    estado:
                        nuevoEstado

                };

            }

        );


    try {

        await updateDoc(

            doc(
                db,
                "pedidos",
                viajeId
            ),

            {

                productos:
                    productosActualizados

            }

        );
        productosPedido =
    productosActualizados;


actualizarResumenPedido();
        


        console.log(
            "🛒 MOTI GO: producto actualizado:",
            producto.nombre,
            nuevoEstado
        );

    }

    catch (error) {

        console.error(
            "❌ MOTI GO: error actualizando producto:",
            error
        );


        window.motiGoNotificar(
            "No se pudo actualizar el estado del producto."
        );

    }

}


// =====================================================
// RESUMEN DEL PEDIDO
// =====================================================

function actualizarResumenPedido() {

    const cantidadElement =
        document.getElementById(
            "cantidadProductos"
        );


    const totalElement =
        document.getElementById(
            "totalPedido"
        );


    const cantidad =
        productosPedido.reduce(

            (
                total,
                producto
            ) => {

                return (
                    total +
                    Number(
                        producto.cantidad ??
                        producto.qty ??
                        producto.cantidadSolicitada ??
                        1
                    )
                );

            },

            0

        );


    const total =
        productosPedido.reduce(

            (
                acumulado,
                producto
            ) => {

                const precio =
                    Number(
                        producto.precio ??
                        producto.precioUnitario ??
                        producto.precioVenta ??
                        0
                    );


                const cantidadProducto =
                    Number(
                        producto.cantidad ??
                        producto.qty ??
                        producto.cantidadSolicitada ??
                        1
                    );


                const estadoCompra =
    producto.estadoCompra ||
    producto.estado ||
    "pendiente";


const noDisponible =
    estadoCompra ===
    "no_disponible";


return (
    acumulado +
    (
        noDisponible
            ? 0
            : precio *
              cantidadProducto
    )
);

            },

            0

        );


    if (cantidadElement) {

        cantidadElement.textContent =
            `${cantidad} producto${cantidad === 1 ? "" : "s"}`;

    }


    if (totalElement) {

        totalElement.textContent =
            "$" +
            total.toFixed(2);

    }

}


// =====================================================
// BOTÓN PRINCIPAL
// =====================================================

const btnIncidencia = document.getElementById("btnIncidencia");

if (btnIncidencia) {
    btnIncidencia.addEventListener("click", () => {
        mostrarPanelIncidencia();
    });
}

const btnCerrarIncidencia = document.getElementById("btnCerrarIncidencia");

if (btnCerrarIncidencia) {
    btnCerrarIncidencia.addEventListener("click", cerrarPanelIncidencia);
}

const btnConfirmarIncidencia = document.getElementById("btnConfirmarIncidencia");

if (btnConfirmarIncidencia) {
    btnConfirmarIncidencia.addEventListener("click", reportarIncidenciaEntrega);
}

const panelIncidencia = document.getElementById("panelIncidencia");

if (panelIncidencia) {
    panelIncidencia.addEventListener("click", (event) => {
        if (event.target === panelIncidencia) cerrarPanelIncidencia();
    });
}


const botonAccion =
    document.getElementById(
        "btnAccion"
    );


if (botonAccion) {

    botonAccion.addEventListener(

        "click",

        async (event) => {

            /*
             * Cuando estamos en ENTREGANDO,
             * el botón valida el código.
             */

            if (
                viajeActual?.estado ===
                "entregando"
            ) {

                event.stopImmediatePropagation();

                await validarCodigoEntrega();

                return;

            }


            await ejecutarAccion();

        },

        true

    );

}


// =====================================================
// EJECUTAR ACCIÓN
// =====================================================

async function ejecutarAccion() {

    if (!viajeActual) {
        return;
    }


    console.log(
        "🛵 MOTI GO: acción:",
        viajeActual.estado
    );


    switch (
        viajeActual.estado
    ) {


        // =====================================
        // ASIGNADO → IR A TIENDA
        // =====================================

        case "asignado":

            await cambiarEstado(
                "en_camino_tienda"
            );

            break;


        // =====================================
        // EN CAMINO A TIENDA → LLEGÓ
        // =====================================

        case "en_camino_tienda":

            await cambiarEstado(
                "en_compra"
            );

            break;


        // =====================================
        // EN COMPRA
        // =====================================

        case "en_compra":

    if (
        !todosLosProductosVerificados()
    ) {

        window.motiGoNotificar(
            "Debes verificar todos los productos antes de continuar."
        );

        return;

    }


    // =========================================
    // CONVERTIR RESERVA EN COMPRA REAL
    // =========================================

    try {

        await finalizarCompraTiendaActual();

    }

    catch (error) {

        console.error(
            "❌ MOTI GO: no se pudo finalizar la compra:",
            error
        );


        window.motiGoNotificar(
            error.message ||
            "No se pudo actualizar el inventario."
        );


        return;

    }


            /*
             * Si hay otra tienda,
             * avanzamos hacia ella.
             */

            if (
                indiceTiendaActual <
                tiendasPedido.length - 1
            ) {

                indiceTiendaActual++;


                console.log(
                    "🏪 MOTI GO: siguiente tienda:",
                    indiceTiendaActual
                );


                await cambiarEstado(
                    "en_camino_tienda"
                );


                return;

            }


            /*
             * Ya terminamos todas las tiendas.
             */

            await cambiarEstado(
                "listo_entrega"
            );

            break;


        // =====================================
        // PEDIDO LISTO → IR AL CLIENTE
        // =====================================

        case "listo_entrega":

            await cambiarEstado(
                "en_camino_cliente"
            );

            break;


        // =====================================
        // EN CAMINO AL CLIENTE → LLEGÓ
        // =====================================

        case "en_camino_cliente":

            await cambiarEstado(
                "entregando"
            );

            break;


        // =====================================
        // ENTREGANDO
        // =====================================

        case "entregando":

            mostrarConfirmacionEntrega();

            break;


        // =====================================
        // ENTREGADO
        // =====================================

        case "entregado":

            return;


        default:

            console.warn(
                "⚠️ MOTI GO: estado sin acción:",
                viajeActual.estado
            );

    }

}


// =====================================================
// VERIFICAR PRODUCTOS
// =====================================================

function todosLosProductosVerificados() {

    const tienda =
        obtenerTiendaActual();


    if (!tienda) {

        return false;

    }


    const tiendaId =
        tienda.id ||
        tienda.tiendaId ||
        tienda.idTienda ||
        "";


    const productos =
        obtenerProductosTienda(
            tienda,
            tiendaId
        );


    if (
        productos.length === 0
    ) {

        return true;

    }


    return productos.every(

        producto => {

            const estado =
                producto.estadoCompra ||
                producto.estado;


            return (

                estado ===
                    "disponible"

                ||

                estado ===
                    "no_disponible"

            );

        }

    );

}

// =====================================================
// FINALIZAR COMPRA DE LA TIENDA ACTUAL
// =====================================================
//
// REGLAS MOTI GO:
//
// ✅ Disponible:
//    existencia -= cantidad solicitada
//    reservado  -= cantidad solicitada
//
// ❌ No disponible:
//    existencia no cambia
//    reservado -= cantidad solicitada
//
// 💰 La comisión de la tienda se calcula
//    SOLAMENTE sobre la venta REAL.
//
// 🛵 La tarifa del repartidor NO se modifica.
//
// 🔐 Cada tienda tiene un movimiento independiente:
//
//    movimientosTiendas/{pedidoId}_{tiendaId}
//
//    Esto evita duplicar cargos.
//
// =====================================================

async function finalizarCompraTiendaActual() {

    if (!viajeId) {

        throw new Error(
            "No existe un pedido activo."
        );

    }


    const tienda =
        obtenerTiendaActual();


    if (!tienda) {

        throw new Error(
            "No se encontró la tienda actual."
        );

    }


    const tiendaId =
        tienda.id ||
        tienda.tiendaId ||
        tienda.idTienda ||
        "";


    if (!tiendaId) {

        throw new Error(
            "La tienda actual no tiene un ID válido."
        );

    }


    const productosTienda =
        obtenerProductosTienda(
            tienda,
            tiendaId
        );


    if (
        productosTienda.length === 0
    ) {

        console.log(
            "ℹ️ MOTI GO: no hay productos para procesar en esta tienda."
        );

        return;

    }


    // =================================================
    // PREPARAR PRODUCTOS DE ESTA TIENDA
    // =================================================

    const productosProcesados =
        productosTienda
            .filter(
                producto =>
                    producto.inventarioProcesado !== true
            )
            .map(
                producto => {

                    const productoId =
                        producto.productoId ||
                        producto.id;


                    const cantidadSolicitada =
                        Number(
                            producto.cantidad ??
                            producto.qty ??
                            producto.cantidadSolicitada ??
                            1
                        );


                    const estado =
                        producto.estadoCompra ||
                        producto.estado ||
                        "pendiente";


                    const precio =
                        Number(
                            producto.precio ??
                            producto.precioUnitario ??
                            producto.precioVenta ??
                            0
                        ) || 0;


                    return {

                        productoId,

                        cantidadSolicitada,

                        estado,

                        nombre:
                            producto.nombre ||
                            "Producto",

                        precio

                    };

                }
            );


    // =================================================
    // VALIDAR PRODUCTOS
    // =================================================

    productosProcesados.forEach(
        producto => {

            if (
    !producto.productoId
) {

    throw new Error(
        `El producto "${producto.nombre}" no tiene productoId.`
    );

}

            if (
                producto.cantidadSolicitada <= 0
            ) {

                throw new Error(
                    `La cantidad de "${producto.nombre}" no es válida.`
                );

            }


            if (
                producto.estado !== "disponible" &&
                producto.estado !== "no_disponible"
            ) {

                throw new Error(
                    `El producto "${producto.nombre}" todavía no ha sido verificado.`
                );

            }

        }
    );


    // =================================================
    // TRANSACCIÓN
    // =================================================

    await runTransaction(

        db,

        async transaction => {

            const pedidoRef =
                doc(
                    db,
                    "pedidos",
                    viajeId
                );


             // =========================================
            // LEER PEDIDO
            // =========================================

            const pedidoSnapshot =
                await transaction.get(
                    pedidoRef
                );


            if (
                !pedidoSnapshot.exists()
            ) {

                throw new Error(
                    "El pedido ya no existe."
                );

            }


            const pedido =
                pedidoSnapshot.data();


            const productosPedido =
                Array.isArray(
                    pedido.productos
                )
                    ? pedido.productos
                    : [];



            // =========================================
            // LEER INVENTARIOS
            // =========================================

            const inventarios =
                [];


            for (
                const item
                of productosProcesados
            ) {

                const inventarioId =
                    `${tiendaId}_${item.productoId}`;


                const inventarioRef =
                    doc(
                        db,
                        "inventarios",
                        inventarioId
                    );


                const inventarioSnapshot =
                    await transaction.get(
                        inventarioRef
                    );


                if (
                    !inventarioSnapshot.exists()
                ) {

                    throw new Error(
                        `No se encontró el inventario de "${item.nombre}".`
                    );

                }


                inventarios.push({

                    ...item,

                    referencia:
                        inventarioRef,

                    snapshot:
                        inventarioSnapshot

                });

            }


            // =========================================
            // ACTUALIZAR INVENTARIO
            // =========================================

            inventarios.forEach(
                item => {

                    const datos =
                        item.snapshot.data();


                    const existencia =
                        Number(
                            datos.existencia || 0
                        );


                    const reservado =
                        Number(
                            datos.reservado || 0
                        );


                    // =================================
                    // SEGURIDAD DE RESERVA
                    // =================================

                    if (
                        reservado <
                        item.cantidadSolicitada
                    ) {

                        throw new Error(
                            `La reserva de "${item.nombre}" no coincide con la cantidad solicitada.`
                        );

                    }


                    // =================================
                    // PRODUCTO DISPONIBLE
                    // =================================

                    if (
                        item.estado === "disponible"
                    ) {

                        if (
                            existencia <
                            item.cantidadSolicitada
                        ) {

                            throw new Error(
                                `La existencia actual de "${item.nombre}" ya no es suficiente.`
                            );

                        }


                        const nuevaExistencia =
                            existencia -
                            item.cantidadSolicitada;


                        const nuevoReservado =
                            reservado -
                            item.cantidadSolicitada;


                        transaction.update(

                            item.referencia,

                            {

                                existencia:
                                    nuevaExistencia,

                                reservado:
                                    nuevoReservado,

                                disponible:
                                    nuevaExistencia > 0,

                                actualizadoEn:
                                    serverTimestamp()

                            }

                        );


                        console.log(
                            "📦 MOTI GO: preparando descuento de inventario:",
                            item.nombre,
                            {

                                existenciaAntes:
                                    existencia,

                                cantidadComprada:
                                    item.cantidadSolicitada,

                                existenciaNueva:
                                    nuevaExistencia,

                                reservadoAntes:
                                    reservado,

                                reservadoNuevo:
                                    nuevoReservado

                            }
                        );

                    }


                    // =================================
                    // PRODUCTO NO DISPONIBLE
                    // =================================

                    else {

                        const nuevoReservado =
                            reservado -
                            item.cantidadSolicitada;


                        transaction.update(

                            item.referencia,

                            {

                                reservado:
                                    Math.max(
                                        nuevoReservado,
                                        0
                                    ),

                                disponible:
                                    existencia > 0,

                                actualizadoEn:
                                    serverTimestamp()

                            }

                        );


                        console.log(
                            "❌ MOTI GO: producto no disponible:",
                            item.nombre,
                            {

                                existencia:
                                    existencia,

                                reservadoAntes:
                                    reservado,

                                reservadoNuevo:
                                    Math.max(
                                        nuevoReservado,
                                        0
                                    )

                            }
                        );

                    }

                }
            );


            // =================================================
            // MARCAR PRODUCTOS PROCESADOS
            // =================================================

            const productosActualizados =
                productosPedido.map(
                    producto => {

                        const productoTiendaId =
                            producto.tiendaId ||
                            producto.idTienda ||
                            producto.tienda_id;


                        if (
                            String(
                                productoTiendaId
                            ) !==
                            String(
                                tiendaId
                            )
                        ) {

                            return producto;

                        }


                        const procesado =
                            productosProcesados.find(
                                item =>

                                    String(
                                        item.productoId
                                    ) ===
                                    String(
                                        producto.productoId
                                    )
                            );


                        if (
                            !procesado
                        ) {

                            return producto;

                        }


                        if (
                            producto.inventarioProcesado === true
                        ) {

                            return producto;

                        }


                        const disponible =
                            procesado.estado ===
                            "disponible";


                        return {

                            ...producto,

                            estadoCompra:
                                procesado.estado,

                            inventarioProcesado:
                                true,

                            cantidadComprada:
                                disponible
                                    ? procesado.cantidadSolicitada
                                    : 0

                        };

                    }
                );


            // =================================================
            // VENTA REAL DE ESTA TIENDA
            // =================================================
            //
            // SOLAMENTE:
            //
            // disponible × cantidadComprada × precio
            //
            // Los productos no disponibles = $0.
            //
            // =================================================

            let subtotalVentaReal =
                0;


            productosActualizados.forEach(
                producto => {

                    const productoTiendaId =
                        producto.tiendaId ||
                        producto.idTienda ||
                        producto.tienda_id;


                    if (
                        String(
                            productoTiendaId
                        ) !==
                        String(
                            tiendaId
                        )
                    ) {

                        return;

                    }


                    if (
                        producto.estadoCompra !==
                        "disponible"
                    ) {

                        return;

                    }


                    const cantidadComprada =
                        Number(
                            producto.cantidadComprada
                        ) || 0;


                    const precio =
                        Number(
                            producto.precio ??
                            producto.precioUnitario ??
                            producto.precioVenta ??
                            0
                        ) || 0;


                    subtotalVentaReal +=
                        cantidadComprada *
                        precio;

                }
            );


            subtotalVentaReal =
                Number(
                    subtotalVentaReal.toFixed(2)
                );


            // =================================================
            // OBTENER COMISIÓN CONGELADA
            // =================================================

            const comisionesActuales =
                pedido.comisiones &&
                typeof pedido.comisiones === "object"

                    ? pedido.comisiones

                    : {};


            const comisionesTiendas =
                Array.isArray(
                    comisionesActuales.tiendas
                )
                    ? [
                        ...comisionesActuales.tiendas
                    ]
                    : [];


            const indiceComision =
                comisionesTiendas.findIndex(
                    comision =>
                        String(
                            comision.tiendaId
                        ) ===
                        String(
                            tiendaId
                        )
                );


            const comisionAnterior =
                indiceComision >= 0
                    ? comisionesTiendas[
                        indiceComision
                    ]
                    : null;


            const porcentaje =
                Number(
                    comisionAnterior?.porcentaje
                );


            if (
                !Number.isFinite(
                    porcentaje
                )
            ) {

                throw new Error(
                    `No se encontró el porcentaje de comisión congelado para "${tienda.nombre || "la tienda"}".`
                );

            }


            // =================================================
            // COMISIÓN REAL
            // =================================================

            const montoComision =
                Number(
                    (
                        subtotalVentaReal *
                        porcentaje /
                        100
                    ).toFixed(2)
                );

// =================================================
// PARTICIPACIÓN REAL DEL FUNDADOR
// =================================================
//
// La participación se calcula sobre la comisión
// REAL de la tienda, no sobre el subtotal original.
//
// Si el pedido pertenece a un fundador:
//
// comisión MOTI × porcentaje fundador
//
// Ejemplo:
// comisión MOTI = $20
// fundador = 100%
// participación = $20
//
// Si la tienda finalmente genera $15:
// participación = $15
// =================================================

const esFundadorPedido =
    pedido.esFundador === true;


const porcentajeFundador =
    Number(
        pedido
            .configuracionAplicada
            ?.comisionFundadorPorcentaje ??
        0
    );


const montoFundador =
    esFundadorPedido
        ? Number(
            (
                montoComision *
                porcentajeFundador /
                100
            ).toFixed(2)
        )
        : 0;

            
            // =================================================
            // ACTUALIZAR COMISIÓN DE LA TIENDA
            // =================================================

            const comisionActualizada = {

    ...(
        comisionAnterior ||
        {}
    ),

    tiendaId:
        tiendaId,

    tiendaNombre:
        tienda.nombre ||
        tienda.nombreTienda ||
        comisionAnterior?.tiendaNombre ||
        "Tienda",

    subtotal:
        subtotalVentaReal,

    porcentaje:
        porcentaje,

    monto:
        montoComision,

    // =============================================
    // PARTICIPACIÓN DEL FUNDADOR
    // =============================================

    fundador: {

        aplica:
            esFundadorPedido,

        fundadorId:
            esFundadorPedido
                ? pedido.fundadorId
                : null,

        fundadorNombre:
            esFundadorPedido
                ? pedido.fundadorNombre
                : null,

        porcentaje:
            esFundadorPedido
                ? porcentajeFundador
                : 0,

        monto:
            montoFundador,

        estado:
            esFundadorPedido
                ? "pendiente_cobro_tienda"
                : "no_aplica"

    },

    estado:
        "pendiente_cobro_tienda"

};


            if (
                indiceComision >= 0
            ) {

                comisionesTiendas[
                    indiceComision
                ] =
                    comisionActualizada;

            }
            else {

                comisionesTiendas.push(
                    comisionActualizada
                );

            }


            // =================================================
            // TOTAL DE COMISIONES DE TIENDAS
            // =================================================

            const totalComisionesTiendas =
                Number(
                    comisionesTiendas
                        .reduce(
                            (
                                total,
                                comision
                            ) => {

                                return (
                                    total +
                                    (
                                        Number(
                                            comision.monto
                                        ) || 0
                                    )
                                );

                            },
                            0
                        )
                        .toFixed(2)
                );

            // =================================================
// TOTAL DE PARTICIPACIÓN DEL FUNDADOR
// =================================================

const totalFundador =
    Number(
        comisionesTiendas
            .reduce(
                (
                    total,
                    comision
                ) => {

                    return (
                        total +
                        Number(
                            comision
                                .fundador
                                ?.monto ||
                            0
                        )
                    );

                },
                0
            )
            .toFixed(2)
    );


            // =================================================
            // SUBTOTAL REAL DEL PEDIDO
            // =================================================
            //
            // Muy importante:
            //
            // Las tiendas ya procesadas utilizan
            // cantidadComprada.
            //
            // Las tiendas todavía NO procesadas
            // conservan su cantidad original.
            //
            // Así no eliminamos accidentalmente
            // productos de otras tiendas.
            //
            // =================================================

            let subtotalPedidoReal =
                0;


            productosActualizados.forEach(
    producto => {

        const procesado =
            producto.inventarioProcesado === true;


        const estadoCompra =
            producto.estadoCompra ||
            producto.estado ||
            "";


        const noDisponible =
            estadoCompra ===
            "no_disponible";


        const cantidad =
            noDisponible

                ? 0

                : procesado

                    ? Number(
                        producto.cantidadComprada
                    ) || 0

                    : Number(
                        producto.cantidad ??
                        producto.qty ??
                        producto.cantidadSolicitada ??
                        1
                    ) || 0;


        const precio =
            Number(
                producto.precio ??
                producto.precioUnitario ??
                producto.precioVenta ??
                0
            ) || 0;


        subtotalPedidoReal +=
            cantidad *
            precio;

    }
);


            subtotalPedidoReal =
                Number(
                    subtotalPedidoReal.toFixed(2)
                );


            // =================================================
            // COSTO DE ENTREGA
            // =================================================
            //
            // 🚨 NO SE RECALCULA.
            //
            // El repartidor conserva la tarifa
            // que fue calculada al crear el pedido.
            //
            // =================================================

            const costoEntrega =
                Number(
                    pedido.costoEntrega ??
                    pedido.comisiones?.repartidor?.monto ??
                    0
                ) || 0;


            const nuevoTotal =
                Number(
                    (
                        subtotalPedidoReal +
                        costoEntrega
                    ).toFixed(2)
                );


            // =================================================
            // ACTUALIZAR PEDIDO
            // =================================================

            transaction.update(

                pedidoRef,

                {

                    productos:
                        productosActualizados,

                    subtotal:
                        subtotalPedidoReal,

                    costoEntrega:
                        costoEntrega,

                    total:
                        nuevoTotal,

                    comisiones: {

    ...comisionesActuales,

    tiendas:
        comisionesTiendas,

    totalTiendas:
        totalComisionesTiendas,

    fundador: {

        ...(comisionesActuales.fundador || {}),

        monto:
            totalFundador,

        porcentaje:
            pedido.esFundador === true
                ? Number(
                    pedido
                        .configuracionAplicada
                        ?.comisionFundadorPorcentaje ??
                    0
                )
                : 0,

        estado:
            pedido.esFundador === true
                ? "pendiente_cobro_tienda"
                : "no_aplica"

    }

},

                    actualizadoEn:
                        serverTimestamp()

                }

            );

        }

    );


    console.log(
        "✅ MOTI GO: compra finalizada correctamente."
    );

}


// =====================================================
// CAMBIAR ESTADO
// =====================================================

async function cambiarEstado(
    nuevoEstado
) {

    if (!viajeId) {
        return;
    }


    try {

        console.log(
            "🔄 MOTI GO: cambiando estado:",
            viajeActual.estado,
            "→",
            nuevoEstado
        );


        await updateDoc(

            doc(
                db,
                "pedidos",
                viajeId
            ),

            {

                estado:
                    nuevoEstado

            }

        );


        console.log(
            "✅ MOTI GO: estado actualizado:",
            nuevoEstado
        );

    }

    catch (error) {

        console.error(
            "❌ MOTI GO: error cambiando estado:",
            error
        );


        window.motiGoNotificar(
            "No se pudo actualizar el estado del pedido."
        );

    }

}


// =====================================================
// OBTENER UBICACIÓN DEL CLIENTE
// =====================================================

function obtenerUbicacionEntrega() {

    const ubicacion =
        viajeActual?.ubicacionEntrega ||
        viajeActual?.destino ||
        {};


    return {

        latitud:
            Number(
                ubicacion.latitud ??
                ubicacion.latitude ??
                viajeActual?.destinoLatitud ??
                viajeActual?.latitud
            ),

        longitud:
            Number(
                ubicacion.longitud ??
                ubicacion.longitude ??
                viajeActual?.destinoLongitud ??
                viajeActual?.longitud
            ),

        localidad:
            ubicacion.localidad ||
            ubicacion.nombre ||
            viajeActual?.localidad ||
            "",

        referencia:
            ubicacion.referencia ||
            viajeActual?.referencia ||
            ""

    };

}


// =====================================================
// TIENDA ACTUAL
// =====================================================

function obtenerTiendaActual() {

    if (
        tiendasPedido.length === 0
    ) {

        return null;

    }


    return (
        tiendasPedido[
            indiceTiendaActual
        ] ||
        tiendasPedido[0]
    );

}


// =====================================================
// NOMBRE TIENDA ACTUAL
// =====================================================

function obtenerNombreTiendaActual() {

    const tienda =
        obtenerTiendaActual();


    if (!tienda) {

        return "Primera tienda";

    }


    return (
        tienda.nombre ||
        tienda.nombreTienda ||
        tienda.tiendaNombre ||
        "Tienda"
    );

}


// =====================================================
// COORDENADAS DE TIENDA
// =====================================================

function obtenerCoordenadasTienda(
    tienda
) {

    if (!tienda) {

        return null;

    }


    const lat =
        Number(
            tienda.latitud ??
            tienda.latitude ??
            tienda.ubicacion?.latitud ??
            tienda.ubicacion?.latitude
        );


    const lng =
        Number(
            tienda.longitud ??
            tienda.longitude ??
            tienda.ubicacion?.longitud ??
            tienda.ubicacion?.longitude
        );


    if (
        !Number.isFinite(lat) ||
        !Number.isFinite(lng)
    ) {

        return null;

    }


    return [

        lat,
        lng

    ];

}


// =====================================================
// CARGAR MAPA
// =====================================================

async function cargarMapa() {

    if (!viajeActual) {
        return;
    }


    if (!auth.currentUser) {
        return;
    }


    const usuarioSnap =
        await getDoc(

            doc(
                db,
                "usuarios",
                auth.currentUser.uid
            )

        );


    if (!usuarioSnap.exists()) {
        return;
    }


    const conductor =
        usuarioSnap.data();


    const conductorLat =
        Number(
            conductor.latitud
        );


    const conductorLng =
        Number(
            conductor.longitud
        );


    if (
        !Number.isFinite(conductorLat) ||
        !Number.isFinite(conductorLng)
    ) {

        console.warn(
            "⚠️ MOTI GO: ubicación del repartidor no disponible."
        );

        return;

    }


    const conductorPos = [

        conductorLat,
        conductorLng

    ];


    // =====================================
    // INICIALIZAR MAPA
    // =====================================

    if (!map) {

        map =
            L.map(
                "map"
            );


        L.tileLayer(

            "https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png",

            {

                maxZoom: 19,

                attribution:
                    "© OpenStreetMap"

            }

        ).addTo(map);

    }


    // =====================================
    // MARCADOR REPARTIDOR
    // =====================================

    if (conductorMarker) {

        conductorMarker.setLatLng(
            conductorPos
        );

    }

    else {

        conductorMarker =
            L.marker(

                conductorPos,

                {

                    icon:
                        motoIcon

                }

            )
            .addTo(map)
            .bindPopup(
                "Tu ubicación"
            );

    }


    // =====================================
    // DESTINO
    // =====================================

    let destinoPos =
        null;


    let destinoIconActual =
        tiendaIcon;


    let destinoTexto =
        "Tienda";


    let tituloNavegacion =
        "Tienda";


    /*
     * Estos estados significan que
     * el destino actual es una tienda.
     */

    const estadosTienda = [

        "asignado",

        "en_camino_tienda",

        "en_compra"

    ];


    if (
        estadosTienda.includes(
            viajeActual.estado
        )
    ) {

        const tienda =
            obtenerTiendaActual();


        destinoPos =
            obtenerCoordenadasTienda(
                tienda
            );


        destinoTexto =
            obtenerNombreTiendaActual();


        tituloNavegacion =
            obtenerNombreTiendaActual();

    }


    /*
     * Desde que terminamos las tiendas,
     * el destino pasa a ser el cliente.
     */

    const estadosCliente = [

        "listo_entrega",

        "en_camino_cliente",

        "entregando"

    ];


    if (
        estadosCliente.includes(
            viajeActual.estado
        )
    ) {

        const ubicacion =
            obtenerUbicacionEntrega();


        if (
            Number.isFinite(
                ubicacion.latitud
            ) &&
            Number.isFinite(
                ubicacion.longitud
            )
        ) {

            destinoPos = [

                ubicacion.latitud,

                ubicacion.longitud

            ];


            destinoIconActual =
                clienteIcon;


            destinoTexto =
                viajeActual.clienteNombre ||
                "Cliente";


            tituloNavegacion =
                "Entrega al cliente";

        }

    }


    console.log(
        "🗺️ MOTI GO: destino actual:",
        destinoPos
    );


    // =====================================
    // SIN COORDENADAS
    // =====================================

    if (!destinoPos) {

        console.warn(
            "⚠️ MOTI GO: no se encontraron coordenadas para el destino actual."
        );


        actualizarNavegacion(

            tituloNavegacion,

            "navigation",

            "—",

            "—"

        );


        map.setView(
            conductorPos,
            15
        );


        return;

    }


    // =====================================
    // MARCADOR DESTINO
    // =====================================

    if (destinoMarker) {

        destinoMarker.setLatLng(
            destinoPos
        );

        destinoMarker.setIcon(
            destinoIconActual
        );

    }

    else {

        destinoMarker =
            L.marker(

                destinoPos,

                {

                    icon:
                        destinoIconActual

                }

            )
            .addTo(map)
            .bindPopup(
                destinoTexto
            );

    }


    // =====================================
    // NAVEGACIÓN
    // =====================================

    actualizarNavegacion(

        tituloNavegacion,

        estadosCliente.includes(
            viajeActual.estado
        )
            ? "home"
            : "store",

        "Calculando...",

        "Calculando..."

    );


    // =====================================
    // RUTA
    // =====================================

    dibujarRuta(

        conductorPos,

        destinoPos

    );


    // =====================================
    // AJUSTAR MAPA
    // =====================================

    const grupo =
        L.featureGroup([

            conductorMarker,

            destinoMarker

        ]);


    map.fitBounds(

        grupo.getBounds(),

        {

            padding:
                [70, 70]

        }

    );

}


// =====================================================
// NAVEGACIÓN
// =====================================================

function actualizarNavegacion(
    titulo,
    icono,
    distancia,
    tiempo
) {

    const title =
        document.getElementById(
            "navigationTitle"
        );


    const icon =
        document.getElementById(
            "navigationIcon"
        );


    const distance =
        document.getElementById(
            "distanceText"
        );


    const time =
        document.getElementById(
            "timeText"
        );


    if (title) {

        title.textContent =
            titulo;

    }


    if (icon) {

        icon.textContent =
            icono;

    }


    if (distance) {

        distance.textContent =
            distancia;

    }


    if (time) {

        time.textContent =
            tiempo;

    }

}


// =====================================================
// ESCUCHAR UBICACIÓN DEL REPARTIDOR
// =====================================================

function escucharMovimientoConductor() {

    if (
        listenerMovimiento
    ) {

        return;

    }


    listenerMovimiento =
        true;


    onSnapshot(

        doc(
            db,
            "usuarios",
            auth.currentUser.uid
        ),

        (snapshot) => {

            const datos =
                snapshot.data();


            if (!datos) {
                return;
            }


            const lat =
                Number(
                    datos.latitud
                );


            const lng =
                Number(
                    datos.longitud
                );


            if (
                !Number.isFinite(lat) ||
                !Number.isFinite(lng)
            ) {

                return;

            }


            const nuevaPos = [

                lat,
                lng

            ];


            if (conductorMarker) {

                conductorMarker.setLatLng(
                    nuevaPos
                );

            }


            if (
                map &&
                viajeActual
            ) {

                let destino =
                    null;


                const estadosCliente = [

                    "listo_entrega",

                    "en_camino_cliente",

                    "entregando"

                ];


                if (
                    estadosCliente.includes(
                        viajeActual.estado
                    )
                ) {

                    const ubicacion =
                        obtenerUbicacionEntrega();


                    if (
                        Number.isFinite(
                            ubicacion.latitud
                        ) &&
                        Number.isFinite(
                            ubicacion.longitud
                        )
                    ) {

                        destino = [

                            ubicacion.latitud,

                            ubicacion.longitud

                        ];

                    }

                }

                else {

                    destino =
                        obtenerCoordenadasTienda(
                            obtenerTiendaActual()
                        );

                }


                if (destino) {

                    dibujarRuta(

                        nuevaPos,

                        destino

                    );

                }

            }

        },

        (error) => {

            console.error(
                "❌ MOTI GO: error escuchando GPS:",
                error
            );

        }

    );

}


// =====================================================
// DIBUJAR RUTA
// =====================================================

function dibujarRuta(
    origen,
    destino
) {

    if (
        !map ||
        !origen ||
        !destino
    ) {

        return;

    }


    if (!rutaControl) {

        rutaControl =
            L.Routing.control({

                waypoints: [

                    L.latLng(
                        origen[0],
                        origen[1]
                    ),

                    L.latLng(
                        destino[0],
                        destino[1]
                    )

                ],

                showAlternatives:
                    false,

                collapsible:
                    false,

                routeWhileDragging:
                    false,

                addWaypoints:
                    false,

                draggableWaypoints:
                    false,

                fitSelectedRoutes:
                    false,

                show:
                    false,

                createMarker:
                    () => null,

                lineOptions: {

                    styles: [{

                        color:
                            "#16a34a",

                        weight:
                            6,

                        opacity:
                            0.9

                    }]

                }

            })
            .addTo(map);


        rutaControl.on(

            "routesfound",

            (e) => {

                const ruta =
                    e.routes?.[0];


                if (!ruta) {
                    return;
                }


                const distanciaKm =
                    ruta.summary.totalDistance /
                    1000;


                const tiempoMin =
                    Math.ceil(
                        ruta.summary.totalTime /
                        60
                    );


    const distanciaTexto =
    distanciaKm < 1
        ? Math.round(ruta.summary.totalDistance) + " m"
        : distanciaKm.toFixed(1) + " km";

const tiempoTexto =
    tiempoMin + " min";

actualizarNavegacion(

    document
        .getElementById("navigationTitle")
        ?.textContent ||
        "Destino",

    document
        .getElementById("navigationIcon")
        ?.textContent ||
        "navigation",

    distanciaTexto,

    tiempoTexto

);
            }

        );

    }

    else {

        rutaControl.setWaypoints([

            L.latLng(
                origen[0],
                origen[1]
            ),

            L.latLng(
                destino[0],
                destino[1]
            )

        ]);

    }

}


// =====================================================
// CONFIRMACIÓN DE ENTREGA
// =====================================================

function mostrarConfirmacionEntrega() {

    const panel =
        document.getElementById(
            "confirmacionEntrega"
        );


    if (!panel) {

        console.warn(
            "⚠️ MOTI GO: panel de código no encontrado."
        );

        return;

    }


    panel.classList.remove(
        "oculto"
    );


    const boton =
        document.getElementById(
            "btnAccion"
        );


    const botonTexto =
        document.getElementById(
            "btnAccionTexto"
        );


    const botonIcono =
        document.getElementById(
            "btnAccionIcono"
        );


    if (boton) {

        boton.classList.remove(

            "estado-compra",

            "estado-entrega"

        );

        boton.classList.add(
            "estado-confirmacion"
        );

    }


    if (botonTexto) {

        botonTexto.textContent =
            "Confirmar entrega";

    }


    if (botonIcono) {

        botonIcono.textContent =
            "verified";

    }


    prepararInputsCodigo();


    const primerInput =
        panel.querySelector(
            "input"
        );


    if (primerInput) {

        setTimeout(
            () => {

                primerInput.focus();

            },
            100
        );

    }

}


// =====================================================
// INPUTS CÓDIGO
// =====================================================

function prepararInputsCodigo() {

    const contenedor =
        document.getElementById(
            "codigoEntregaInputs"
        );


    if (!contenedor) {
        return;
    }


    const inputs =
        contenedor.querySelectorAll(
            "input"
        );


    inputs.forEach(

        (input, indice) => {

            input.value = "";


            input.oninput =
                () => {

                    input.value =
                        input.value
                            .replace(
                                /\D/g,
                                ""
                            )
                            .slice(
                                0,
                                1
                            );


                    if (
                        input.value &&
                        indice <
                        inputs.length - 1
                    ) {

                        inputs[
                            indice + 1
                        ].focus();

                    }

                };


            input.onkeydown =
                (event) => {

                    if (
                        event.key ===
                        "Backspace" &&
                        !input.value &&
                        indice > 0
                    ) {

                        inputs[
                            indice - 1
                        ].focus();

                    }

                };

        }

    );

}


// =====================================================
// OBTENER CÓDIGO
// =====================================================

function obtenerCodigoIngresado() {

    const contenedor =
        document.getElementById(
            "codigoEntregaInputs"
        );


    if (!contenedor) {

        return "";

    }


    const inputs =
        contenedor.querySelectorAll(
            "input"
        );


    return Array.from(
        inputs
    )
    .map(
        input =>
            input.value
    )
    .join("");

}


// =====================================================
// VALIDAR CÓDIGO
// =====================================================

async function validarCodigoEntrega() {

    const codigo =
        obtenerCodigoIngresado();


    if (
        codigo.length !== 6
    ) {

        window.motiGoNotificar(
            "Ingresa el código completo de 6 dígitos."
        );

        return;

    }


    const codigoCorrecto =
        String(
            viajeActual.codigoEntrega ??
            ""
        );


    if (
        codigo !==
        codigoCorrecto
    ) {

        window.motiGoNotificar(
            "El código de entrega no es correcto."
        );

        limpiarCodigo();

        return;

    }


    console.log(
        "🔐 MOTI GO: código de entrega correcto."
    );


    await finalizarViaje();

}


// =====================================================
// LIMPIAR CÓDIGO
// =====================================================

function limpiarCodigo() {

    const inputs =
        document.querySelectorAll(
            "#codigoEntregaInputs input"
        );


    inputs.forEach(
        input => {

            input.value = "";

        }
    );


    if (inputs[0]) {

        inputs[0].focus();

    }

}


// =====================================================
// FINALIZAR ENTREGA
// =====================================================

async function finalizarViaje() {

    if (!viajeId) {
        return;
    }


    try {

        const ahora =
            new Date();


        // =================================================
        // FINALIZAR PEDIDO + GENERAR DEUDAS DE TIENDAS
        // =================================================
        //
        // IMPORTANTE:
        //
        // Las comisiones de las tiendas NO se crean
        // cuando se compra en la tienda.
        //
        // Se crean aquí, únicamente cuando:
        //
        // 1. Todas las compras terminaron.
        // 2. El cliente proporcionó el código correcto.
        // 3. El pedido va a quedar como ENTREGADO.
        //
        // Esto convierte la comisión en una cuenta por cobrar.
        //
        // =================================================

        await runTransaction(

            db,

            async transaction => {

                const pedidoRef =
                    doc(
                        db,
                        "pedidos",
                        viajeId
                    );


                // =============================================
                // LEER PEDIDO
                // =============================================

                const pedidoSnapshot =
                    await transaction.get(
                        pedidoRef
                    );


                if (
                    !pedidoSnapshot.exists()
                ) {

                    throw new Error(
                        "El pedido ya no existe."
                    );

                }


                const pedido =
                    pedidoSnapshot.data();


                // =============================================
                // SEGURIDAD
                // =============================================

                if (
                    pedido.estado ===
                    "entregado"
                ) {

                    console.log(
                        "🔐 MOTI GO: el pedido ya estaba entregado."
                    );

                    return;

                }


                // =============================================
                // COMISIONES DE TIENDAS
                // =============================================

                const comisiones =
                    pedido.comisiones &&
                    typeof pedido.comisiones === "object"

                        ? pedido.comisiones

                        : {};


                const comisionesTiendas =
                    Array.isArray(
                        comisiones.tiendas
                    )
                        ? comisiones.tiendas
                        : [];


                // =============================================
                // PREPARAR REFERENCIAS DE MOVIMIENTOS
                // =============================================
                //
                // Primero hacemos todas las lecturas.
                // Después hacemos las escrituras.
                //
                // Así respetamos las reglas de Firestore
                // para transacciones.
                //
                // =============================================

                const movimientos =
                    [];


                for (
                    const comision
                    of comisionesTiendas
                ) {

                    const tiendaId =
                        comision.tiendaId;


                    if (!tiendaId) {

                        console.warn(
                            "⚠️ MOTI GO: comisión sin tiendaId:",
                            comision
                        );

                        continue;

                    }


                    const movimientoId =
                        `${viajeId}_${tiendaId}`;


                    const movimientoRef =
                        doc(
                            db,
                            "movimientosTiendas",
                            movimientoId
                        );


                    const movimientoSnapshot =
                        await transaction.get(
                            movimientoRef
                        );


                    movimientos.push({

                        comision,

                        movimientoId,

                        movimientoRef,

                        movimientoSnapshot

                    });

                }


                // =============================================
                // CREAR MOVIMIENTOS
                // =============================================

                movimientos.forEach(

                    movimiento => {

                        const {
                            comision,
                            movimientoId,
                            movimientoRef,
                            movimientoSnapshot
                        } = movimiento;


                        // =====================================
                        // IDEMPOTENCIA
                        // =====================================
                        //
                        // Si ya existe, NO volvemos a cobrar.
                        //
                        // Esto protege contra:
                        //
                        // doble clic
                        // reconexión
                        // reintento
                        // actualización repetida
                        //
                        // =====================================

                        if (
                            movimientoSnapshot.exists()
                        ) {

                            console.log(
                                "🔐 MOTI GO: movimiento ya existente:",
                                movimientoId
                            );

                            return;

                        }


                        const subtotalVenta =
                            Number(
                                comision.subtotal
                            ) || 0;


                        const porcentaje =
                            Number(
                                comision.porcentaje
                            ) || 0;


                        const monto =
                            Number(
                                comision.monto
                            ) || 0;


                        transaction.set(

                            movimientoRef,

                            {

                                tipo:
                                    "comision",

                                estado:
                                    "pendiente",

                                pedidoId:
                                    viajeId,

                                tiendaId:
                                    comision.tiendaId,

                                tiendaNombre:
                                    comision.tiendaNombre ||
                                    "Tienda",

                                subtotalVenta:
                                    subtotalVenta,

                                porcentaje:
                                    porcentaje,

                                monto:
                                    monto,

                                // =============================================
// PARTICIPACIÓN DEL FUNDADOR
// =============================================

fundadorId:
    pedido.esFundador === true
        ? pedido.fundadorId
        : null,

fundadorNombre:
    pedido.esFundador === true
        ? pedido.fundadorNombre
        : null,

fundadorEsRepartidor:
    pedido.esFundador === true,

participacionFundador:
    pedido.esFundador === true
        ? Number(
            comision
                .fundador
                ?.monto ||
            0
        )
        : 0,

porcentajeFundador:
    pedido.esFundador === true
        ? Number(
            comision
                .fundador
                ?.porcentaje ||
            0
        )
        : 0,

                                creadoEn:
                                    serverTimestamp(),

                                actualizadoEn:
                                    serverTimestamp()

                            }

                        );


                        console.log(
                            "💰 MOTI GO: comisión convertida en cuenta por cobrar:",
                            {

                                movimientoId,

                                tiendaId:
                                    comision.tiendaId,

                                subtotalVenta,

                                porcentaje,

                                monto

                            }
                        );

                    }

                );


                // =============================================
                // MARCAR PEDIDO COMO ENTREGADO
                // =============================================

                transaction.update(

                    pedidoRef,

                    {

                        estado:
                            "entregado",

                        fechaFinalizacion:
                            ahora,

                        entregaConfirmada:
                            true,

                        codigoValidado:
                            true,

                        actualizadoEn:
                            serverTimestamp()

                    }

                );

            }

        );


        console.log(
            "✅ MOTI GO: pedido entregado y comisiones de tiendas registradas."
        );


        // =================================================
        // LIBERAR REPARTIDOR
        // =================================================

        await updateDoc(

            doc(
                db,
                "usuarios",
                auth.currentUser.uid
            ),

            {

                estadoServicio:
                    "disponible",

                viajeActivo:
                    null,

                viajesHoy:
                    increment(1),

                viajesTotales:
                    increment(1)

            }

        );


        console.log(
            "✅ MOTI GO: repartidor liberado."
        );


        mostrarEntregaFinalizada();


        setTimeout(

            () => {

                window.location.replace(
                    "dashboard-repartidor.html"
                );

            },

            1200

        );

    }

    catch (error) {

        console.error(
            "❌ MOTI GO: error finalizando entrega:",
            error
        );


        window.motiGoNotificar(
            error.message ||
            "No se pudo finalizar la entrega."
        );

    }

}


// =====================================================
// ENTREGA FINALIZADA
// =====================================================

function mostrarEntregaFinalizada() {

    const panel =
        document.getElementById(
            "confirmacionEntrega"
        );


    if (panel) {

        panel.classList.add(
            "oculto"
        );

    }


    setEstadoVisual(

        "Entrega confirmada",

        "El pedido fue entregado correctamente.",

        "check_circle",

        "estado-finalizado"

    );


    setBoton(

        "Entrega completada",

        "check_circle",

        ""

    );


    const boton =
        document.getElementById(
            "btnAccion"
        );


    if (boton) {

        boton.disabled =
            true;

    }


    actualizarProgreso(
        100
    );

}


// =====================================================
// PEDIDO CANCELADO
// =====================================================

async function manejarCancelacion() {

    console.warn(
        "🚨 MOTI GO: el pedido fue cancelado."
    );


    window.motiGoNotificar(
        "El cliente canceló este pedido."
    );


    try {

        await updateDoc(

            doc(
                db,
                "usuarios",
                auth.currentUser.uid
            ),

            {

                estadoServicio:
                    "disponible",

                viajeActivo:
                    null

            }

        );

    }

    catch (error) {

        console.error(
            "❌ MOTI GO: error liberando repartidor:",
            error
        );

    }


    volverAlDashboard();

}


// =====================================================
// VOLVER
// =====================================================

const btnVolver =
    document.getElementById(
        "btnVolver"
    );


if (btnVolver) {

    btnVolver.addEventListener(

        "click",

        async () => {

            const confirmar =
                await window.motiGoConfirm(
                    "¿Quieres salir del pedido? El viaje seguirá activo.",
                    { titulo: "Salir del pedido" }
                );


            if (confirmar) {

                window.location.replace(
                    "dashboard-repartidor.html"
                );

            }

        }

    );

}


// =====================================================
// ESCAPAR HTML
// =====================================================

function escaparHTML(
    valor
) {

    return String(
        valor ?? ""
    )
    .replace(
        /&/g,
        "&amp;"
    )
    .replace(
        /</g,
        "&lt;"
    )
    .replace(
        />/g,
        "&gt;"
    )
    .replace(
        /"/g,
        "&quot;"
    )
    .replace(
        /'/g,
        "&#039;"
    );

}


// =====================================================
// VOLVER AL DASHBOARD
// =====================================================

function volverAlDashboard() {

    if (listenerPedido) {

        listenerPedido();

        listenerPedido =
            null;

    }


    window.location.replace(
        "dashboard-repartidor.html"
    );

}
