import {
    auth,
    db,
    rtdb
} from "./firebase-config.js";

import {
    collection,
    addDoc,
    serverTimestamp,
    getDocs,
    doc,
    query,
    where,
    runTransaction,
    getDoc,
    setDoc,
    onSnapshot
} from "https://www.gstatic.com/firebasejs/12.0.0/firebase-firestore.js";

import { ref as rtdbRef, get as rtdbGet }
from "https://www.gstatic.com/firebasejs/12.0.0/firebase-database.js";

let listenerListaEsperaCliente = null;

// =====================================================
// MOTOR DE ASIGNACIÓN MOTI GO
// =====================================================

import {
    ejecutarMotor
}
from "./motor/motor-asignacion.js";

import {
    iniciarDispatcher
}
from "./dispatcher/dispatcher.js";

import {
    calcularComisionesPedido
}
from "./motigo-comisiones.js";

// =====================================================
// MOTI GO
// GESTIÓN DE PEDIDOS DEL CLIENTE
// =====================================================
//
// Este archivo es exclusivo de MOTI GO.
//
// RESPONSABILIDADES ACTUALES:
//
// 1. Leer el carrito local.
// 2. Abrir el panel de revisión.
// 3. Reconstruir los productos del carrito.
// 4. Agrupar productos por tienda.
// 5. Calcular subtotal.
// 6. Mostrar costo de entrega.
// 7. Mostrar total.
// 8. Preparar el punto de entrada para:
//
//       validar inventario
//       reservar inventario
//       crear pedido
//       generar folio
//       generar código
//       asignar repartidor
//
// IMPORTANTE:
//
// En esta primera versión NO:
//
// - modifica inventarios;
// - crea pedidos en Firebase;
// - asigna repartidores;
// - genera códigos;
// - descuenta existencias.
//
// Primero validamos visualmente el pedido.
// =====================================================


// =====================================================
// ESTADO
// =====================================================

let pedidoCarrito =
    {};

let pedidoProductos =
    [];

let pedidoTiendas =
    [];

let pedidoCliente =
    null;

// Resultado exacto mostrado en la revisión. Se reutiliza al confirmar
// únicamente si destino, productos, tiendas y distancia siguen iguales.
let tarifaRevisionMotiGoSnapshot = null;

function crearFirmaCalculoTarifaMotiGo({
    distanciaKm,
    destino,
    productos,
    tiendas
}) {
    return JSON.stringify({
        distanciaKm: Number(Number(distanciaKm).toFixed(4)),
        destino: {
            latitud: Number(destino?.latitud),
            longitud: Number(destino?.longitud),
            direccionId: destino?.direccionId || null
        },
        productos: (productos || []).map(item => ({
            productoId: item.productoId,
            tiendaId: item.tiendaId,
            cantidad: Number(item.cantidad),
            precio: Number(item.precio)
        })).sort((a, b) =>
            String(a.productoId).localeCompare(String(b.productoId))
        ),
        tiendas: (tiendas || []).map(item => ({
            id: item.id || item.tiendaId,
            subtotal: Number(item.subtotal),
            comisionTiendaPorcentaje:
                Number(item.comisionTiendaPorcentaje ?? 0)
        })).sort((a, b) =>
            String(a.id).localeCompare(String(b.id))
        )
    });
}

// =====================================================
// PROTECCIÓN CONTRA PEDIDOS DUPLICADOS
// =====================================================
// Cada apertura de "Revisar pedido" recibe un identificador
// de intento. Todos los clics/reintentos de esa misma revisión
// usan el mismo documento de Firestore.
// =====================================================

let pedidoConfirmacionEnCurso =
    false;

let pedidoIdempotenciaActual =
    null;


function generarIdempotenciaPedido() {

    if (
        globalThis.crypto &&
        typeof globalThis.crypto.randomUUID ===
        "function"
    ) {

        return globalThis.crypto.randomUUID();

    }


    return (
        Date.now().toString(36) +
        "_" +
        Math.random().toString(36).slice(2, 12)
    );

}


function obtenerIdPedidoIdempotente(uid) {

    if (!pedidoIdempotenciaActual) {

        pedidoIdempotenciaActual =
            generarIdempotenciaPedido();

    }


    return (
        "motigo_" +
        String(uid || "usuario") +
        "_" +
        pedidoIdempotenciaActual
    );

}


  function inicializarMotiGoPedido() {

    console.log(
        "🛍️ MOTI GO PEDIDOS INICIADO"
    );

}


// =====================================================
// CARGAR CARRITO
// =====================================================

function cargarCarritoPedido() {

    try {

        const guardado =
            localStorage.getItem(
                "motiCarrito"
            );


        if (
            !guardado
        ) {

            pedidoCarrito =
                {};

            return;

        }


        const datos =
            JSON.parse(
                guardado
            );


        if (
            !datos ||
            typeof datos !==
            "object"
        ) {

            pedidoCarrito =
                {};

            return;

        }


        pedidoCarrito =
            datos;

    }
    catch (
        error
    ) {

        console.error(
            "❌ MOTI GO: error leyendo carrito:",
            error
        );


        pedidoCarrito =
            {};

    }

}


// =====================================================
// OBTENER PRODUCTOS DEL CARRITO
// =====================================================
//
// El carrito actual utiliza dos formatos:
//
// 1. Producto de la tienda actual:
//
//    {
//        productoId: cantidad
//    }
//
// 2. Producto de otra tienda:
//
//    {
//        productoId_tiendaId: {
//            productoId,
//            tiendaId,
//            cantidad,
//            precio,
//            nombre,
//            existencia
//        }
//    }
//
// No modificamos ninguno de los dos formatos.
// Aquí solamente los convertimos a una estructura
// uniforme para trabajar con el pedido.
// =====================================================

function obtenerProductosDelCarrito(
    carritoActual,
    productosDisponibles,
    tiendasDisponiblesActuales
) {

    const productosPedido =
        [];


    Object.values(
        carritoActual || {}
    ).forEach(
        item => {

            if (
                !item ||
                !item.productoId ||
                !item.tiendaId
            ) {

                return;

            }


            const cantidad =
                Number(
                    item.cantidad ||
                    0
                );


            if (
                cantidad <=
                0
            ) {

                return;

            }


            // =================================================
            // BUSCAR PRODUCTO MAESTRO
            // =================================================

            const producto =
                productosDisponibles.find(
                    productoItem =>
                        productoItem.id ===
                        item.productoId
                );


            // =================================================
            // NOMBRE
            // =================================================

            const nombre =
                producto?.nombre ||
                item.nombre ||
                "Producto";


            // =================================================
            // PRECIO
            // =================================================

            const precio =
                Number(
                    item.precio ??
                    producto?.precio ??
                    0
                );


            // =================================================
            // TIENDA
            // =================================================

            const tienda =
                tiendasDisponiblesActuales.find(
                    tiendaItem =>
                        tiendaItem.id ===
                        item.tiendaId
                );


            const tiendaNombre =
                tienda?.nombre ||
                "Tienda";


            // =================================================
            // AGREGAR PRODUCTO
            // =================================================

            productosPedido.push({

                productoId:
                    item.productoId,

                tiendaId:
                    item.tiendaId,

                tiendaNombre:
                    tiendaNombre,

                cantidad:
                    cantidad,

                precio:
                    precio,

                nombre:
                    nombre,

                existencia:
                    item.existencia !==
                    undefined
                        ? Number(
                            item.existencia
                        )
                        : null

            });

        }
    );


    return productosPedido;

}


// =====================================================
// AGRUPAR POR TIENDA
// =====================================================

function agruparProductosPorTienda(
    productosPedido
) {

    const grupos =
        {};


    productosPedido.forEach(
        producto => {

            const tiendaId =
                producto.tiendaId;


            if (
                !grupos[
                    tiendaId
                ]
            ) {

                grupos[
                    tiendaId
                ] = {

                    tiendaId:
                        tiendaId,

                    nombre:
                        producto.tiendaNombre ||
                        "Tienda",

                    productos:
                        []

                };

            }


            grupos[
                tiendaId
            ].productos.push(
                producto
            );

        }
    );


    return Object.values(
        grupos
    );

}


// =====================================================
// CALCULAR SUBTOTAL
// =====================================================

function calcularSubtotalPedido(
    productosPedido
) {

    return productosPedido.reduce(
        (
            total,
            producto
        ) => {

            return (
                total +
                (
                    Number(
                        producto.precio
                    ) *
                    Number(
                        producto.cantidad
                    )
                )
            );

        },
        0
    );

}


// =====================================================
// COSTO DE ENTREGA
// =====================================================
//
// POR AHORA utilizamos el valor que actualmente maneja
// MOTI GO para el servicio.
//
// Más adelante NO quedará fijo aquí.
//
// Será calculado por el sistema de asignación según:
//
// - distancia;
// - cantidad de tiendas;
// - zona;
// - tipo de servicio;
// - configuración de MOTI GO.
//
// =====================================================

// =====================================================
// CALCULAR DISTANCIA DE LA RUTA PARA LA REVISIÓN
// =====================================================

function calcularDistanciaEntrePuntosPreviewMotiGo(
    lat1,
    lon1,
    lat2,
    lon2
) {

    const radioTierraKm =
        6371;

    const dLat =
        (
            lat2 -
            lat1
        ) *
        Math.PI /
        180;

    const dLon =
        (
            lon2 -
            lon1
        ) *
        Math.PI /
        180;

    const lat1Rad =
        lat1 *
        Math.PI /
        180;

    const lat2Rad =
        lat2 *
        Math.PI /
        180;

    const a =
        Math.sin(
            dLat / 2
        ) *
        Math.sin(
            dLat / 2
        )
        +
        Math.cos(
            lat1Rad
        ) *
        Math.cos(
            lat2Rad
        ) *
        Math.sin(
            dLon / 2
        ) *
        Math.sin(
            dLon / 2
        );

    const c =
        2 *
        Math.atan2(
            Math.sqrt(a),
            Math.sqrt(
                1 - a
            )
        );

    return (
        radioTierraKm *
        c
    );

}


// =====================================================
// CALCULAR TARIFA PARA LA REVISIÓN DEL PEDIDO
// =====================================================

