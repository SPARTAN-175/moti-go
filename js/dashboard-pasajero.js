import { auth, db } from "./firebase-config.js"; 

import {
    calcularTarifaEntrega
} from "./motigo-comisiones.js";

import {
    doc,
    updateDoc,
    collection,
    getDocs,
    getDoc,
    query,
    where,
    documentId,
    onSnapshot,
    serverTimestamp,
    runTransaction
} from "https://www.gstatic.com/firebasejs/12.0.0/firebase-firestore.js";

import {
    onAuthStateChanged
} from "https://www.gstatic.com/firebasejs/12.0.0/firebase-auth.js";


// =====================================================
// MOTI GO
// DASHBOARD CLIENTE
// CATÁLOGO + CARRITO + GPS
// =====================================================


// =====================================================
// ESTADO GENERAL
// =====================================================

let userLat = null;
let userLng = null;

let productos = [];
let inventarios = [];
let cancelarEscuchaInventarios = null;

let categoriaActual = "todos";
let textoBusqueda = "";

let carrito = {};

let tiendasDisponibles = [];

let tiendaSeleccionada = null;

let tiendaSeleccionadaId = null;

let perfilCliente = null;

let destinoSeleccionadoMotiGo = null;

let pedidoActivoClienteId = null;
let listenerPedidoActivoCliente = null;

// =====================================================
// ELEMENTOS DEL DOM
// =====================================================

const productsContainer =
    document.getElementById("productsContainer");

const productsCount =
    document.getElementById("productsCount");

const productsTitle =
    document.getElementById("productsTitle");

const productsLabel =
    document.getElementById("productsLabel");

const emptyProducts =
    document.getElementById("emptyProducts");

const cartBar =
    document.getElementById("cartBar");

const cartItems =
    document.getElementById("cartItems");

const cartTotal =
    document.getElementById("cartTotal");

const menuCartBadge =
    document.getElementById("menuCartBadge");

const searchInput =
    document.getElementById("buscarProducto");

const searchClear =
    document.getElementById("btnClearSearch");

const locationText =
    document.getElementById("currentLocation");

// =====================================================
// SELECTOR DE TIENDA
// =====================================================

const storeSelectorSection =
    document.createElement("div");

storeSelectorSection.id =
    "motiStoreSelectorSection";

storeSelectorSection.className =
    "moti-store-selector";

storeSelectorSection.style.display =
    "none";


const storeSelectorLabel =
    document.createElement("div");

storeSelectorLabel.className =
    "moti-store-selector-label";

storeSelectorLabel.textContent =
    "Comprar en";


const storeSelector =
    document.createElement("select");

storeSelector.id =
    "motiStoreSelector";

storeSelector.className =
    "moti-store-selector-select";

storeSelector.setAttribute(
    "aria-label",
    "Seleccionar tienda"
);


storeSelectorSection.appendChild(
    storeSelectorLabel
);

storeSelectorSection.appendChild(
    storeSelector
);


// =====================================================
// INSERTAR SELECTOR ANTES DEL CATÁLOGO
// =====================================================

if (productsContainer) {

    productsContainer.parentNode.insertBefore(
        storeSelectorSection,
        productsContainer
    );

}


// =====================================================
// SELECTOR DE VIAJE
// =====================================================

const btnLocal =
    document.getElementById("btnLocal");

const btnEspecial =
    document.getElementById("btnEspecial");

const specialFields =
    document.getElementById("specialFields");

const fareAmount =
    document.getElementById("fareAmount");


if (btnLocal) {

    btnLocal.addEventListener("click", () => {

        btnLocal.classList.add("active");

        if (btnEspecial) {
            btnEspecial.classList.remove("active");
        }

        if (specialFields) {
            specialFields.style.display = "none";
        }

        if (fareAmount) {
            fareAmount.textContent = "$10";
        }

    });

}


if (btnEspecial) {

    btnEspecial.addEventListener("click", () => {

        btnEspecial.classList.add("active");

        if (btnLocal) {
            btnLocal.classList.remove("active");
        }

        if (specialFields) {
            specialFields.style.display = "block";
        }

        if (fareAmount) {
            fareAmount.textContent = "$30";
        }

    });

}


// =====================================================
// CARGAR CARRITO LOCAL
// =====================================================

function cargarCarrito() {

    try {

        const guardado =
            localStorage.getItem("motiCarrito");

        if (guardado) {

            carrito =
                JSON.parse(guardado);

        }

    }
    catch (error) {

        console.error(
            "Error cargando carrito:",
            error
        );

        carrito = {};

    }

}


// =====================================================
// GUARDAR CARRITO
// =====================================================

