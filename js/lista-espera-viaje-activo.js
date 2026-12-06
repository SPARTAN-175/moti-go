// Lista de espera visible durante un viaje activo.
// Solo informa oportunidades cercanas; no permite aceptarlas hasta terminar el viaje.
import { auth, db, rtdb } from "./firebase-config.js";
import { onAuthStateChanged } from "https://www.gstatic.com/firebasejs/12.0.0/firebase-auth.js";
import { collection, doc, getDoc, onSnapshot, query, where } from "https://www.gstatic.com/firebasejs/12.0.0/firebase-firestore.js";
import { ref as rtdbRef, onValue } from "https://www.gstatic.com/firebasejs/12.0.0/firebase-database.js";

let detenerLista = null;
let detenerGPS = null;
let contenedor = null;
let gpsActual = null;
let solicitudesActuales = [];

function distanciaMetros(lat1, lon1, lat2, lon2) {
  if (![lat1, lon1, lat2, lon2].every(Number.isFinite)) return NaN;
  const rad = n => n * Math.PI / 180;
  const dLat = rad(lat2 - lat1), dLon = rad(lon2 - lon1);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(rad(lat1)) * Math.cos(rad(lat2)) * Math.sin(dLon / 2) ** 2;
  return 6371000 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function crearPanel() {
  if (contenedor) return contenedor;
  contenedor = document.createElement("aside");
  contenedor.id = "motiListaEsperaDuranteViaje";
  contenedor.style.cssText = "position:fixed;z-index:9998;right:12px;top:12px;width:min(340px,calc(100vw - 24px));max-height:34vh;overflow:auto;background:#10243b;color:#fff;border:1px solid #45617d;border-radius:14px;padding:12px 14px;box-shadow:0 8px 28px #0005;font:14px/1.4 system-ui,sans-serif";
  const titulo = document.createElement("strong");
  titulo.textContent = "Mandaditos cercanos en espera";
  titulo.style.cssText = "display:block;font-size:14px;margin-bottom:5px";
  const estado = document.createElement("div");
  estado.dataset.rol = "estado";
  estado.textContent = "Consultando solicitudes disponibles…";
  const lista = document.createElement("div");
  lista.dataset.rol = "lista";
  contenedor.append(titulo, estado, lista);
  document.body.appendChild(contenedor);
  return contenedor;
}

function pintar(solicitudes) {
  const panel = crearPanel();
  const estado = panel.querySelector('[data-rol="estado"]');
  const lista = panel.querySelector('[data-rol="lista"]');
  lista.replaceChildren();
  if (!solicitudes.length) {
    estado.textContent = "No hay solicitudes cercanas por ahora.";
    return;
  }
  estado.textContent = `${solicitudes.length} solicitud(es) cercana(s).`;
  for (const item of solicitudes) {
    const fila = document.createElement("div");
    fila.style.cssText = "border-top:1px solid #45617d;padding:8px 0 2px;margin-top:7px";
    const lugar = document.createElement("div");
    lugar.textContent = item.localidadRecogida || "Punto de recogida cercano";
    lugar.style.fontWeight = "600";
    const detalle = document.createElement("small");
    detalle.textContent = `${Number(item.distanciaKm || 0).toFixed(1)} km · Ganancia estimada $${Number(item.gananciaRepartidor || 0).toFixed(2)}`;
    const aviso = document.createElement("div");
    aviso.textContent = "Podrás revisarla y aceptarla cuando termines tu viaje.";
    aviso.style.cssText = "font-size:12px;color:#c9d7e7;margin-top:3px";
    fila.append(lugar, detalle, aviso);
    lista.appendChild(fila);
  }
}

function actualizarCercanas() {
  if (!gpsActual) return;
  const cercanas = solicitudesActuales.filter(item => {
    const punto = item.puntoRecogida || {};
    const distancia = distanciaMetros(Number(gpsActual.latitud), Number(gpsActual.longitud), Number(punto.latitud), Number(punto.longitud));
    return Number.isFinite(distancia) && distancia <= 5000;
  });
  pintar(cercanas);
}

onAuthStateChanged(auth, async user => {
  if (detenerLista) { detenerLista(); detenerLista = null; }
  if (detenerGPS) { detenerGPS(); detenerGPS = null; }
  gpsActual = null;
  solicitudesActuales = [];
  if (!user) { contenedor?.remove(); contenedor = null; return; }
  try {
    const perfilSnap = await getDoc(doc(db, "usuarios", user.uid));
    if (!perfilSnap.exists()) return;
    const perfil = perfilSnap.data();
    if (perfil.tipo !== "repartidor" || perfil.verificado !== true || !perfil.viajeActivo) return;
    const gpsRef = rtdbRef(rtdb, `ubicacionesRepartidores/${user.uid}`);
    detenerGPS = onValue(gpsRef, snapshot => {
      const gps = snapshot.val();
      gpsActual = gps?.activo === true ? gps : null;
      if (gpsActual) actualizarCercanas();
      else pintar([]);
    }, error => console.error("MOTI GO: error leyendo GPS durante viaje", error));
    const listaQuery = query(collection(db, "listaEsperaMandaditos"), where("estado", "==", "disponible"));
    crearPanel();
    detenerLista = onSnapshot(listaQuery, snapshot => {
      solicitudesActuales = snapshot.docs.map(docSnap => docSnap.data());
      actualizarCercanas();
    }, error => {
      console.error("MOTI GO: no se pudo consultar la lista de espera durante el viaje", error);
      const panel = crearPanel();
      panel.querySelector('[data-rol="estado"]').textContent = "No se pudieron consultar las solicitudes.";
    });
  } catch (error) {
    console.error("MOTI GO: error iniciando vista de lista de espera durante viaje", error);
  }
});

window.addEventListener("pagehide", () => {
  if (detenerLista) detenerLista();
  if (detenerGPS) detenerGPS();
});