async function calcularTarifaPreviewMotiGo(
    productosPedido
) {

    const destino =
        obtenerDestinoClienteMotiGo();


    if (
        !destino
    ) {

        console.warn(
            "⚠️ MOTI GO: no se pudo calcular la tarifa previa porque falta la ubicación del cliente."
        );

        return 0;

    }


    const grupos =
        agruparProductosPorTienda(
            productosPedido
        );


    const puntosRuta =
        [

            {

                latitud:
                    Number(
                        destino.latitud
                    ),

                longitud:
                    Number(
                        destino.longitud
                    )

            }

        ];


    // =================================================
    // AGREGAR TIENDAS
    // =================================================

    grupos.forEach(
        grupo => {

            const tienda =
                pedidoTiendas.find(
                    item =>
                        item.id ===
                        grupo.tiendaId
                );


            const latitud =
                Number(
                    tienda?.latitud
                );


            const longitud =
                Number(
                    tienda?.longitud
                );


            if (
                Number.isFinite(
                    latitud
                ) &&
                Number.isFinite(
                    longitud
                )
            ) {

                puntosRuta.push({

                    latitud:
                        latitud,

                    longitud:
                        longitud

                });

            }

        }
    );


    // =================================================
    // REGRESAR AL CLIENTE
    // =================================================

    puntosRuta.push({

        latitud:
            Number(
                destino.latitud
            ),

        longitud:
            Number(
                destino.longitud
            )

    });


    // =================================================
    // CALCULAR DISTANCIA TOTAL
    // =================================================

    let distanciaKm =
        0;


    for (
        let i = 0;
        i < puntosRuta.length - 1;
        i++
    ) {

        distanciaKm +=
            calcularDistanciaEntrePuntosPreviewMotiGo(

                puntosRuta[i].latitud,

                puntosRuta[i].longitud,

                puntosRuta[i + 1].latitud,

                puntosRuta[i + 1].longitud

            );

    }


    // =================================================
    // PREPARAR TIENDAS PARA EL MOTOR
    // =================================================

    const tiendasParaComisiones =
        grupos.map(
            grupo => {

                const subtotalTienda =
                    grupo.productos.reduce(
                        (
                            total,
                            producto
                        ) => {

                            return (
                                total +
                                (
                                    Number(
                                        producto.precio
                                    ) *
                                    Number(
                                        producto.cantidad
                                    )
                                )
                            );

                        },
                        0
                    );


                const tiendaOriginal =
                    pedidoTiendas.find(
                        item =>
                            item.id ===
                            grupo.tiendaId
                    );


                return {

                    id:
                        grupo.tiendaId,

                    nombre:
                        grupo.nombre,

                    subtotal:
                        subtotalTienda,

                    comisionTiendaPorcentaje:
                        tiendaOriginal
                            ?.comisionTiendaPorcentaje

                };

            }
        );


    // =================================================
    // EJECUTAR MOTOR
    // =================================================

    const resultado =
        await calcularComisionesPedido({

            distanciaKm:
                distanciaKm,

            tiendas:
                tiendasParaComisiones,

            esFundador:
                false

        });


    const firmaCalculo = crearFirmaCalculoTarifaMotiGo({
        distanciaKm,
        destino,
        productos: productosPedido,
        tiendas: tiendasParaComisiones
    });

    tarifaRevisionMotiGoSnapshot = {
        firma: firmaCalculo,
        resultado
    };

    console.log(
        "🧮 MOTI GO - TARIFA PREVIA PARA REVISIÓN:",
        {
            distanciaKm,
            numeroTiendas: grupos.length,
            tarifa: resultado?.tarifaEntrega?.monto
        }
    );

    return Number(resultado?.tarifaEntrega?.monto) || 0;

}
window.calcularTarifaPreviewMotiGo =
    calcularTarifaPreviewMotiGo;

// =====================================================
// FORMATEAR PRECIO
// =====================================================

function formatearPrecioPedido(
    precio
) {

    return new Intl.NumberFormat(
        "es-MX",
        {
            style:
                "currency",

            currency:
                "MXN",

            minimumFractionDigits:
                2
        }
    ).format(
        Number(
            precio
        ) ||
        0
    );

}


// =====================================================
// ESCAPAR HTML
// =====================================================