function guardarCarrito() {

    localStorage.setItem(
        "motiCarrito",
        JSON.stringify(carrito)
    );

}


// =====================================================
// CARGAR CONTEXTO DEL CLIENTE
// =====================================================

async function cargarContextoCliente() {

    const user =
        auth.currentUser;


    if (!user) {

        throw new Error(
            "No hay usuario autenticado."
        );

    }


    console.log(
        "👤 Usuario pasajero autenticado:",
        user.uid
    );


    const usuarioSnap =
        await getDoc(
            doc(
                db,
                "usuarios",
                user.uid
            )
        );


    if (!usuarioSnap.exists()) {

        throw new Error(
            "No existe el perfil del cliente."
        );

    }


    const usuario =
        usuarioSnap.data();

    perfilCliente =
    usuario;

    cargarDestinoSeleccionadoMotiGo();

    renderizarDestinoEntregaMotiGo();

    console.log(
        "👤 Perfil cliente:",
        usuario
    );


    return usuario;

}

// =====================================================
// DISTANCIA ENTRE DOS PUNTOS
// =====================================================

function calcularDistanciaKm(
    lat1,
    lon1,
    lat2,
    lon2
) {

    const R = 6371;

    const dLat =
        (
            Number(lat2) -
            Number(lat1)
        ) *
        Math.PI /
        180;

    const dLon =
        (
            Number(lon2) -
            Number(lon1)
        ) *
        Math.PI /
        180;


    const a =
        Math.sin(
            dLat / 2
        ) *
        Math.sin(
            dLat / 2
        ) +

        Math.cos(
            Number(lat1) *
            Math.PI /
            180
        ) *

        Math.cos(
            Number(lat2) *
            Math.PI /
            180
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


    return R * c;

}


// =====================================================
// CARGAR TIENDAS DISPONIBLES
// =====================================================
//
// Las tiendas se ordenan por distancia al cliente.
//
// IMPORTANTE:
// - No se excluyen tiendas lejanas.
// - La más cercana queda primero.
// - El cliente puede elegir cualquier tienda.
// - La distancia queda guardada en cada objeto.
//
// =====================================================

async function cargarTiendasDeLaZona(
    usuario
) {

    try {

        console.log(
            "🏪 MOTI GO: buscando tiendas disponibles..."
        );


        // =================================================
        // OBTENER TODAS LAS TIENDAS
        // =================================================

        const tiendasQuery =
            query(
                collection(
                    db,
                    "tiendas"
                )
            );


        const tiendasSnapshot =
            await getDocs(
                tiendasQuery
            );


        let tiendasEncontradas = [];


        tiendasSnapshot.forEach(
            docSnap => {

                const tienda = {

                    id:
                        docSnap.id,

                    ...docSnap.data()

                };


                // =========================================
                // SOLO TIENDAS ACTIVAS
                // =========================================

                if (
                    tienda.activa === false
                ) {

                    return;

                }


                tiendasEncontradas.push(
                    tienda
                );

            }
        );


        console.log(
            "🏪 MOTI GO: tiendas activas encontradas:",
            tiendasEncontradas.length
        );


        // =================================================
        // ¿TENEMOS UBICACIÓN DEL CLIENTE?
        // =================================================

        const latCliente =
            Number(
                userLat
            );


        const lngCliente =
            Number(
                userLng
            );


        // No convertir null a 0: Number(null) produce 0 y
        // provocaba distancias falsas desde las coordenadas 0,0.
        const ubicacionValida =
            userLat !== null &&
            userLat !== undefined &&
            userLng !== null &&
            userLng !== undefined &&
            Number.isFinite(latCliente) &&
            Number.isFinite(lngCliente) &&
            latCliente >= -90 &&
            latCliente <= 90 &&
            lngCliente >= -180 &&
            lngCliente <= 180;


        // =================================================
        // CALCULAR DISTANCIA
        // =================================================

        tiendasEncontradas =
            tiendasEncontradas.map(
                tienda => {

                    const latTienda =
                        Number(
                            tienda.latitud
                        );


                    const lngTienda =
                        Number(
                            tienda.longitud
                        );


                    const coordenadasValidas =
                        Number.isFinite(
                            latTienda
                        ) &&
                        Number.isFinite(
                            lngTienda
                        );


                    let distanciaKm =
                        null;


                    if (
                        ubicacionValida &&
                        coordenadasValidas
                    ) {

                        distanciaKm =
                            calcularDistanciaKm(
                                latCliente,
                                lngCliente,
                                latTienda,
                                lngTienda
                            );

                    }


                    return {

                        ...tienda,

                        distanciaClienteKm:
                            distanciaKm

                    };

                }
            );