function escaparHTMLPedido(
    texto
) {

    return String(
        texto ??
        ""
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
// CREAR PANEL
// =====================================================

function crearPanelRevisionPedido() {

    let panel =
        document.getElementById(
            "motiGoPedidoPanel"
        );


    if (
        panel
    ) {

        return panel;

    }


    panel =
        document.createElement(
            "div"
        );


    panel.id =
        "motiGoPedidoPanel";


    panel.innerHTML = `

        <div
            class="moti-go-pedido-overlay"
            id="motiGoPedidoOverlay"
        >

            <div
                class="moti-go-pedido-panel"
                role="dialog"
                aria-modal="true"
                aria-labelledby="motiGoPedidoTitulo"
            >

                <div
                    class="moti-go-pedido-header"
                >

                    <div>

                        <span
                            class="moti-go-pedido-kicker"
                        >
                            MOTI GO
                        </span>

                        <h2
                            id="motiGoPedidoTitulo"
                        >
                            Revisar pedido
                        </h2>

                    </div>


                    <button
                        type="button"
                        id="motiGoPedidoCerrar"
                        aria-label="Cerrar"
                    >
                        ×
                    </button>

                </div>


                <div
                    id="motiGoPedidoContenido"
                    class="moti-go-pedido-contenido"
                ></div>


                <div
                    class="moti-go-pedido-footer"
                >

                    <button
                        type="button"
                        id="motiGoPedidoConfirmar"
                    >
                        Confirmar pedido
                    </button>

                </div>

            </div>

        </div>

    `;


    document.body.appendChild(
        panel
    );


    // =================================================
    // CERRAR
    // =================================================

    const cerrar =
        document.getElementById(
            "motiGoPedidoCerrar"
        );


    if (
        cerrar
    ) {

        cerrar.addEventListener(
            "click",
            cerrarRevisionPedido
        );

    }


    const overlay =
        document.getElementById(
            "motiGoPedidoOverlay"
        );


    if (
        overlay
    ) {

        overlay.addEventListener(
            "click",
            event => {

                if (
                    event.target ===
                    overlay
                ) {

                    cerrarRevisionPedido();

                }

            }
        );

    }


    // =================================================
    // ESC
    // =================================================

    document.addEventListener(
        "keydown",
        event => {

            if (
                event.key ===
                "Escape"
            ) {

                const panelActual =
                    document.getElementById(
                        "motiGoPedidoPanel"
                    );


                if (
                    panelActual
                ) {

                    cerrarRevisionPedido();

                }

            }

        }
    );


    // =================================================
    // CONFIRMAR
    // =================================================

    const confirmar =
        document.getElementById(
            "motiGoPedidoConfirmar"
        );


    if (
        confirmar
    ) {

        confirmar.addEventListener(
            "click",
            () => {

                prepararConfirmacionPedido();

            }
        );

    }


    // =================================================
    // ESTILOS
    // =================================================

    agregarEstilosPanelPedido();


    return panel;

}


window.abrirRevisionPedido = async function (
    carritoActual,
    productosActuales,
    tiendasActuales,
    clienteActual
) {

    // =================================================
    // GUARDAR LOS DATOS ACTUALES DEL DASHBOARD
    // =================================================

    pedidoCarrito =
        carritoActual || {};

    pedidoProductos =
    productosActuales || [];

    pedidoTiendas =
    tiendasActuales || [];

    pedidoCliente =
    clienteActual || null;


    const productosDisponibles =
        productosActuales || [];


    const tiendasDisponiblesActuales =
        tiendasActuales || [];


    // =================================================
    // OBTENER PRODUCTOS REALES DEL CARRITO
    // =================================================

    const productosPedido =
        obtenerProductosDelCarrito(
            pedidoCarrito,
            productosDisponibles,
            tiendasDisponiblesActuales
        );


    if (
        productosPedido.length ===
        0
    ) {

        console.warn(
            "🛒 MOTI GO: el carrito está vacío."
        );

        return;

    }


    // =================================================
    // NUEVO INTENTO DE CONFIRMACIÓN
    // =====================================================

    pedidoIdempotenciaActual =
        generarIdempotenciaPedido();

    pedidoConfirmacionEnCurso =
        false;


    // =================================================
    // CREAR / OBTENER PANEL
    // =================================================

    const panel =
        crearPanelRevisionPedido();


    // =================================================
    // MOSTRAR CONTENIDO
    // =================================================

    await renderizarRevisionPedido(
    productosPedido,
    tiendasDisponiblesActuales
);


    // =================================================
    // MOSTRAR PANEL
    // =================================================

    panel.style.display =
        "block";


    document.body.style.overflow =
        "hidden";


    console.log(
        "🧾 MOTI GO: revisión de pedido abierta.",
        productosPedido
    );

}


// =====================================================
// CERRAR PANEL
// =====================================================

function cerrarRevisionPedido() {

    const panel =
        document.getElementById(
            "motiGoPedidoPanel"
        );


    if (
        panel
    ) {

        panel.style.display =
            "none";

    }


    document.body.style.overflow =
        "";

}

// =====================================================
// MOSTRAR ESTADO: BUSCANDO REPARTIDOR
// =====================================================

function mostrarBuscandoRepartidorMotiGo(
    pedido
) {

    // -----------------------------------------
    // CERRAR REVISIÓN DEL PEDIDO
    // -----------------------------------------

    cerrarRevisionPedido();


    // -----------------------------------------
    // ELIMINAR PANEL ANTERIOR
    // -----------------------------------------

    const panelAnterior =
        document.getElementById(
            "motiGoBuscandoRepartidor"
        );


    if (
        panelAnterior
    ) {

        panelAnterior.remove();

    }


    // -----------------------------------------
    // CREAR PANEL
    // -----------------------------------------

    const panel =
        document.createElement(
            "div"
        );


    panel.id =
        "motiGoBuscandoRepartidor";


    panel.innerHTML = `

        <div
            class="moti-go-buscando-overlay"
        >

            <div
                class="moti-go-buscando-panel"
            >

                <div
                    class="moti-go-buscando-icono"
                >

                    <span
                        class="material-symbols-outlined"
                    >
                        delivery_dining
                    </span>

                </div>


                <h2>
                    Buscando repartidor
                </h2>


                <p>
                    Estamos buscando un repartidor
                    disponible para llevar tu pedido.
                </p>


                <div
                    class="moti-go-buscando-folio"
                >

                    <span>
                        Pedido
                    </span>

                    <strong>
                        ${escaparHTMLPedido(
                            pedido.folio
                        )}
                    </strong>

                </div>


                <div
                    class="moti-go-buscando-cargando"
                    aria-label="Buscando repartidor"
                >

                    <span></span>
                    <span></span>
                    <span></span>

                </div>


                <p
                    class="moti-go-buscando-ayuda"
                >
                    Te avisaremos cuando un
                    repartidor acepte tu pedido.
                </p>

            </div>

        </div>

    `;


    document.body.appendChild(
        panel
    );


    agregarEstilosBuscandoRepartidorMotiGo();


    console.log(
        "🕐 MOTI GO: buscando repartidor para:",
        pedido.folio
    );

}

// =====================================================
// ESTILOS - BUSCANDO REPARTIDOR
// =====================================================

function agregarEstilosBuscandoRepartidorMotiGo() {

    if (
        document.getElementById(
            "motiGoBuscandoRepartidorEstilos"
        )
    ) {

        return;

    }


    const estilos =
        document.createElement(
            "style"
        );


    estilos.id =
        "motiGoBuscandoRepartidorEstilos";


    estilos.textContent = `

        #motiGoBuscandoRepartidor {

            position:
                fixed;

            inset:
                0;

            z-index:
                100000;

        }


        .moti-go-buscando-overlay {

            position:
                absolute;

            inset:
                0;

            background:
                rgba(
                    0,
                    0,
                    0,
                    0.52
                );

            display:
                flex;

            align-items:
                center;

            justify-content:
                center;

            padding:
                20px;

        }


        .moti-go-buscando-panel {

            width:
                min(
                    100%,
                    380px
                );

            background:
                #ffffff;

            border-radius:
                24px;

            padding:
                32px 24px;

            text-align:
                center;

            box-shadow:
                0
                20px
                60px
                rgba(
                    0,
                    0,
                    0,
                    0.22
                );

        }


        .moti-go-buscando-icono {

            width:
                76px;

            height:
                76px;

            margin:
                0
                auto
                20px;

            border-radius:
                50%;

            background:
                #f1f5f3;

            display:
                flex;

            align-items:
                center;

            justify-content:
                center;

        }


        .moti-go-buscando-icono span {

            font-size:
                42px;

        }


        .moti-go-buscando-panel h2 {

            margin:
                0
                0
                10px;

            font-size:
                24px;

            color:
                #111111;

        }


        .moti-go-buscando-panel > p {

            margin:
                0;

            color:
                #666666;

            line-height:
                1.5;

        }


        .moti-go-buscando-folio {

            margin:
                22px 0;

            padding:
                14px;

            border-radius:
                14px;

            background:
                #f7f7f7;

            display:
                flex;

            flex-direction:
                column;

            gap:
                4px;

        }


        .moti-go-buscando-folio span {

            font-size:
                12px;

            color:
                #777777;

        }


        .moti-go-buscando-folio strong {

            font-size:
                15px;

            color:
                #111111;

            word-break:
                break-word;

        }


        .moti-go-buscando-cargando {

            display:
                flex;

            justify-content:
                center;

            gap:
                7px;

            margin:
                20px 0;

        }


        .moti-go-buscando-cargando span {

            width:
                8px;

            height:
                8px;

            border-radius:
                50%;

            background:
                #111111;

            animation:
                motiGoPunto
                1.2s
                infinite
                ease-in-out;

        }


        .moti-go-buscando-cargando span:nth-child(2) {

            animation-delay:
                .15s;

        }


        .moti-go-buscando-cargando span:nth-child(3) {

            animation-delay:
                .30s;

        }


        .moti-go-buscando-ayuda {

            font-size:
                13px !important;

        }


        @keyframes motiGoPunto {

            0%,
            80%,
            100% {

                opacity:
                    .3;

                transform:
                    translateY(0);

            }

            40% {

                opacity:
                    1;

                transform:
                    translateY(-5px);

            }

        }

    `;


    document.head.appendChild(
        estilos
    );

}


// =====================================================
// RENDERIZAR REVISIÓN
// =====================================================

async function renderizarRevisionPedido(
    productosPedido
) {

    const contenido =
        document.getElementById(
            "motiGoPedidoContenido"
        );


    if (
        !contenido
    ) {

        return;

    }


    const grupos =
        agruparProductosPorTienda(
            productosPedido
        );


    const subtotal =
        calcularSubtotalPedido(
            productosPedido
        );


    const costoEntrega =
    await calcularTarifaPreviewMotiGo(
        productosPedido
    );


    const total =
        subtotal +
        costoEntrega;


    let html =
        "";


    // =================================================
    // PRODUCTOS
    // =================================================

    grupos.forEach(
        grupo => {

            html += `

                <section
                    class="moti-go-tienda-pedido"
                >

                    <div
                        class="moti-go-tienda-titulo"
                    >

                        <span
                            class="material-symbols-outlined"
                        >
                            store
                        </span>

                        <strong>
                            ${escaparHTMLPedido(
                                grupo.nombre
                            )}
                        </strong>

                    </div>

            `;


            grupo.productos.forEach(
                producto => {

                    const importe =
                        Number(
                            producto.precio
                        ) *
                        Number(
                            producto.cantidad
                        );


                    html += `

                        <div
                            class="moti-go-producto-pedido"
                        >

                            <div>

                                <strong>
                                    ${escaparHTMLPedido(
                                        producto.nombre
                                    )}
                                </strong>

                                <span>
                                    ${producto.cantidad}
                                    ×
                                    ${formatearPrecioPedido(
                                        producto.precio
                                    )}
                                </span>

                            </div>


                            <b>
                                ${formatearPrecioPedido(
                                    importe
                                )}
                            </b>

                        </div>

                    `;

                }
            );


            html += `

                </section>

            `;

        }
    );


    // =================================================
    // DESTINO DE ENTREGA
    // =================================================

    const destinoInicial =
        obtenerDestinoClienteMotiGo();

    const nombreDestinoInicial =
        destinoInicial?.nombre ||
        (
            destinoInicial?.tipo === "actual"
                ? "Mi ubicación actual"
                : "Dirección de entrega"
        );

    const localidadDestinoInicial =
        destinoInicial?.localidad ||
        "Ubicación GPS";

    const referenciaDestinoInicial =
        destinoInicial?.referencia ||
        "Sin referencia adicional.";

    html += `

        <section class="moti-go-destino-entrega">

            <div class="moti-go-destino-entrega-cabecera">

                <div class="moti-go-destino-entrega-icono">
                    <span class="material-symbols-outlined">
                        location_on
                    </span>
                </div>

                <div class="moti-go-destino-entrega-info">

                    <span>ENTREGAR EN</span>

                    <strong>
                        ${escaparHTMLPedido(
                            nombreDestinoInicial
                        )}
                    </strong>

                    <small>
                        ${escaparHTMLPedido(
                            localidadDestinoInicial
                        )}
                    </small>

                    <p>
                        ${escaparHTMLPedido(
                            referenciaDestinoInicial
                        )}
                    </p>

                </div>

                <button
                    type="button"
                    id="motiGoCambiarDestino"
                    class="moti-go-cambiar-destino"
                >
                    Cambiar
                </button>

            </div>

        </section>

    `;

    // =================================================
    // REFERENCIA DE ENTREGA
    // =================================================

    const referenciaInicial =
        obtenerDestinoClienteMotiGo()?.referencia ||
        pedidoCliente?.referencia ||
        "";

    html += `

        <section
            class="moti-go-referencia-entrega"
        >

            <div class="moti-go-referencia-cabecera">

                <span
                    class="material-symbols-outlined"
                >
                    edit_location_alt
                </span>

                <div>
                    <strong>Referencia de entrega</strong>
                    <span>Ayuda al repartidor a encontrar tu domicilio.</span>
                </div>

            </div>

            <textarea
                id="motiGoReferenciaEntrega"
                maxlength="180"
                rows="2"
                placeholder="Ej. Casa con portón verde, frente a la tienda..."
            >${escaparHTMLPedido(referenciaInicial)}</textarea>

            <div class="moti-go-referencia-ayuda">
                Puedes indicar colores, negocios cercanos, cruces o cualquier punto visible.
            </div>

        </section>

    `;


    // =================================================
    // RESUMEN
    // =================================================

    html += `

        <section
            class="moti-go-resumen-pedido"
        >

            <div>

                <span>
                    Productos
                </span>

                <strong>
                    ${formatearPrecioPedido(
                        subtotal
                    )}
                </strong>

            </div>


            <div>

                <span>
                    Servicio de entrega
                </span>

                <strong>
                    ${formatearPrecioPedido(
                        costoEntrega
                    )}
                </strong>

            </div>


            <div
                class="moti-go-total-pedido"
            >

                <span>
                    Total
                </span>

                <strong>
                    ${formatearPrecioPedido(
                        total
                    )}
                </strong>

            </div>

        </section>


        <section
            class="moti-go-pago-pedido"
        >

            <span
                class="material-symbols-outlined"
            >
                payments
            </span>

            <div>

                <strong>
                    Pago en efectivo
                </strong>

                <span>
                    Pagarás al recibir tu pedido.
                </span>

            </div>

        </section>

    `;


    contenido.innerHTML =
        html;

    const cambiarDestino =
        document.getElementById(
            "motiGoCambiarDestino"
        );

    if (cambiarDestino) {

        cambiarDestino.addEventListener(
            "click",
            () => {

                if (
                    typeof window.motiGoAbrirSelectorDestino ===
                    "function"
                ) {

                    window.motiGoAbrirSelectorDestino();

                }
                else {

                    window.motiGoNotificar(
                        "Abre “Mis direcciones” para seleccionar otro destino."
                    );

                }

            }
        );

    }


    // =================================================
    // MOSTRAR BOTÓN
    // =================================================

    const confirmar =
        document.getElementById(
            "motiGoPedidoConfirmar"
        );


    if (
        confirmar
    ) {

        confirmar.disabled =
            false;

        confirmar.textContent =
            "Confirmar pedido";

    }

}

// =====================================================
// OBTENER REPARTIDORES PARA EL MOTOR
// =====================================================
//
// Traemos los usuarios que tienen tipo "repartidor".
//
// NO filtramos aquí por disponibilidad.
//
// Eso lo hace el propio motor mediante:
//
// buscarConductores()
//      ↓
// estadoServicio === "disponible"
//
// Así mantenemos separadas las responsabilidades.
// =====================================================

async function obtenerRepartidoresParaMotorMotiGo() {

    console.log(
        "🔎 MOTI GO: buscando repartidores registrados..."
    );


    const consultaRepartidores =
        query(
            collection(
                db,
                "usuarios"
            ),
            where(
                "tipo",
                "==",
                "repartidor"
            )
        );


    const snapshot =
        await getDocs(
            consultaRepartidores
        );


    const repartidores = await Promise.all(
        snapshot.docs.map(async docSnap => {
            const datos = docSnap.data() || {};
            if (datos.tipo !== "repartidor") return null;

            // La ubicación operativa y la que muestra el mapa viven en RTDB,
            // no en los campos antiguos de Firestore.
            let ubicacion = {};
            try {
                const ubicacionSnap = await rtdbGet(
                    rtdbRef(rtdb, `ubicacionesRepartidores/${docSnap.id}`)
                );
                if (ubicacionSnap.exists()) ubicacion = ubicacionSnap.val() || {};
            } catch (error) {
                console.warn("📍 MOTI GO: no se pudo leer GPS RTDB de", docSnap.id, error);
            }

            return {
                id: docSnap.id,
                ...datos,
                latitud: Number(ubicacion.latitud),
                longitud: Number(ubicacion.longitud),
                ubicacionActiva: ubicacion.activo === true,
                ubicacionActualizadaEn: ubicacion.actualizadoEn ?? null,
                precisionGPS: Number(ubicacion.precision) || null
            };
        })
    ).then(items => items.filter(Boolean));


    console.log(
        "👥 MOTI GO: repartidores registrados encontrados:",
        repartidores.length
    );


    console.log(
        "👥 MOTI GO: repartidores:",
        repartidores
    );


    return repartidores;

}


// =====================================================
// INVITACIÓN A LISTA DE ESPERA (MANDADITOS)
// Se reutiliza el pedido existente; nunca se crea otro.
// =====================================================

async function ofrecerListaEsperaMandaditos(pedido) {
    if (!pedido?.id || !auth.currentUser) {
        console.warn("MOTI GO LISTA: no se ofrece invitación; falta pedido o sesión.", { pedidoId: pedido?.id || null, autenticado: Boolean(auth.currentUser) });
        return;
    }

    console.log("MOTI GO LISTA: preparando invitación al cliente", pedido.id);
    try {
        const configSnap = await getDoc(doc(db, "configuracion", "motigo"));
        if (!configSnap.exists()) {
            console.warn("MOTI GO LISTA: no existe configuracion/motigo.");
            return;
        }
        if (configSnap.data().listaEsperaMandaditosActiva !== true) {
            console.info("MOTI GO LISTA: función desactivada en configuración.");
            return;
        }

        const pedidoSnap = await getDoc(doc(db, "pedidos", pedido.id));
        if (!pedidoSnap.exists()) {
            console.warn("MOTI GO LISTA: no existe el pedido al verificarlo", pedido.id);
            return;
        }
        if (pedidoSnap.data().estado !== "sin_repartidor") {
            console.warn("MOTI GO LISTA: el pedido no está en estado sin_repartidor", pedidoSnap.data().estado);
            return;
        }

        const anterior = document.getElementById("motiGoListaEsperaInvitacion");
        if (anterior) anterior.remove();

        const panel = document.createElement("div");
        panel.id = "motiGoListaEsperaInvitacion";
        panel.style.cssText = "position:fixed;inset:0;z-index:100100;background:#0009;display:grid;place-items:center;padding:18px;";
        panel.innerHTML = `
          <div style="background:#fff;color:#172033;border-radius:18px;padding:22px;max-width:420px;width:100%;box-shadow:0 16px 50px #0004">
            <h3 style="margin:0 0 10px">¿Quieres entrar a la lista de espera?</h3>
            <p style="margin:0 0 18px;line-height:1.5">Aún no encontramos un repartidor. Si aceptas, tu solicitud quedará disponible para repartidores cercanos y te avisaremos cuando uno la acepte.</p>
            <div style="display:flex;gap:10px;justify-content:flex-end;flex-wrap:wrap">
              <button type="button" id="motiGoListaNo" style="padding:11px 16px;border:1px solid #ccd2dc;border-radius:10px;background:#fff">Ahora no</button>
              <button type="button" id="motiGoListaSi" style="padding:11px 16px;border:0;border-radius:10px;background:#1769e0;color:#fff;font-weight:600">Entrar a la lista</button>
            </div>
          </div>`;
        document.body.appendChild(panel);
        console.log("MOTI GO LISTA: invitación visible para el cliente", pedido.id);

        panel.querySelector("#motiGoListaNo").addEventListener("click", () => panel.remove());
        panel.querySelector("#motiGoListaSi").addEventListener("click", async event => {
            const boton = event.currentTarget;
            boton.disabled = true;
            boton.textContent = "Registrando...";
            try {
                const tienda = Array.isArray(pedido.tiendas) ? pedido.tiendas.find(t => t.latitud !== null && t.latitud !== undefined && t.longitud !== null && t.longitud !== undefined && Number.isFinite(Number(t.latitud)) && Number.isFinite(Number(t.longitud))) : null;
                if (!tienda) throw new Error("No hay coordenadas de recogida disponibles para este pedido.");
                const punto = {
                    latitud: Number(tienda.latitud),
                    longitud: Number(tienda.longitud)
                };
                const waitRef = doc(db, "listaEsperaMandaditos", pedido.id);
                await setDoc(waitRef, {
                    pedidoId: pedido.id,
                    clienteId: auth.currentUser.uid,
                    estado: "disponible",
                    localidadRecogida: String(tienda.nombre || "Punto de recogida").slice(0, 100),
                    puntoRecogida: punto,
                    cantidadTiendas: Array.isArray(pedido.tiendas) ? pedido.tiendas.length : 1,
                    cantidadProductosTotal: Array.isArray(pedido.productos)
                        ? pedido.productos.reduce((total, producto) => total + Number(producto.cantidad || 0), 0)
                        : 0,
                    gananciaRepartidor: Number(pedido.comisiones?.repartidor?.monto || 0),
                    distanciaKm: Number(pedido.comisiones?.repartidor?.distanciaKm || pedido.comisiones?.repartidor?.distanciaKmTarificada || 0),
                    creadoEn: serverTimestamp(),
                    actualizadoEn: serverTimestamp()
                });
                console.log("MOTI GO LISTA: pedido registrado correctamente", pedido.id);
                if (listenerListaEsperaCliente) listenerListaEsperaCliente();

                // La búsqueda normal terminó sin candidatos. Retiramos su overlay
                // para que no quede detrás del estado de lista de espera.
                const panelBuscando = document.getElementById("motiGoBuscandoRepartidor");
                if (panelBuscando) panelBuscando.remove();

                panel.innerHTML = `<div style="background:#fff;color:#172033;border-radius:18px;padding:24px;max-width:420px;width:100%;text-align:center"><h3>Solicitud en lista de espera</h3><p>Tu solicitud está disponible para repartidores cercanos. Te avisaremos aquí cuando uno la acepte.</p><button id="motiGoListaCerrar" style="padding:11px 18px;border:0;border-radius:10px;background:#1769e0;color:#fff">Entendido</button></div>`;
                panel.querySelector("#motiGoListaCerrar").addEventListener("click", () => panel.remove());
                listenerListaEsperaCliente = onSnapshot(waitRef, snapshot => {
                    if (!snapshot.exists()) return;
                    const datosEspera = snapshot.data();
                    if (datosEspera.estado !== "asignado") return;
                    panel.innerHTML = `<div style="background:#fff;color:#172033;border-radius:18px;padding:24px;max-width:420px;width:100%;text-align:center"><h3>¡Tu repartidor aceptó!</h3><p>${String(datosEspera.repartidorNombre || "Un repartidor").replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]))} ya aceptó tu mandadito. Revisa el seguimiento de tu pedido.</p><button id="motiGoListaCerrar" style="padding:11px 18px;border:0;border-radius:10px;background:#1769e0;color:#fff">Entendido</button></div>`;
                    panel.querySelector("#motiGoListaCerrar").addEventListener("click", () => {
                        panel.remove();
                        if (listenerListaEsperaCliente) listenerListaEsperaCliente();
                        listenerListaEsperaCliente = null;
                    });
                }, errorEspera => console.error("MOTI GO: error escuchando confirmación de lista de espera", errorEspera));
            } catch (error) {
                console.error("MOTI GO: no se pudo registrar en lista de espera", error);
                boton.disabled = false;
                boton.textContent = "Reintentar";
                alert(error.message || "No se pudo registrar la solicitud.");
            }
        });
    } catch (error) {
        console.error("MOTI GO: error preparando lista de espera", error);
    }
}

// =====================================================
// EJECUTAR MOTOR DE ASIGNACIÓN
// =====================================================
//
// Este paso solamente calcula los candidatos.
//
// TODAVÍA NO enviamos la solicitud al repartidor.
//
// Eso lo hará el dispatcher en el siguiente paso.
// =====================================================

async function ejecutarAsignacionInicialMotiGo(
    pedido
) {

    console.log("");
    console.log(
        "🛒 MOTI GO: iniciando motor de asignación..."
    );


    try {

        // =============================================
        // VALIDAR UBICACIÓN
        // =============================================

        if (
            !pedido?.destino
        ) {

            console.warn(
                "⚠️ MOTI GO: el pedido no tiene destino."
            );

            return null;

        }


        const clienteMotor = {

            latitud:
                Number(
                    pedido.destino.latitud
                ),

            longitud:
                Number(
                    pedido.destino.longitud
                )

        };


        // =============================================
        // OBTENER REPARTIDORES
        // =============================================

        const repartidores =
            await obtenerRepartidoresParaMotorMotiGo();


        if (
            repartidores.length ===
            0
        ) {

            console.warn(
                "⚠️ MOTI GO: no existen repartidores registrados."
            );

            return {

                mejorRepartidor:
                    null,

                candidatos:
                    [],

                grupos:
                    [],

                estadisticas: {

                    registrados:
                        0,

                    disponibles:
                        0,

                    candidatos:
                        0,

                    grupos:
                        0

                }

            };

        }


        // =============================================
        // EJECUTAR MOTOR
        // =============================================

        const resultado =
            ejecutarMotor(

                repartidores,

                pedido,

                clienteMotor

            );


        // =============================================
        // MOSTRAR LOG DEL MOTOR
        // =============================================

        console.log("");

        console.log(
            "📊 MOTI GO - RESULTADO DEL MOTOR"
        );


        console.log(
            "--------------------------------"
        );


        if (
            Array.isArray(
                resultado.log
            )
        ) {

            resultado.log.forEach(
                linea => {

                    console.log(
                        linea
                    );

                }
            );

        }


        console.log(
            "--------------------------------"
        );


        console.log(
            "📊 MOTI GO - ESTADÍSTICAS:",
            resultado.estadisticas
        );


        console.log(
            "🎯 MOTI GO - MEJOR REPARTIDOR:",
            resultado.mejorRepartidor
        );


        console.log(
            "👥 MOTI GO - CANDIDATOS:",
            resultado.candidatos
        );


        console.log(
            "📦 MOTI GO - GRUPOS:",
            resultado.grupos
        );


        return resultado;

    }
    catch (
        error
    ) {

        console.error(
            "❌ MOTI GO: error ejecutando motor de asignación:",
            error
        );


        return null;

    }

}

// =====================================================
// PREPARAR CONFIRMACIÓN
// =====================================================
//
// TODAVÍA NO CREA EL PEDIDO.
//
// Esta función solamente deja preparado el punto
// donde posteriormente haremos:
//
// validar inventario
// ↓
// reservar
// ↓
// crear pedido
// ↓
// asignar repartidor
//
// =====================================================



// =====================================================
// RESERVAR INVENTARIO DEL PEDIDO
// =====================================================
//
// Reserva las unidades solicitadas utilizando una
// transacción de Firestore.
//
// IMPORTANTE:
//
// existencia = inventario físico
// reservado  = unidades apartadas para pedidos activos
//
// Disponible real:
//
// existencia - reservado
//
// Ejemplo:
//
// existencia: 20
// reservado:  3
// disponible: 17
//
// =====================================================

async function reservarInventarioPedido(
    transaction,
    productosPedido
) {

    console.log(
        "📦 MOTI GO: verificando inventario real..."
    );


    const inventarios = [];


    // =================================================
    // OBTENER REFERENCIAS
    // =================================================

    productosPedido.forEach(
        producto => {

            const inventarioId =
                `${producto.tiendaId}_${producto.productoId}`;


            const referencia =
                doc(
                    db,
                    "inventarios",
                    inventarioId
                );


            inventarios.push({

                producto,

                referencia

            });

        }
    );


    // =================================================
    // LEER INVENTARIOS
    // =================================================

    const snapshots = [];


    for (
        const item
        of inventarios
    ) {

        const snapshot =
            await transaction.get(
                item.referencia
            );


        snapshots.push({

            ...item,

            snapshot

        });

    }


    // =================================================
    // VALIDAR TODOS LOS PRODUCTOS
    // =================================================

    const problemas = [];


    snapshots.forEach(
        item => {

            if (
                !item.snapshot.exists()
            ) {

                problemas.push({

                    producto:
                        item.producto.nombre,

                    solicitado:
                        item.producto.cantidad,

                    disponible:
                        0,

                    motivo:
                        "Producto sin inventario."

                });

                return;

            }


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


            const disponible =
                Math.max(
                    0,
                    existencia -
                    reservado
                );


            const solicitado =
                Number(
                    item.producto.cantidad
                );


            console.log(
                "📦 Inventario:",
                item.producto.nombre,
                {
                    existencia,
                    reservado,
                    disponible,
                    solicitado
                }
            );


            if (
                datos.disponible === false ||
                disponible <
                solicitado
            ) {

                problemas.push({

                    producto:
                        item.producto.nombre,

                    solicitado:
                        solicitado,

                    disponible:
                        disponible,

                    motivo:
                        datos.disponible === false
                            ? "Producto marcado como no disponible."
                            : "Existencia insuficiente."

                });

            }

        }
    );


    // =================================================
    // SI HAY PROBLEMAS → CANCELAR TODO
    // =================================================

    if (
        problemas.length > 0
    ) {

        console.warn(
            "⚠️ MOTI GO: no se pudo reservar el pedido:",
            problemas
        );


        const detalle =
            problemas
                .map(
                    problema =>
                        `• ${problema.producto}: ` +
                        `solicitaste ${problema.solicitado}, ` +
                        `disponibles ${problema.disponible}`
                )
                .join("\n");


        throw new Error(
            "INVENTARIO_INSUFICIENTE:" +
            detalle
        );

    }


    // =================================================
    // RESERVAR
    // =================================================

    snapshots.forEach(
        item => {

            const datos =
                item.snapshot.data();


            const reservadoActual =
                Number(
                    datos.reservado || 0
                );


            const cantidadSolicitada =
                Number(
                    item.producto.cantidad
                );


            const nuevoReservado =
                reservadoActual +
                cantidadSolicitada;


            transaction.update(

                item.referencia,

                {

                    reservado:
                        nuevoReservado,

                    actualizadoEn:
                        serverTimestamp()

                }

            );


            console.log(
                "🔒 MOTI GO: reservado:",
                item.producto.nombre,
                cantidadSolicitada,
                "→ reservado total:",
                nuevoReservado
            );

        }
    );


    console.log(
        "✅ MOTI GO: inventario reservado correctamente."
    );

}

async function prepararConfirmacionPedido() {

    // =====================================================
    // BLOQUEO INMEDIATO DEL BOTÓN
    // =====================================================

    if (pedidoConfirmacionEnCurso) {

        console.warn(
            "⚠️ MOTI GO: confirmación ya en curso; se ignora el segundo intento."
        );

        return;

    }


    pedidoConfirmacionEnCurso =
        true;


    const botonConfirmar =
        document.getElementById(
            "motiGoPedidoConfirmar"
        );


    if (botonConfirmar) {

        botonConfirmar.disabled =
            true;

        botonConfirmar.textContent =
            "Confirmando...";

    }


    cargarCarritoPedido();

    // =====================================================
    // TOMAR LA REFERENCIA ESCRITA POR EL CLIENTE
    // =====================================================

    const campoReferencia =
        document.getElementById(
            "motiGoReferenciaEntrega"
        );

    if (
        campoReferencia &&
        pedidoCliente
    ) {

        pedidoCliente.referencia =
            campoReferencia.value
                .trim()
                .slice(0, 180);

    }


    const productosPedido =
    obtenerProductosDelCarrito(
        pedidoCarrito,
        pedidoProductos,
        pedidoTiendas
    );
const destino =
    obtenerDestinoClienteMotiGo();

console.log(
    "📍 MOTI GO - DESTINO PARA PEDIDO:",
    destino
);

// =====================================================
// VALIDAR UBICACIÓN DE ENTREGA
// =====================================================

if (
    !destino
) {

    window.motiGoNotificar(
        "No pudimos obtener tu ubicación actual. Activa el GPS e intenta nuevamente."
    );

    return;

}
    
// =====================================================
// CONSTRUIR TIENDAS DEL PEDIDO
// =====================================================

const tiendasPedido =
    agruparProductosPorTienda(
        productosPedido
    ).map(
        grupo => {

            const tienda =
                pedidoTiendas.find(
                    item =>
                        item.id ===
                        grupo.tiendaId
                );


            return {

                tiendaId:
                    grupo.tiendaId,

                nombre:
                    grupo.nombre,

                latitud:
                    tienda
                        ? Number(
                            tienda.latitud
                        )
                        : null,

                longitud:
                    tienda
                        ? Number(
                            tienda.longitud
                        )
                        : null,

                productos:
                    grupo.productos.map(
                        producto => {

                            return {

                                productoId:
                                    producto.productoId,

                                nombre:
                                    producto.nombre,

                                cantidad:
                                    Number(
                                        producto.cantidad
                                    ),

                                precio:
                                    Number(
                                        producto.precio
                                    ),

                                importe:
                                    Number(
                                        producto.precio
                                    ) *
                                    Number(
                                        producto.cantidad
                                    )

                            };

                        }
                    )

            };

        }
    );


console.log(
    "🏪 MOTI GO - TIENDAS DEL PEDIDO:",
    tiendasPedido
);

// =====================================================
// VALIDAR COBERTURA DE CADA TIENDA
// =====================================================
// La cobertura se mide desde la tienda hasta el destino de
// entrega seleccionado. No se usa el GPS actual del cliente
// para esta validación.
// =====================================================

const tiendasFueraDeCobertura = [];

for (const tiendaPedido of tiendasPedido) {
    const tiendaCompleta = pedidoTiendas.find(
        item => item.id === tiendaPedido.tiendaId
    );

    const radioCoberturaKm = Number(tiendaCompleta?.radioCoberturaKm);
    const latTienda = Number(tiendaPedido.latitud);
    const lngTienda = Number(tiendaPedido.longitud);
    const latDestino = Number(destino.latitud);
    const lngDestino = Number(destino.longitud);

    const coordenadasValidas =
        Number.isFinite(latTienda) &&
        Number.isFinite(lngTienda) &&
        Number.isFinite(latDestino) &&
        Number.isFinite(lngDestino) &&
        latTienda >= -90 && latTienda <= 90 &&
        lngTienda >= -180 && lngTienda <= 180 &&
        latDestino >= -90 && latDestino <= 90 &&
        lngDestino >= -180 && lngDestino <= 180;

    if (!Number.isFinite(radioCoberturaKm) || radioCoberturaKm <= 0 || !coordenadasValidas) {
        tiendasFueraDeCobertura.push({
            nombre: tiendaPedido.nombre,
            motivo: !Number.isFinite(radioCoberturaKm) || radioCoberturaKm <= 0
                ? "cobertura_sin_configurar"
                : "coordenadas_no_validas"
        });
        continue;
    }

    const distanciaTiendaDestinoKm = calcularDistanciaEntrePuntosMotiGo(
        latTienda,
        lngTienda,
        latDestino,
        lngDestino
    );

    if (distanciaTiendaDestinoKm > radioCoberturaKm) {
        tiendasFueraDeCobertura.push({
            nombre: tiendaPedido.nombre,
            motivo: "fuera_de_cobertura",
            distanciaKm: Number(distanciaTiendaDestinoKm.toFixed(2)),
            radioKm: radioCoberturaKm
        });
    }
}

if (tiendasFueraDeCobertura.length > 0) {
    console.warn("🚫 MOTI GO: tiendas fuera de cobertura:", tiendasFueraDeCobertura);

    const detalle = tiendasFueraDeCobertura.map(item => {
        if (item.motivo === "cobertura_sin_configurar") {
            return `${item.nombre}: el administrador todavía no configuró su cobertura`;
        }
        if (item.motivo === "coordenadas_no_validas") {
            return `${item.nombre}: faltan coordenadas válidas`;
        }
        return `${item.nombre}: destino a ${item.distanciaKm} km; cobertura máxima ${item.radioKm} km`;
    }).join("\n");

    window.motiGoNotificar(
        `No podemos aceptar este pedido porque una o más tiendas no cubren la dirección de entrega.\n${detalle}`
    );
    return;
}

    // =====================================================
// MOTOR DE COMISIONES MOTI GO
// =====================================================
//
// Calculamos las comisiones ANTES de crear el pedido.
//
// IMPORTANTE:
// Este motor es independiente del motor de asignación.
//
// Aquí solamente calculamos:
//
// - tarifa de entrega;
// - comisión de cada tienda;
// - participación del fundador;
// - configuración aplicada.
//
// =====================================================

// =====================================================
// CALCULAR SUBTOTAL DE CADA TIENDA
// =====================================================

const tiendasParaComisiones =
    tiendasPedido.map(
        tienda => {

            const subtotalTienda =
                tienda.productos.reduce(
                    (
                        total,
                        producto
                    ) => {

                        return (
                            total +
                            Number(
                                producto.importe
                            )
                        );

                    },
                    0
                );


            const tiendaOriginal =
                pedidoTiendas.find(
                    item =>
                        item.id ===
                        tienda.tiendaId
                );


            return {

                id:
                    tienda.tiendaId,

                nombre:
                    tienda.nombre,

                subtotal:
                    subtotalTienda,

                comisionTiendaPorcentaje:
                    tiendaOriginal
                        ?.comisionTiendaPorcentaje

            };

        }
    );


// =====================================================
// CALCULAR DISTANCIA REAL DEL PEDIDO
// =====================================================
//
// Ruta:
//
// Cliente
//    ↓
// Tienda 1
//    ↓
// Tienda 2
//    ↓
// ...
//    ↓
// Cliente
//
// La distancia se calcula mediante coordenadas GPS.
//
// =====================================================

function calcularDistanciaEntrePuntosMotiGo(
    lat1,
    lon1,
    lat2,
    lon2
) {

    const radioTierraKm =
        6371;


    const dLat =
        (
            lat2 -
            lat1
        ) *
        Math.PI /
        180;


    const dLon =
        (
            lon2 -
            lon1
        ) *
        Math.PI /
        180;


    const lat1Rad =
        lat1 *
        Math.PI /
        180;


    const lat2Rad =
        lat2 *
        Math.PI /
        180;


    const a =
        Math.sin(
            dLat / 2
        ) *
        Math.sin(
            dLat / 2
        )
        +
        Math.cos(
            lat1Rad
        ) *
        Math.cos(
            lat2Rad
        ) *
        Math.sin(
            dLon / 2
        ) *
        Math.sin(
            dLon / 2
        );


    const c =
        2 *
        Math.atan2(
            Math.sqrt(a),
            Math.sqrt(
                1 - a
            )
        );


    return (
        radioTierraKm *
        c
    );

}


// =====================================================
// CONSTRUIR RUTA
// =====================================================

const puntosRuta =
    [

        {

            latitud:
                Number(
                    destino.latitud
                ),

            longitud:
                Number(
                    destino.longitud
                )

        }

    ];


// =====================================================
// AGREGAR TIENDAS
// =====================================================

tiendasPedido.forEach(
    tienda => {

        const latitud =
            Number(
                tienda.latitud
            );


        const longitud =
            Number(
                tienda.longitud
            );


        if (
            Number.isFinite(
                latitud
            ) &&
            Number.isFinite(
                longitud
            )
        ) {

            puntosRuta.push({

                latitud:
                    latitud,

                longitud:
                    longitud

            });

        }

    }
);


// =====================================================
// REGRESAR AL CLIENTE
// =====================================================

puntosRuta.push({

    latitud:
        Number(
            destino.latitud
        ),

    longitud:
        Number(
            destino.longitud
        )

});


// =====================================================
// SUMAR DISTANCIAS
// =====================================================

let distanciaKm =
    0;


for (
    let i = 0;
    i < puntosRuta.length - 1;
    i++
) {

    const puntoActual =
        puntosRuta[i];


    const siguientePunto =
        puntosRuta[
            i + 1
        ];


    distanciaKm +=
        calcularDistanciaEntrePuntosMotiGo(

            puntoActual.latitud,

            puntoActual.longitud,

            siguientePunto.latitud,

            siguientePunto.longitud

        );

}


// =====================================================
// VALIDAR DISTANCIA
// =====================================================

if (
    !Number.isFinite(
        distanciaKm
    ) ||
    distanciaKm < 0
) {

    throw new Error(
        "No se pudo calcular correctamente la distancia del pedido."
    );

}


// =====================================================
// SEGURIDAD
// =====================================================
//
// Una distancia exageradamente grande indica que
// alguna coordenada probablemente está incorrecta.
//
// =====================================================

if (
    distanciaKm > 100
) {

    console.error(
        "❌ MOTI GO: distancia del pedido fuera de rango:",
        distanciaKm,
        puntosRuta
    );


    throw new Error(
        "La distancia calculada del pedido parece incorrecta."
    );

}


console.log(
    "📏 MOTI GO - DISTANCIA REAL DEL PEDIDO:",
    {
        distanciaKm:
            Number(
                distanciaKm.toFixed(
                    2
                )
            ),

        puntosRuta:
            puntosRuta

    }
);


// =====================================================
// IDENTIFICAR SI EL PEDIDO ES DE FUNDADOR
// =====================================================
//
// Por ahora dejamos false.
//
// Después conectaremos la identificación real
// de los fundadores.
// =====================================================

const esFundador =
    false;


// =====================================================
// EJECUTAR MOTOR DE COMISIONES
// =====================================================

const firmaCalculoFinal = crearFirmaCalculoTarifaMotiGo({
    distanciaKm,
    destino,
    productos: productosPedido,
    tiendas: tiendasParaComisiones
});

const resultadoComisiones =
    tarifaRevisionMotiGoSnapshot?.firma === firmaCalculoFinal
        ? tarifaRevisionMotiGoSnapshot.resultado
        : await calcularComisionesPedido({
            distanciaKm,
            tiendas: tiendasParaComisiones,
            esFundador
        });

// Consumir el snapshot para que nunca se reutilice en otra revisión.
tarifaRevisionMotiGoSnapshot = null;


console.log(
    "🧮 MOTI GO - RESULTADO DE COMISIONES:",
    resultadoComisiones
);


// =====================================================
// CONSTRUIR PEDIDO FINAL
// =====================================================

const usuario =
    auth.currentUser;


if (
    !usuario
) {

    throw new Error(
        "No hay un usuario autenticado."
    );

}


const folio =
    generarFolioPedido();


const codigoEntrega =
    generarCodigoEntrega();


// =====================================================
// SUBTOTAL
// =====================================================

const subtotal =
    productosPedido.reduce(
        (
            total,
            producto
        ) => {

            return (
                total +
                (
                    Number(
                        producto.precio
                    ) *
                    Number(
                        producto.cantidad
                    )
                )
            );

        },
        0
    );


// =====================================================
// COMISIÓN DE ENTREGA
// =====================================================
//
// El monto ya no es fijo.
//
// Lo proporciona el motor de comisiones según:
//
// - distancia;
// - cantidad de tiendas;
// - tarifa base;
// - precio por km;
// - tiendas adicionales;
// - mínimo;
// - máximo.
//
// =====================================================

const costoEntrega =
    Number(
        resultadoComisiones
            ?.tarifaEntrega
            ?.monto
    ) || 0;


console.log(
    "🚚 MOTI GO - TARIFA DE ENTREGA CALCULADA:",
    costoEntrega
);


// =====================================================
// TOTAL
// =====================================================

const total =
    subtotal +
    costoEntrega;


// =====================================================
// PEDIDO
// =====================================================

const pedido = {

    folio:

        folio,


    clienteId:

        usuario.uid,


   clienteNombre:

    pedidoCliente?.nombre ||
    "",


    estado:

        "pendiente_asignacion",


    pago: {

        metodo:

            "efectivo",

        estado:

            "pendiente"

    },


    tiendas:

        tiendasPedido,


    productos:

        productosPedido.map(
            producto => {

                return {

                    productoId:
                        producto.productoId,

                    tiendaId:
                        producto.tiendaId,

                    nombre:
                        producto.nombre,

                    cantidad:
                        Number(
                            producto.cantidad
                        ),

                    precio:
                        Number(
                            producto.precio
                        ),

                    importe:
                        Number(
                            producto.precio
                        ) *
                        Number(
                            producto.cantidad
                        ),

                    estado:
                        "pendiente",

                    cantidadComprada:
                        0

                };

            }
        ),


    destino: {

        latitud:
            destino.latitud,

        longitud:
            destino.longitud,

        localidad:
            destino.localidad,

        referencia:
            destino.referencia

    },


    subtotal:

    subtotal,


// =====================================================
// COMISIONES MOTI GO
// =====================================================
//
// Estos valores quedan congelados dentro del pedido.
//
// IMPORTANTE:
//
// La tarifa de entrega es lo que paga el cliente
// por el servicio del repartidor.
//
// NO representa una deuda de MOTI.
//
// Las comisiones de las tiendas sí representan
// ingresos/comisiones de MOTI.
//
// =====================================================

costoEntrega:

    costoEntrega,


comisiones: {

    repartidor: {

        monto:
            Number(
                resultadoComisiones
                    ?.tarifaEntrega
                    ?.monto
            ) || 0,

        distanciaKm:
            Number(
                resultadoComisiones
                    ?.tarifaEntrega
                    ?.distanciaKm
            ) || 0,

        distanciaKmTarificada:
            Number(
                resultadoComisiones
                    ?.tarifaEntrega
                    ?.distanciaKmTarificada
            ) || 0,

        numeroTiendas:
            Number(
                resultadoComisiones
                    ?.tarifaEntrega
                    ?.numeroTiendas
            ) || 0

    },


    tiendas:

        resultadoComisiones
            ?.comisionesTiendas ||
        [],


    totalTiendas:

        Number(
            resultadoComisiones
                ?.resumen
                ?.totalComisionesTiendas
        ) || 0,


    fundador: {

        monto:

            Number(
                resultadoComisiones
                    ?.resumen
                    ?.totalFundador
            ) || 0,

        estado:
            "pendiente_cobro_tienda"

    }

},


// =====================================================
// CONFIGURACIÓN APLICADA
// =====================================================
//
// Guardamos una fotografía de la configuración
// utilizada para calcular este pedido.
//
// Así los pedidos históricos no cambian si el
// administrador modifica las tarifas posteriormente.
//
// =====================================================

configuracionAplicada:

    resultadoComisiones
        ?.configuracionAplicada ||
    {},


total:

    total,


    codigoEntrega:

        codigoEntrega,


    creadoEn:

        new Date(),


    actualizadoEn:

        new Date()

};


// =====================================================
// MOSTRAR PEDIDO COMPLETO
// =====================================================

console.log(
    "🧾🧾🧾 MOTI GO - PEDIDO FINAL:",
    pedido
);

    // =====================================================
// GUARDAR PEDIDO EN FIRESTORE
// =====================================================

try {

    console.log(
        "🔥 MOTI GO: guardando pedido en Firebase..."
    );


    // =====================================================
// CREAR PEDIDO + RESERVAR INVENTARIO
// =====================================================
//
// Todo ocurre dentro de una transacción.
//
// Si falla la reserva:
//     NO se crea el pedido.
//
// Si falla la creación:
//     NO queda la reserva aplicada.
//
// =====================================================

const referenciaPedido =
    doc(
        db,
        "pedidos",
        obtenerIdPedidoIdempotente(
            usuario.uid
        )
    );


const pedidoParaFirebase = {

    ...pedido,

    creadoEn:
        serverTimestamp(),

    actualizadoEn:
        serverTimestamp(),

    // =================================================
    // INFORMACIÓN DE INVENTARIO
    // =================================================

    inventario: {

        estado:
            "reservado",

        reservadoEn:
            serverTimestamp()

    }

};


const resultadoPersistencia =
    await runTransaction(
        db,
        async transaction => {

            // =============================================
            // VERIFICAR SI ESTE INTENTO YA CREÓ EL PEDIDO
            // =============================================

            const pedidoExistente =
                await transaction.get(
                    referenciaPedido
                );


            if (
                pedidoExistente.exists()
            ) {

                console.warn(
                    "⚠️ MOTI GO: este intento ya tenía un pedido creado; se evita duplicarlo:",
                    referenciaPedido.id
                );

                return {
                    creadoAhora: false
                };

            }


            // =============================================
            // RESERVAR PRODUCTOS
            // =============================================

            await reservarInventarioPedido(
                transaction,
                productosPedido
            );


            // =============================================
            // CREAR PEDIDO
            // =============================================

            transaction.set(
                referenciaPedido,
                pedidoParaFirebase
            );


            return {
                creadoAhora: true
            };

        }
    );


if (
    !resultadoPersistencia?.creadoAhora
) {

    // El pedido ya existe. NO reservar otra vez y NO iniciar
    // nuevamente el motor de asignación/dispatcher.

    pedidoConfirmacionEnCurso =
        false;

    pedidoIdempotenciaActual =
        null;

    cerrarRevisionPedido();

    if (
        typeof window.motiGoEscucharPedidoActivo ===
        "function"
    ) {

        window.motiGoEscucharPedidoActivo(
            referenciaPedido.id
        );

    }

    console.log(
        "♻️ MOTI GO: se reutiliza el pedido existente; no se creó un duplicado:",
        referenciaPedido.id
    );

    return;

}


console.log(
    "✅ MOTI GO: pedido creado y productos reservados:",
    referenciaPedido.id
);

    // =====================================================
// LIMPIAR CARRITO DEL DASHBOARD
// =====================================================

if (
    typeof window.limpiarCarritoMotiGo ===
    "function"
) {

    window.limpiarCarritoMotiGo();

}
else {

    console.warn(
        "⚠️ MOTI GO: no se encontró la función para limpiar el carrito del dashboard."
    );

}

// =====================================================
// LIMPIAR CARRITO
// =====================================================
//
// El pedido ya fue creado correctamente y las
// existencias ya quedaron reservadas.
//
// Ahora podemos vaciar el carrito local.
// =====================================================

localStorage.removeItem(
    "motiCarrito"
);


pedidoCarrito =
    {};


console.log(
    "🧹 MOTI GO: carrito limpiado después de crear el pedido."
);
    
    
console.log(
    "✅ MOTI GO: PEDIDO CREADO EN FIREBASE:",
    referenciaPedido.id
);

 // =====================================================
// MOTI GO - AVISAR AL DASHBOARD DEL CLIENTE
// =====================================================

if (
    typeof window.motiGoEscucharPedidoActivo ===
    "function"
) {

    window.motiGoEscucharPedidoActivo(
        referenciaPedido.id
    );

}
else {

    console.warn(
        "⚠️ MOTI GO: el listener del pedido activo todavía no está disponible."
    );

}   

console.log(
    "🧾 MOTI GO: FOLIO:",
    pedido.folio
);


console.log(
    "🔐 MOTI GO: CÓDIGO DE ENTREGA:",
    pedido.codigoEntrega
);


// =====================================================
// PEDIDO CREADO
// =====================================================
//
// Guardamos temporalmente el ID real de Firestore
// para que todo el flujo posterior pueda trabajar
// con este pedido.
// =====================================================

const pedidoCreado =
    {

        ...pedido,

        id:
            referenciaPedido.id

    };

// =====================================================
// EJECUTAR MOTOR DE ASIGNACIÓN
// =====================================================

const resultadoAsignacion =
    await ejecutarAsignacionInicialMotiGo(
        pedidoCreado
    );


// =====================================================
// RESULTADO DEL MOTOR
// =====================================================

if (
    !resultadoAsignacion
) {

    console.warn(
        "⚠️ MOTI GO: el motor no pudo generar candidatos."
    );


    mostrarBuscandoRepartidorMotiGo(
        pedidoCreado
    );

    // El motor no generó grupos: usamos el dispatcher vacío para
    // registrar sin_repartidor y mantener el mismo flujo de espera.
    iniciarDispatcher(pedidoCreado, []).then(resultadoDispatcher => {
        if (resultadoDispatcher?.motivo === "sin_candidatos") {
            ofrecerListaEsperaMandaditos(pedidoCreado);
        }
    }).catch(error => console.error("MOTI GO: error cerrando búsqueda sin candidatos", error));

    return;

}


// =====================================================
// GUARDAR RESULTADO DEL MOTOR
// =====================================================

pedidoCreado.resultadoAsignacion =
    resultadoAsignacion;


console.log(
    "🛵 MOTI GO: motor de asignación completado."
);


console.log(
    "📦 MOTI GO: grupos para dispatcher:",
    resultadoAsignacion.grupos
);


// =====================================================
// MOSTRAR AL CLIENTE QUE ESTAMOS BUSCANDO
// =====================================================
//
// Lo hacemos inmediatamente para que el cliente no
// tenga que esperar mientras comienza el dispatcher.
// =====================================================

mostrarBuscandoRepartidorMotiGo(
    pedidoCreado
);


// =====================================================
// INICIAR DISPATCHER
// =====================================================
//
// IMPORTANTE:
//
// NO usamos "await" aquí.
//
// El dispatcher continuará trabajando en segundo plano:
//
// grupo 1
//    ↓
// repartidor 1
//    ↓
// espera respuesta
//    ↓
// rechaza / expira
//    ↓
// siguiente
//
// Mientras tanto el cliente ya está viendo:
//
// "Buscando repartidor"
// =====================================================

console.log(
    "📤 MOTI GO: iniciando dispatcher..."
);


iniciarDispatcher(

    pedidoCreado,

    resultadoAsignacion.grupos

)
.then(
    resultadoDispatcher => {

        console.log(
            "🏁 MOTI GO: dispatcher finalizado:",
            resultadoDispatcher
        );

        if (resultadoDispatcher && resultadoDispatcher.asignado !== true) {
            if (resultadoDispatcher.motivo === "sin_candidatos") {
                // No había ningún repartidor elegible: ofrecer la lista inmediatamente.
                ofrecerListaEsperaMandaditos(pedidoCreado);
            } else if (resultadoDispatcher.motivo === "sin_respuesta") {
                // Sí había repartidores, pero ninguno aceptó: conservar una breve pausa.
                setTimeout(() => ofrecerListaEsperaMandaditos(pedidoCreado), 2500);
            }
        }

    }
)
.catch(
    error => {

        console.error(
            "❌ MOTI GO: error en dispatcher:",
            error
        );

    }
);

// El pedido ya existe en Firestore. El intento actual queda
// cerrado para que una nueva apertura de revisión genere otro
// token, pero nunca otro pedido por un doble clic/reintento.
pedidoConfirmacionEnCurso =
    false;

pedidoIdempotenciaActual =
    null;

}
catch (
    error
) {

    // Si hubo un error antes de completar la creación,
    // permitimos reintentar usando el mismo token. Si el
    // pedido sí alcanzó a guardarse en Firebase pero la
    // respuesta se perdió, el siguiente intento encontrará
    // el documento existente y no lo duplicará.
    pedidoConfirmacionEnCurso =
        false;


    if (botonConfirmar) {

        botonConfirmar.disabled =
            false;

        botonConfirmar.textContent =
            "Confirmar pedido";

    }


    console.error(
        "❌ MOTI GO: ERROR CREANDO PEDIDO:",
        error
    );


    // =================================================
    // INVENTARIO INSUFICIENTE
    // =================================================

    if (
        String(
            error?.message || ""
        ).startsWith(
            "INVENTARIO_INSUFICIENTE:"
        )
    ) {

        const detalle =
            String(
                error.message
            ).replace(
                "INVENTARIO_INSUFICIENTE:",
                ""
            );


        window.motiGoNotificar(
            "Algunos productos ya no tienen suficiente existencia.\n\n" +
            detalle +
            "\n\nActualiza tu carrito e intenta nuevamente."
        );


        return;

    }


    // =================================================
    // ERROR GENERAL
    // =================================================

    window.motiGoNotificar(
        "No pudimos crear tu pedido. Intenta nuevamente."
    );


    return;

}
    
    if (
        productosPedido.length ===
        0
    ) {

        window.motiGoNotificar(
            "Tu carrito está vacío."
        );

        cerrarRevisionPedido();

        return;

    }


    console.log(
        "🧾 MOTI GO - PEDIDO PREPARADO:",
        productosPedido
    );


console.log(
    "🧾 MOTI GO - DATOS DEL PEDIDO:",
    {
        carrito: pedidoCarrito,
        productos: pedidoProductos,
        tiendas: pedidoTiendas
    }
);

}


// =====================================================
// ESTILOS
// =====================================================

function agregarEstilosPanelPedido() {

    if (
        document.getElementById(
            "motiGoPedidoEstilos"
        )
    ) {

        return;

    }


    const estilos =
        document.createElement(
            "style"
        );


    estilos.id =
        "motiGoPedidoEstilos";


    estilos.textContent = `

        #motiGoPedidoPanel {

            display: none;

            position: fixed;

            inset: 0;

            z-index: 99999;

        }


        .moti-go-pedido-overlay {

            position: absolute;

            inset: 0;

            background:
                rgba(
                    0,
                    0,
                    0,
                    0.48
                );

            display: flex;

            align-items: flex-end;

            justify-content: center;

        }


        .moti-go-pedido-panel {

            width: 100%;

            max-width: 620px;

            max-height: 92vh;

            overflow-y: auto;

            background: #ffffff;

            border-radius:
                22px 22px 0 0;

            box-shadow:
                0 -10px 35px
                rgba(
                    0,
                    0,
                    0,
                    0.18
                );

            animation:
                motiGoPedidoEntrada
                0.22s
                ease-out;

        }


        @keyframes motiGoPedidoEntrada {

            from {

                transform:
                    translateY(
                        100%
                    );

                opacity: 0;

            }

            to {

                transform:
                    translateY(
                        0
                    );

                opacity: 1;

            }

        }


        .moti-go-pedido-header {

            display: flex;

            align-items: center;

            justify-content: space-between;

            padding:
                20px
                20px
                14px;

            border-bottom:
                1px solid
                #eeeeee;

        }


        .moti-go-pedido-kicker {

            display: block;

            font-size:
                11px;

            font-weight:
                800;

            letter-spacing:
                0.12em;

            color:
                #777777;

            margin-bottom:
                4px;

        }


        .moti-go-pedido-header h2 {

            margin: 0;

            font-size:
                24px;

        }


        #motiGoPedidoCerrar {

            width:
                38px;

            height:
                38px;

            border:
                0;

            border-radius:
                50%;

            background:
                #f1f1f1;

            font-size:
                26px;

            line-height:
                1;

            cursor:
                pointer;

        }


        .moti-go-pedido-contenido {

            padding:
                16px
                20px
                20px;

        }


        .moti-go-tienda-pedido {

            margin-bottom:
                18px;

            padding:
                14px;

            border:
                1px solid
                #eeeeee;

            border-radius:
                16px;

            background:
                #fafafa;

        }


        .moti-go-tienda-titulo {

            display: flex;

            align-items: center;

            gap: 8px;

            margin-bottom:
                12px;

            font-size:
                16px;

        }


        .moti-go-producto-pedido {

            display: flex;

            align-items: center;

            justify-content: space-between;

            gap: 12px;

            padding:
                11px 0;

            border-top:
                1px solid
                #eeeeee;

        }


        .moti-go-producto-pedido > div {

            display: flex;

            flex-direction: column;

            gap: 3px;

            min-width: 0;

        }


        .moti-go-producto-pedido strong {

            font-size:
                15px;

        }


        .moti-go-producto-pedido span {

            font-size:
                13px;

            color:
                #777777;

        }


        .moti-go-producto-pedido b {

            white-space:
                nowrap;

        }


        .moti-go-resumen-pedido {

            padding:
                4px
                0;

        }


        .moti-go-resumen-pedido > div {

            display: flex;

            justify-content: space-between;

            padding:
                7px
                0;

            color:
                #555555;

        }


        .moti-go-total-pedido {

            margin-top:
                7px;

            padding-top:
                14px !important;

            border-top:
                1px solid
                #dddddd;

            color:
                #111111 !important;

            font-size:
                19px;

        }


        .moti-go-pago-pedido {

            display: flex;

            align-items: center;

            gap: 12px;

            margin-top:
                12px;

            padding:
                14px;

            border-radius:
                14px;

            background:
                #f4f7f5;

        }


        .moti-go-pago-pedido > span {

            font-size:
                28px;

        }


        .moti-go-pago-pedido div {

            display: flex;

            flex-direction: column;

            gap: 3px;

        }


        /* =============================================
           REFERENCIA DE ENTREGA
        ============================================== */

        .moti-go-referencia-entrega {
            margin-top: 14px;
            padding: 15px;
            border: 1px solid #e2e8f0;
            border-radius: 18px;
            background: #ffffff;
        }

        .moti-go-referencia-cabecera {
            display: flex;
            align-items: flex-start;
            gap: 10px;
        }

        .moti-go-referencia-cabecera > .material-symbols-outlined {
            flex: 0 0 auto;
            font-size: 22px;
            color: #16a34a;
        }

        .moti-go-referencia-cabecera strong {
            display: block;
            color: #0f172a;
            font-size: 14px;
        }

        .moti-go-referencia-cabecera span:not(.material-symbols-outlined) {
            display: block;
            margin-top: 2px;
            color: #64748b;
            font-size: 11px;
            line-height: 1.4;
        }

        #motiGoReferenciaEntrega {
            display: block;
            width: 100%;
            min-height: 68px;
            margin-top: 11px;
            padding: 11px 12px;
            box-sizing: border-box;
            resize: vertical;
            border: 1px solid #cbd5e1;
            border-radius: 13px;
            outline: none;
            background: #f8fafc;
            color: #0f172a;
            font: inherit;
            font-size: 13px;
            line-height: 1.45;
            transition: border-color .18s ease, box-shadow .18s ease, background .18s ease;
        }

        #motiGoReferenciaEntrega::placeholder {
            color: #94a3b8;
        }

        #motiGoReferenciaEntrega:focus {
            border-color: #16a34a;
            background: #ffffff;
            box-shadow: 0 0 0 3px rgba(22,163,74,.10);
        }

        .moti-go-referencia-ayuda {
            margin-top: 6px;
            color: #94a3b8;
            font-size: 10px;
            line-height: 1.4;
        }

        .moti-go-pago-pedido span {

            font-size:
                13px;

            color:
                #666666;

        }


        .moti-go-pedido-footer {

            padding:
                12px
                20px
                calc(
                    18px +
                    env(
                        safe-area-inset-bottom
                    )
                );

            border-top:
                1px solid
                #eeeeee;

            background:
                #ffffff;

        }


        #motiGoPedidoConfirmar {

            width:
                100%;

            min-height:
                52px;

            border:
                0;

            border-radius:
                14px;

            background:
                #111111;

            color:
                #ffffff;

            font-size:
                16px;

            font-weight:
                700;

            cursor:
                pointer;

        }


        #motiGoPedidoConfirmar:disabled {

            opacity:
                0.55;

            cursor:
                not-allowed;

        }


        @media (
            min-width: 700px
        ) {

            .moti-go-pedido-overlay {

                align-items:
                    center;

                padding:
                    20px;

            }


            .moti-go-pedido-panel {

                border-radius:
                    22px;

            }

        }

    `;


    document.head.appendChild(
        estilos
    );

}


// =====================================================
// GENERAR FOLIO DEL PEDIDO
// =====================================================

function generarFolioPedido() {

    const ahora =
        new Date();

    const fecha =
        ahora
            .toISOString()
            .slice(0, 10)
            .replaceAll("-", "");

    const hora =
        ahora
            .toTimeString()
            .slice(0, 8)
            .replaceAll(":", "");

    const aleatorio =
        Math.floor(
            100 +
            Math.random() *
            900
        );

    return `MG-${fecha}-${hora}-${aleatorio}`;

}


// =====================================================
// GENERAR CÓDIGO DE ENTREGA
// =====================================================

function generarCodigoEntrega() {

    return String(
        Math.floor(
            100000 +
            Math.random() *
            900000
        )
    );

}

// =====================================================
// OBTENER UBICACIÓN DE ENTREGA DEL CLIENTE
// =====================================================
//
// MOTI GO NO utiliza "destinoViaje".
//
// En MOTI GO, mientras el cliente no tenga direcciones
// guardadas, el pedido se entrega en su ubicación actual.
//
// La ubicación viene del perfil recibido desde
// dashboard-pasajero.js.
// =====================================================

function obtenerDestinoClienteMotiGo() {

    // =================================================
    // 1. DESTINO ELEGIDO POR EL CLIENTE
    // =================================================

    try {

        const guardado =
            sessionStorage.getItem("motiGoDestinoSeleccionado") ||
            localStorage.getItem("motiGoDestinoSeleccionado");

        if (guardado) {

            const seleccionado =
                JSON.parse(
                    guardado
                );

            const latitud =
                Number(
                    seleccionado?.latitud
                );

            const longitud =
                Number(
                    seleccionado?.longitud
                );

            if (
                Number.isFinite(latitud) &&
                Number.isFinite(longitud)
            ) {

                return {

                    latitud,

                    longitud,

                    localidad:
                        seleccionado.localidad ||
                        pedidoCliente?.localidad ||
                        pedidoCliente?.municipio ||
                        "",

                    referencia:
                        seleccionado.referencia ||
                        pedidoCliente?.referencia ||
                        "",

                    tipo:
                        seleccionado.tipo ||
                        "guardada",

                    nombre:
                        seleccionado.nombre ||
                        "Dirección de entrega",

                    direccionId:
                        seleccionado.direccionId ||
                        null

                };

            }

        }

    }
    catch (error) {

        console.warn(
            "⚠️ MOTI GO: no se pudo leer el destino seleccionado:",
            error
        );

    }


    // =================================================
    // 2. FALLBACK: UBICACIÓN ACTUAL DEL PERFIL
    // =================================================

    if (!pedidoCliente) {

        console.warn(
            "⚠️ MOTI GO: no se recibió el perfil del cliente."
        );

        return null;

    }

    const latitud =
        Number(
            pedidoCliente.latitud
        );

    const longitud =
        Number(
            pedidoCliente.longitud
        );

    if (
        !Number.isFinite(latitud) ||
        !Number.isFinite(longitud)
    ) {

        console.error(
            "❌ MOTI GO: el cliente no tiene coordenadas válidas:",
            pedidoCliente
        );

        return null;

    }

    return {

        latitud,

        longitud,

        localidad:
            pedidoCliente.localidad ||
            pedidoCliente.municipio ||
            "",

        referencia:
            pedidoCliente.referencia ||
            "",

        tipo: "actual",

        nombre: "Mi ubicación actual",

        direccionId: null

    };

}


/* =====================================================
   DESTINO DE ENTREGA — REVISIÓN DEL PEDIDO
===================================================== */



const estilosDestinoPedido = document.createElement("style");

estilosDestinoPedido.textContent = `
.moti-go-destino-entrega {
    margin: 14px 0;
    padding: 13px;
    border: 1px solid #bbf7d0;
    border-radius: 16px;
    background: #f0fdf4;
}

.moti-go-destino-entrega-cabecera {
    display: flex;
    align-items: flex-start;
    gap: 10px;
}

.moti-go-destino-entrega-icono {
    width: 38px;
    height: 38px;
    flex: 0 0 38px;
    display: grid;
    place-items: center;
    border-radius: 11px;
    background: #dcfce7;
    color: #15803d;
}

.moti-go-destino-entrega-icono .material-symbols-outlined {
    font-size: 20px;
}

.moti-go-destino-entrega-info {
    min-width: 0;
    flex: 1;
}

.moti-go-destino-entrega-info > span,
.moti-go-destino-entrega-info > strong,
.moti-go-destino-entrega-info > small {
    display: block;
}

.moti-go-destino-entrega-info > span {
    color: #15803d;
    font-size: 8px;
    font-weight: 700;
    letter-spacing: .1em;
}

.moti-go-destino-entrega-info > strong {
    margin-top: 2px;
    color: #14532d;
    font-size: 13px;
}

.moti-go-destino-entrega-info > small {
    margin-top: 2px;
    color: #4b6354;
    font-size: 9px;
}

.moti-go-destino-entrega-info > p {
    margin: 5px 0 0;
    color: #64748b;
    font-size: 9px;
    line-height: 1.4;
}

.moti-go-cambiar-destino {
    flex: 0 0 auto;
    padding: 7px 9px;
    border: 1px solid #bbf7d0;
    border-radius: 9px;
    background: #fff;
    color: #15803d;
    cursor: pointer;
    font: inherit;
    font-size: 9px;
    font-weight: 700;
}

`;

document.head.appendChild(
    estilosDestinoPedido
);
