import { initializeApp } from 'firebase-admin/app';
import { getFirestore, FieldValue, Timestamp } from 'firebase-admin/firestore';
import { onCall, onRequest, HttpsError } from 'firebase-functions/v2/https';
import { onDocumentWritten, onDocumentCreated } from 'firebase-functions/v2/firestore';
import { defineSecret } from 'firebase-functions/params';
import { onSchedule } from 'firebase-functions/v2/scheduler';
import { getMessaging } from 'firebase-admin/messaging';
import { getDatabase } from 'firebase-admin/database';
import crypto from 'node:crypto';

initializeApp();
const db = getFirestore();
const MP_CLIENT_ID = defineSecret('MARKETPLACE_MP_CLIENT_ID');
const MP_CLIENT_SECRET = defineSecret('MARKETPLACE_MP_CLIENT_SECRET');
const REGION = 'us-central1';
const baseUrl = () => (process.env.MARKETPLACE_BASE_URL || '').replace(/\/$/, '');
const redirectUri = () => (process.env.MARKETPLACE_OAUTH_REDIRECT_URI || '').trim().replace(/\/+$/, '');
const split1NEnabled = () => process.env.MP_SPLIT_1N_ENABLED === 'true';
const testMode = () => process.env.MP_TEST_MODE !== 'false';

// Diagnóstico seguro: nunca registra tokens, secretos, códigos OAuth ni datos de tarjeta.
function mpDiagnosticError(payload) {
  const causes = Array.isArray(payload?.cause)
    ? payload.cause.map(c => ({
        code: c?.code ?? null,
        description: c?.description ?? null
      }))
    : [];
  return {
    error: payload?.error ?? null,
    message: payload?.message ?? null,
    status: payload?.status ?? null,
    causes
  };
}
const money = n => Math.round((Number(n) + Number.EPSILON) * 100) / 100;
const addDays = (date, days) => { const d = new Date(date); d.setDate(d.getDate() + days); d.setHours(12,0,0,0); return d; };
const folio = () => `MP-${Date.now().toString().slice(-8)}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`;
const haversine = (a,b) => { if(!Number.isFinite(a?.latitud)||!Number.isFinite(a?.longitud)||!Number.isFinite(b?.latitud)||!Number.isFinite(b?.longitud))return null;const rad=x=>x*Math.PI/180;const dLat=rad(b.latitud-a.latitud),dLon=rad(b.longitud-a.longitud);const x=Math.sin(dLat/2)**2+Math.cos(rad(a.latitud))*Math.cos(rad(b.latitud))*Math.sin(dLon/2)**2;return 6371*2*Math.atan2(Math.sqrt(x),Math.sqrt(1-x)); };
function hasNumber(value){return value!==null&&value!==undefined&&value!==''&&Number.isFinite(Number(value));}
function routeMetrics(stops,config,type){const coords=stops.map(s=>({latitud:s.latitud??null,longitud:s.longitud??null}));let betweenKm=0,betweenValid=coords.length>1&&coords.every(c=>hasNumber(c.latitud)&&hasNumber(c.longitud));if(betweenValid){for(let i=1;i<coords.length;i++){const d=haversine(coords[i-1],coords[i]);if(d===null){betweenValid=false;break;}betweenKm+=d;}}const warehouse={latitud:config.almacenLat??null,longitud:config.almacenLng??null};const warehouseValid=hasNumber(warehouse.latitud)&&hasNumber(warehouse.longitud);const allStopsHaveCoords=coords.every(c=>hasNumber(c.latitud)&&hasNumber(c.longitud));let totalKm=null;if(warehouseValid&&allStopsHaveCoords&&coords.length){let total=haversine(warehouse,coords[0]);for(let i=1;i<coords.length;i++)total+=haversine(coords[i-1],coords[i]);total+=haversine(coords[coords.length-1],warehouse);if(Number.isFinite(total))totalKm=money(total);}const speed=hasNumber(config.velocidadPromedioKmH)?Number(config.velocidadPromedioKmH):null;const stopMinutes=hasNumber(config.minutosPorParada)?Number(config.minutosPorParada):null;const duration=totalKm!==null&&speed>0&&stopMinutes!==null?Math.round(totalKm/speed*60+stops.length*stopMinutes):null;const kmRate=hasNumber(type==='recoleccion'?config.costoKmRecoleccion:config.costoKmEntrega)?Number(type==='recoleccion'?config.costoKmRecoleccion:config.costoKmEntrega):null;const hourRate=hasNumber(config.costoHoraRepartidor)?Number(config.costoHoraRepartidor):null;const kmCost=totalKm!==null&&kmRate!==null?money(totalKm*kmRate):null;const totalCost=kmCost!==null&&duration!==null&&hourRate!==null?money(kmCost+duration/60*hourRate):null;return {distanciaKmEstimada:totalKm,distanciaEntreParadasKm:betweenValid?money(betweenKm):null,duracionMinEstimada:duration,costoKilometrajeEstimado:kmCost,costoOperativoEstimado:totalCost,distanciaMetodo:totalKm!==null?'estimación en línea recta desde y hasta el almacén; confirmar carretera real':'total pendiente: configura coordenadas del almacén y de todas las paradas; distancia entre paradas es solo parcial'};}
function requireAuth(request){if(!request.auth)throw new HttpsError('unauthenticated','Inicia sesión para continuar.');return request.auth.uid;}
async function requireRole(uid, roles){const snap=await db.doc(`marketplaceRoles/${uid}`).get();const d=snap.data();if(snap.exists&&d?.activo===true&&roles.includes(d.rol))return d;if(roles.includes('admin')){const mainAdmin=await db.doc(`usuarios/${uid}`).get();if(mainAdmin.exists&&mainAdmin.data()?.tipo==='admin')return {rol:'admin',activo:true,origen:'usuarios'};}throw new HttpsError('permission-denied','No tienes permisos para esta operación de Marketplace.');}
async function addNotification(uid,title,message,extra={}){if(!uid)return;await db.collection('marketplaceNotificaciones').add({usuarioId:uid,titulo:title,mensaje:message,leida:false,mostrarNavegador:true,creadoEn:FieldValue.serverTimestamp(),...extra});try{const devices=await db.collection('marketplaceDispositivos').where('usuarioId','==',uid).get();const tokens=devices.docs.map(d=>({id:d.id,token:d.data().token})).filter(x=>x.token);if(tokens.length){const result=await getMessaging().sendEachForMulticast({tokens:tokens.map(x=>x.token),notification:{title,body:message},data:Object.fromEntries(Object.entries(extra).filter(([k,v])=>typeof v==='string').map(([k,v])=>[k,v])),webpush:{notification:{icon:baseUrl()?`${baseUrl()}/../assets/branding/icon-192.png`:undefined,badge:baseUrl()?`${baseUrl()}/../assets/branding/icon-192.png`:undefined}}});const remove=[];result.responses.forEach((r,i)=>{if(!r.success&&['messaging/registration-token-not-registered','messaging/invalid-registration-token'].includes(r.error?.code))remove.push(db.doc(`marketplaceDispositivos/${tokens[i].id}`));});if(remove.length){const batch=db.batch();remove.forEach(ref=>batch.delete(ref));await batch.commit();}}}catch(e){console.warn('No se pudo enviar push Marketplace:',e.message||e);}}
async function addOrderNotification(uid,pedidoId,title,message,estado){if(!uid||!pedidoId)return;const ref=db.doc(`marketplaceNotificaciones/pedido_${uid}_${pedidoId}`);await ref.set({usuarioId:uid,pedidoId,titulo:title,mensaje:message,estado,leida:false,mostrarNavegador:true,creadoEn:FieldValue.serverTimestamp(),actualizadoEn:FieldValue.serverTimestamp()},{merge:true});try{const devices=await db.collection('marketplaceDispositivos').where('usuarioId','==',uid).get();const tokens=devices.docs.map(d=>d.data().token).filter(Boolean);if(tokens.length)await getMessaging().sendEachForMulticast({tokens,notification:{title,body:message},data:{pedidoId,estado},webpush:{notification:{icon:baseUrl()?`${baseUrl()}/../assets/branding/icon-192.png`:undefined}}});}catch(e){console.warn('No se pudo enviar push de pedido Marketplace:',e.message||e);}}
async function sellerToken(sellerId){const ref=db.doc(`marketplaceMPConnections/${sellerId}`);const snap=await ref.get();if(!snap.exists)throw new HttpsError('failed-precondition',`El vendedor ${sellerId} todavía no vinculó Mercado Pago.`);let c=snap.data();if(!c.accessToken)throw new HttpsError('failed-precondition','La conexión de Mercado Pago del vendedor no tiene token de acceso.');if(c.expiresAt && c.expiresAt.toDate().getTime()<Date.now()+60000){if(!c.refreshToken)throw new HttpsError('failed-precondition','La autorización de Mercado Pago expiró. El vendedor debe volver a vincular su cuenta.');const resp=await fetch('https://api.mercadopago.com/oauth/token',{method:'POST',headers:{'content-type':'application/json'},body:new URLSearchParams({client_id:MP_CLIENT_ID.value(),client_secret:MP_CLIENT_SECRET.value(),grant_type:'refresh_token',refresh_token:c.refreshToken})});const json=await resp.json();if(!resp.ok)throw new HttpsError('failed-precondition','No se pudo renovar la conexión de Mercado Pago del vendedor.');c={...c,accessToken:json.access_token,refreshToken:json.refresh_token||c.refreshToken,expiresAt:Timestamp.fromMillis(Date.now()+Number(json.expires_in||15552000)*1000),actualizadoEn:FieldValue.serverTimestamp()};await ref.set(c,{merge:true});}return c;}

// Libera una reserva de Marketplace una sola vez. El carrito nunca modifica inventario;
// esta rutina solo se ejecuta cuando el pedido sigue pendiente y el servidor confirma el fallo/expiración.
async function liberarReservaMarketplace(orderRef, pagoEstado='expirado', motivo='La reserva del checkout fue liberada.') {
  return db.runTransaction(async tx => {
    const orderSnap = await tx.get(orderRef);
    if (!orderSnap.exists) return {liberada:false, motivo:'pedido_no_encontrado'};
    const order = orderSnap.data();
    if (order.pagoEstado === 'aprobado' || order.reservaLiberadaEn || order.reservaActiva === false) {
      return {liberada:false, motivo:'pedido_ya_procesado'};
    }
    const items = Array.isArray(order.items) ? order.items : [];
    const rows = items.map(item => ({item, ref:db.doc(`marketplaceProductos/${item.productoId}`)}));
    const snaps = [];
    for (const row of rows) snaps.push(await tx.get(row.ref));
    rows.forEach((row, i) => {
      const productSnap = snaps[i];
      if (!productSnap.exists) return;
      const current = Math.max(0, Number(productSnap.data().reservado || 0));
      const quantity = Math.max(0, Number(row.item.cantidad || 0));
      tx.update(row.ref, {reservado:Math.max(0, current - quantity), actualizadoEn:FieldValue.serverTimestamp()});
    });
    tx.update(orderRef, {estado:'cancelado', pagoEstado, reservaActiva:false, reservaLiberadaEn:FieldValue.serverTimestamp(), reservaLiberadaMotivo:motivo, actualizadoEn:FieldValue.serverTimestamp()});
    return {liberada:true, motivo:'reserva_liberada'};
  });
}

async function getOperationConfig(){const snap=await db.doc('marketplaceConfig/operacion').get();if(!snap.exists||snap.data()?.configurado!==true)throw new HttpsError('failed-precondition','El administrador debe configurar primero cobertura y tarifas de entrega en Operación Marketplace.');return snap.data();}
function deliveryWindow(config,zone,municipality=''){const minDays=Math.max(1,Number(config.plazoMinDias)||1);const normalized=String(zone||'').trim().toLowerCase();const normalizedMunicipality=String(municipality||'').trim().toLowerCase();const coverage=(config.zonasCobertura||[]).find(z=>String(z.localidad||z.nombre||'').trim().toLowerCase()===normalized&&z.activa!==false&&(!normalizedMunicipality||String(z.municipio||'Ostuacán').trim().toLowerCase()===normalizedMunicipality));const extended=(config.zonasExtendidas||[]).map(z=>String(z).trim().toLowerCase());const isRemote=coverage?.tipo==='comunidad'||extended.includes(normalized)||normalized.includes('comunidad')||normalized.includes('alejada')||normalized.includes('rural');const fallback=isRemote?Number(config.plazoMaxDiasComunidad)||4:Number(config.plazoMaxDiasCabecera)||3;const maxDays=Math.max(minDays,Number(coverage?.plazoMaxDias)||fallback);const now=new Date();return {desde:addDays(now,minDays),hasta:addDays(now,maxDays)};}
function requireHttpsUrl(url){try{const u=new URL(url);if(u.protocol!=='https:')throw new Error();return u.toString();}catch{throw new HttpsError('failed-precondition','Configura MARKETPLACE_BASE_URL con una URL HTTPS válida.');}}

// Checkout seguro: los precios y existencias se leen de Firestore en el servidor. Nunca se acepta el total enviado por el navegador.
async function crearPedidoVendedorMarketplace({uid,email,input,group,sellerIndex,sessionId,deliveryFee,commissionPct,config,matchedCoverage,base,win,pedidoId=null}) {
  const sellerId=group.sellerId;
  const connection=await sellerToken(sellerId);
  const subtotal=money(group.items.reduce((sum,item)=>sum+item.precioSnapshot*item.cantidad,0));
  const commission=money(subtotal*commissionPct/100);
  // El envío se cobra una sola vez, en el primer pedido de la sesión.
  const shipping=sellerIndex===0?deliveryFee:0;
  const platformFee=money(commission+shipping);
  const total=money(subtotal+shipping);
  if(total<=0||platformFee>=total)throw new HttpsError('failed-precondition','El importe o la comisión de una tienda no es válido.');
  const orderRef=pedidoId?db.doc(`marketplacePedidos/${pedidoId}`):db.collection('marketplacePedidos').doc();
  const orderFolio=folio();
  const code=String(crypto.randomInt(1000,10000));
  const backBase=`${base}/index.html?vista=pedidos&pedido=${encodeURIComponent(orderRef.id)}&sesion=${encodeURIComponent(sessionId)}`;
  const orderPayload={
    type:'online',total_amount:total.toFixed(2),external_reference:orderRef.id,
    processing_mode:'manual',capture_mode:'automatic_async',marketplace_fee:platformFee.toFixed(2),
    expiration_time:'PT30M',payer:email?{email:String(email)}:undefined,
    items:[...group.items.map(i=>({title:i.nombre,quantity:i.cantidad,unit_price:i.precioSnapshot.toFixed(2)})),...(shipping>0?[{title:'Servicio de entrega MOTI GO',quantity:1,unit_price:shipping.toFixed(2)}]:[])],
    config:{redirect:{success:`${backBase}&status=success`,failure:`${backBase}&status=failure`,pending:`${backBase}&status=pending`}}
  };
  const idem=crypto.createHash('sha256').update(`${sessionId}:${sellerIndex}:${sellerId}`).digest('hex');
  const idempotencyKey=`${idem.slice(0,8)}-${idem.slice(8,12)}-4${idem.slice(13,16)}-a${idem.slice(17,20)}-${idem.slice(20,32)}`;
  const response=await fetch('https://api.mercadopago.com/v1/orders',{method:'POST',headers:{Authorization:`Bearer ${connection.accessToken}`,'Content-Type':'application/json','X-Idempotency-Key':idempotencyKey},body:JSON.stringify(orderPayload)});
  const textBody=await response.text();let mpOrder={};try{mpOrder=textBody?JSON.parse(textBody):{};}catch{mpOrder={};}
  if(!response.ok||!mpOrder.id||!mpOrder.checkout_url){const d=mpDiagnosticError(mpOrder);throw new Error(`Mercado Pago no pudo crear el checkout de ${group.sellerName||'una tienda'}: ${d.message||d.error||`HTTP ${response.status}`}`);}
  const order={
    folio:orderFolio,checkoutSessionId:sessionId,checkoutSellerIndex:sellerIndex,clienteId:uid,clienteEmail:email||'',
    nombreRecibe:String(input.nombreRecibe).trim(),telefono:String(input.telefono).trim(),
    direccion:input.modoEntrega==='domicilio'?String(input.direccion||'').trim():'ALMACEN CENTRAL MOTI GO',
    referencias:String(input.referencias||'').trim(),zona:input.modoEntrega==='almacen'?'Almacén central':String(input.zona).trim(),
    codigoPostal:input.modoEntrega==='domicilio'?String(input.codigoPostal||'').trim():'',
    municipio:input.modoEntrega==='almacen'?'Ostuacán':(matchedCoverage?.municipio||String(input.municipio||'Ostuacán').trim()),
    estadoMunicipio:'Chiapas',modoEntrega:input.modoEntrega,notas:String(input.notas||'').trim(),
    destinoLat:Number.isFinite(Number(input.destinoLat))&&input.destinoLat!==null?Number(input.destinoLat):null,
    destinoLng:Number.isFinite(Number(input.destinoLng))&&input.destinoLng!==null?Number(input.destinoLng):null,
    items:group.items,productoIds:group.items.map(i=>i.productoId),vendedorIds:[sellerId],vendedorId:sellerId,
    vendedorNombre:group.sellerName,subtotal,costoEntrega:shipping,comisionMarketplace:commission,total,
    pagoEstado:'pendiente',reservaActiva:true,metodoPago:'mercado_pago',mpOrderId:mpOrder.id,
    mpCheckoutUrl:mpOrder.checkout_url,mpOrderStatus:mpOrder.status||'created',estado:'pendiente_pago',codigoEntrega:code,
    fechaEstimadaDesde:Timestamp.fromDate(win.desde),fechaEstimadaHasta:Timestamp.fromDate(win.hasta),
    fechaPreferida:String(input.fechaPreferida||''),creadoEn:FieldValue.serverTimestamp(),actualizadoEn:FieldValue.serverTimestamp(),versionModelo:2
  };
  await orderRef.set(order);
  return {pedidoId:orderRef.id,folio:orderFolio,checkoutUrl:mpOrder.checkout_url,total,sellerId,sellerName:group.sellerName,mpOrderId:mpOrder.id};
}

export const marketplaceCrearCheckout = onCall({region:REGION,secrets:[MP_CLIENT_ID,MP_CLIENT_SECRET]},async request=>{
  const uid=requireAuth(request),input=request.data||{},items=Array.isArray(input.items)?input.items:[];
  if(!items.length||items.length>50)throw new HttpsError('invalid-argument','El carrito está vacío o contiene demasiados artículos.');
  if(!['domicilio','almacen'].includes(input.modoEntrega))throw new HttpsError('invalid-argument','Modalidad de entrega inválida.');
  if(!String(input.nombreRecibe||'').trim()||!String(input.telefono||'').trim()||!String(input.zona||'').trim())throw new HttpsError('invalid-argument','Faltan datos del comprador.');
  if(input.modoEntrega==='domicilio'&&!String(input.direccion||'').trim())throw new HttpsError('invalid-argument','Falta la dirección de entrega.');
  const config=await getOperationConfig(),base=requireHttpsUrl(baseUrl());let matchedCoverage=null;
  if(input.modoEntrega==='domicilio'){
    const zoneName=String(input.zona||'').trim().toLowerCase(),postal=String(input.codigoPostal||'').trim(),municipality=String(input.municipio||'').trim().toLowerCase();
    const structured=Array.isArray(config.zonasCobertura)&&config.zonasCobertura.length?config.zonasCobertura.filter(z=>z.activa!==false):null;
    if(structured){matchedCoverage=structured.find(z=>String(z.localidad||z.nombre||'').trim().toLowerCase()===zoneName&&String(z.codigoPostal||'').trim()===postal&&(!municipality||String(z.municipio||'Ostuacán').trim().toLowerCase()===municipality));if(!matchedCoverage)throw new HttpsError('failed-precondition','El municipio, localidad y código postal no coinciden con una zona autorizada.');}
    else{const allowed=(config.zonasPermitidas||[]).map(z=>String(z).trim().toLowerCase());if(!allowed.length||!allowed.includes(zoneName))throw new HttpsError('failed-precondition','La zona de entrega no está habilitada.');}
  }
  const grouped=new Map(),normalized=[],seen=new Set();
  for(const row of items){
    const id=String(row.productoId||''),qty=Number(row.cantidad);
    if(!id||!Number.isInteger(qty)||qty<1||qty>100||seen.has(id))throw new HttpsError('invalid-argument','Producto o cantidad inválida; no repitas productos.');seen.add(id);
    const snap=await db.doc(`marketplaceProductos/${id}`).get();if(!snap.exists)throw new HttpsError('not-found','Uno de los productos ya no existe.');
    const p=snap.data(),sellerId=p.vendedorId||p.propietarioId;
    if(p.activo!==true)throw new HttpsError('failed-precondition',`El producto ${p.nombre} ya no está disponible.`);
    if(Number(p.stock??p.existencia??0)-Number(p.reservado||0)<qty)throw new HttpsError('failed-precondition',`No hay existencia suficiente de ${p.nombre}.`);
    if(!sellerId||sellerId===uid)throw new HttpsError('failed-precondition','No puedes comprar tu propio producto.');
    const item={productoId:id,nombre:String(p.nombre),categoria:String(p.categoria||'otros'),precioSnapshot:money(p.precio),cantidad:qty,imagenes:Array.isArray(p.imagenes)?p.imagenes.slice(0,8):[p.imagenUrl].filter(Boolean),vendedorId:sellerId,vendedorNombre:String(p.vendedorNombre||p.tiendaNombre||'Vendedor local')};
    normalized.push(item);if(!grouped.has(sellerId))grouped.set(sellerId,[]);grouped.get(sellerId).push(item);
  }
  const sellers=[...grouped.keys()];
  const profiles=await Promise.all(sellers.map(id=>db.doc(`marketplacePerfiles/${id}`).get()));
  const groups=sellers.map((sellerId,i)=>{const profile=profiles[i].data()||{};if(!profiles[i].exists||profile.activo!==true||profile.verificadoAdmin!==true||profile.estadoVendedor!=='aprobado')throw new HttpsError('failed-precondition','Una tienda no está aprobada y verificada por el administrador de Marketplace.');return {sellerId,sellerName:String(profile.tiendaNombre||profile.nombre||grouped.get(sellerId)[0].vendedorNombre),items:grouped.get(sellerId)};});
  // Verificar todas las cuentas antes de reservar o crear pedidos.
  for(const g of groups)await sellerToken(g.sellerId);
  const feeByZone=config.tarifasPorZona&&typeof config.tarifasPorZona==='object'?Number(config.tarifasPorZona[`${String(input.municipio||matchedCoverage?.municipio||'').trim()}::${String(input.zona).trim()}`]??config.tarifasPorZona[String(input.zona).trim()]):NaN;
  const deliveryFee=input.modoEntrega==='almacen'?0:(Number.isFinite(feeByZone)?feeByZone:Number(config.tarifaEntregaBase));
  if(input.modoEntrega==='domicilio'&&(!Number.isFinite(deliveryFee)||deliveryFee<0))throw new HttpsError('failed-precondition','No hay tarifa de entrega configurada para esa zona.');
  const commissionPct=Number(config.comisionMarketplacePct);if(!Number.isFinite(commissionPct)||commissionPct<0||commissionPct>50)throw new HttpsError('failed-precondition','Configura una comisión válida (0–50%).');
  const effectiveZone=input.modoEntrega==='almacen'?'Almacén central':String(input.zona).trim(),effectiveMunicipality=input.modoEntrega==='almacen'?'':String(matchedCoverage?.municipio||input.municipio||'').trim();
  const win=deliveryWindow(config,effectiveZone,effectiveMunicipality);
  if(input.fechaPreferida){const preferred=new Date(`${input.fechaPreferida}T12:00:00`);if(Number.isNaN(preferred.getTime())||preferred<win.desde||preferred>win.hasta)throw new HttpsError('invalid-argument','La fecha preferida está fuera del periodo permitido.');}
  const sessionRef=db.collection('marketplaceCheckoutSessions').doc(),sessionId=sessionRef.id;
  // Reservar todos los artículos juntos para evitar sobreventa entre cobros consecutivos.
  await db.runTransaction(async tx=>{const refs=normalized.map(i=>db.doc(`marketplaceProductos/${i.productoId}`)),snaps=[];for(const ref of refs)snaps.push(await tx.get(ref));snaps.forEach((snap,i)=>{if(!snap.exists||snap.data().activo!==true||Number(snap.data().stock??snap.data().existencia??0)-Number(snap.data().reservado||0)<normalized[i].cantidad)throw new HttpsError('aborted',`La existencia de ${normalized[i].nombre} cambió. Actualiza el carrito.`);});snaps.forEach((snap,i)=>tx.update(refs[i],{reservado:FieldValue.increment(normalized[i].cantidad)}));});
  const {items:ignoredItems,...safeInput}=input;
  const session={clienteId:uid,estado:'en_pago',groups, input:safeInput,deliveryFee,commissionPct,matchedCoverage:matchedCoverage?{municipio:matchedCoverage.municipio}:null,fechaEstimadaDesde:Timestamp.fromDate(win.desde),fechaEstimadaHasta:Timestamp.fromDate(win.hasta),currentIndex:0,pedidoIds:[],creadoEn:FieldValue.serverTimestamp(),actualizadoEn:FieldValue.serverTimestamp(),expiraEn:Timestamp.fromMillis(Date.now()+30*60*1000)};
  try{
    await sessionRef.set(session);
    const first=await crearPedidoVendedorMarketplace({uid,email:request.auth.token.email,input,group:groups[0],sellerIndex:0,sessionId,deliveryFee,commissionPct,config,matchedCoverage,base,win});
    await sessionRef.update({pedidoIds:[first.pedidoId],primerPedidoId:first.pedidoId,actualizadoEn:FieldValue.serverTimestamp()});
    return {...first,sessionId,totalTiendas:groups.length,tiendaActual:1,tiendas:groups.length,fechaEstimadaDesde:win.desde.toISOString(),fechaEstimadaHasta:win.hasta.toISOString()};
  }catch(err){
    await db.runTransaction(async tx=>{const refs=normalized.map(i=>db.doc(`marketplaceProductos/${i.productoId}`)),snaps=[];for(const ref of refs)snaps.push(await tx.get(ref));snaps.forEach((snap,i)=>{if(snap.exists)tx.update(refs[i],{reservado:Math.max(0,Number(snap.data().reservado||0)-normalized[i].cantidad),actualizadoEn:FieldValue.serverTimestamp()});});});
    await sessionRef.set({estado:'fallido',error:String(err?.message||err),actualizadoEn:FieldValue.serverTimestamp()},{merge:true});
    throw new HttpsError('failed-precondition',`No se pudo iniciar el pago: ${err.message||'error inesperado'}`);
  }
});

// Devuelve el checkout de la siguiente tienda solo después de confirmar en Firestore
// que el pedido anterior quedó aprobado por webhook/consulta server-to-server.
export const marketplaceContinuarCheckout = onCall({region:REGION,secrets:[MP_CLIENT_ID,MP_CLIENT_SECRET]},async request=>{
  const uid=requireAuth(request),sessionId=String(request.data?.sessionId||'');if(!sessionId)throw new HttpsError('invalid-argument','Falta la sesión de compra.');
  const sessionRef=db.doc(`marketplaceCheckoutSessions/${sessionId}`),snap=await sessionRef.get();if(!snap.exists||snap.data().clienteId!==uid)throw new HttpsError('not-found','No se encontró la sesión de compra.');
  const session=snap.data();let ids=[...(session.pedidoIds||[])];if(!ids.length)throw new HttpsError('failed-precondition','La sesión todavía no tiene un pedido registrado.');
  const lastRef=db.doc(`marketplacePedidos/${ids[ids.length-1]}`),lastSnap=await lastRef.get();if(!lastSnap.exists)throw new HttpsError('not-found','No se encontró el pedido anterior.');
  if(lastSnap.data().pagoEstado!=='aprobado')return {completed:false,waiting:true,message:'El pago anterior todavía no está confirmado. No se iniciará otro cobro.'};
  const nextIndex=ids.length;if(nextIndex>=session.groups.length){await sessionRef.update({estado:'completada',actualizadoEn:FieldValue.serverTimestamp()});return {completed:true,totalTiendas:session.groups.length};}
  // Bloqueo transaccional para evitar dos checkouts simultáneos al reintentar.
  const lockRef=db.doc(`marketplaceCheckoutLocks/${sessionId}`);const lock=await db.runTransaction(async tx=>{const l=await tx.get(lockRef);if(l.exists&&l.data().index===nextIndex){if(l.data().pedidoId)return l.data();const created=l.data().creadoEn?.toDate?.().getTime?.()||0;if(l.data().estado==='creando'&&Date.now()-created<120000)return {busy:true};}tx.set(lockRef,{index:nextIndex,estado:'creando',creadoEn:FieldValue.serverTimestamp(),pedidoId:null},{merge:true});return {started:true};});
  if(lock?.pedidoId){const p=await db.doc(`marketplacePedidos/${lock.pedidoId}`).get();if(p.exists){if(!ids.includes(p.id)){ids.push(p.id);await sessionRef.update({pedidoIds:ids,currentIndex:nextIndex,actualizadoEn:FieldValue.serverTimestamp()});}return {completed:false,pedidoId:p.id,folio:p.data().folio,checkoutUrl:p.data().mpCheckoutUrl,tiendaActual:nextIndex+1,totalTiendas:session.groups.length};}}
  if(lock?.busy)return {completed:false,waiting:true,message:'Estamos preparando el checkout de la siguiente tienda. Vuelve a intentar en unos segundos.'};
  const input=session.input||{},config=await getOperationConfig(),base=requireHttpsUrl(baseUrl()),win={desde:session.fechaEstimadaDesde.toDate(),hasta:session.fechaEstimadaHasta.toDate()};
  const nextPedidoId=lock?.pedidoId||db.collection('marketplacePedidos').doc().id;
  await lockRef.set({index:nextIndex,pedidoId:nextPedidoId,estado:'creando',actualizadoEn:FieldValue.serverTimestamp()},{merge:true});
  try{
    const next=await crearPedidoVendedorMarketplace({uid,email:request.auth.token.email,input,group:session.groups[nextIndex],sellerIndex:nextIndex,sessionId,deliveryFee:Number(session.deliveryFee||0),commissionPct:Number(session.commissionPct||0),config,matchedCoverage:session.matchedCoverage,base,win,pedidoId:nextPedidoId});
    ids.push(next.pedidoId);await sessionRef.update({pedidoIds:ids,currentIndex:nextIndex,actualizadoEn:FieldValue.serverTimestamp()});await lockRef.set({index:nextIndex,pedidoId:next.pedidoId,estado:'creado',actualizadoEn:FieldValue.serverTimestamp()},{merge:true});
    return {...next,completed:false,tiendaActual:nextIndex+1,totalTiendas:session.groups.length};
  }catch(err){await lockRef.set({index:nextIndex,estado:'error',error:String(err?.message||err),actualizadoEn:FieldValue.serverTimestamp()},{merge:true});throw new HttpsError('failed-precondition',`El pago anterior está confirmado, pero no se pudo iniciar el siguiente vendedor: ${err.message||'error'}`);}
});

// Cierra una compra secuencial cuando el comprador no desea continuar. Nunca revierte pedidos ya pagados.
export const marketplaceCerrarCheckoutSesion = onCall({region:REGION},async request=>{
  const uid=requireAuth(request),sessionId=String(request.data?.sessionId||'');if(!sessionId)throw new HttpsError('invalid-argument','Falta la sesión de compra.');
  const sessionRef=db.doc(`marketplaceCheckoutSessions/${sessionId}`),snap=await sessionRef.get();if(!snap.exists||snap.data().clienteId!==uid)throw new HttpsError('not-found','No se encontró la sesión.');
  const session=snap.data();if(session.estado==='completada'||session.estado==='cancelada')return {ok:true};
  const ids=session.pedidoIds||[];
  for(let i=0;i<session.groups.length;i++){
    const found=await db.collection('marketplacePedidos').where('checkoutSessionId','==',sessionId).limit(20).get();
    const child=found.docs.find(d=>Number(d.data().checkoutSellerIndex)===i);
    if(child){const doc=child;if(doc.data().pagoEstado!=='aprobado')await liberarReservaMarketplace(doc.ref,'cancelado','El comprador detuvo la compra secuencial.');continue;}
    // Aún no existe orden de Mercado Pago para esta tienda, pero sus unidades fueron reservadas al iniciar la sesión.
    const group=session.groups[i];await db.runTransaction(async tx=>{const refs=group.items.map(item=>({item,ref:db.doc(`marketplaceProductos/${item.productoId}`)})),snaps=[];for(const row of refs)snaps.push(await tx.get(row.ref));refs.forEach((row,j)=>{if(snaps[j].exists)tx.update(row.ref,{reservado:Math.max(0,Number(snaps[j].data().reservado||0)-Number(row.item.cantidad||0)),actualizadoEn:FieldValue.serverTimestamp()});});});
  }
  await sessionRef.update({estado:'cancelada',canceladaEn:FieldValue.serverTimestamp(),actualizadoEn:FieldValue.serverTimestamp()});return {ok:true};
});

// Limpia también las reservas de tiendas cuyo checkout aún no se ha creado si la sesión se abandona.
export const marketplaceExpirarSesionesCheckout = onSchedule({region:REGION,schedule:'every 1 minutes',timeZone:'America/Mexico_City'},async()=>{
  const now=Timestamp.now();
  const sessions=await db.collection('marketplaceCheckoutSessions').where('estado','==','en_pago').limit(100).get();
  for(const sessionDoc of sessions.docs){
    const session=sessionDoc.data();if(!session.expiraEn||session.expiraEn.toMillis()>now.toMillis())continue;
    for(let i=0;i<(session.groups||[]).length;i++){
      const found=await db.collection('marketplacePedidos').where('checkoutSessionId','==',sessionDoc.id).limit(20).get();
      const child=found.docs.find(d=>Number(d.data().checkoutSellerIndex)===i);
      if(child){const orderDoc=child;if(orderDoc.data().pagoEstado!=='aprobado')await liberarReservaMarketplace(orderDoc.ref,'expirado','La sesión de compra secuencial expiró.');continue;}
      const group=session.groups[i];
      await db.runTransaction(async tx=>{const rows=group.items.map(item=>({item,ref:db.doc(`marketplaceProductos/${item.productoId}`)})),snaps=[];for(const row of rows)snaps.push(await tx.get(row.ref));rows.forEach((row,j)=>{if(snaps[j].exists)tx.update(row.ref,{reservado:Math.max(0,Number(snaps[j].data().reservado||0)-Number(row.item.cantidad||0)),actualizadoEn:FieldValue.serverTimestamp()});});});
    }
    await sessionDoc.ref.update({estado:'expirada',expiradaEn:FieldValue.serverTimestamp(),actualizadoEn:FieldValue.serverTimestamp()});
  }
});

// Libera reservas de checkouts abandonados. Si un pago llega tarde, el webhook lo marca para revisión/reembolso.
export const marketplaceLiberarReservasExpiradas = onSchedule({region:REGION,schedule:'every 1 minutes',timeZone:'America/Mexico_City'},async()=>{
  // El plazo de pago comienza cuando el vendedor confirma disponibilidad,
  // no cuando el comprador creó el pedido. Se conceden 24 horas para transferir.
  const paymentWindowMs=24*60*60*1000;
  const now=Date.now();
  const snap=await db.collection('marketplacePedidos').where('estado','==','pendiente_pago').limit(200).get();
  for(const orderDoc of snap.docs){
    const order=orderDoc.data();
    if(order.pagoEstado!=='pendiente') continue;
    const confirmedAt=order.disponibilidadConfirmadaEn?.toMillis?.()
      || order.disponibilidadConfirmadaEn?.toDate?.()?.getTime?.()
      || order.creadoEn?.toMillis?.()
      || order.creadoEn?.toDate?.()?.getTime?.()
      || 0;
    if(!confirmedAt || now-confirmedAt<paymentWindowMs) continue;
    await liberarReservaMarketplace(orderDoc.ref,'expirado','El plazo de 24 horas para realizar la transferencia venció después de la confirmación de disponibilidad; la reserva fue liberada automáticamente.');
  }
});

export const marketplaceAlertarRetrasos = onSchedule({region:REGION,schedule:'every 6 hours',timeZone:'America/Mexico_City'},async()=>{const states=['esperando_vendedores','recepcion_parcial','esperando_recoleccion','recibido_almacen','listo_para_ruta','programado','en_reparto'];const snap=await db.collection('marketplacePedidos').where('estado','in',states).limit(300).get();const now=Date.now();for(const d of snap.docs){const o=d.data();if(o.pagoEstado!=='aprobado'||!o.fechaEstimadaHasta||o.fechaEstimadaHasta.toDate().getTime()>=now||o.alertaRetrasoEn)continue;await d.ref.update({alertaRetrasoEn:FieldValue.serverTimestamp(),actualizadoEn:FieldValue.serverTimestamp()});await addNotification(o.clienteId,'Tu pedido necesita seguimiento',`El pedido ${o.folio||d.id} superó la fecha estimada. MOTI GO revisará la programación y actualizará la entrega.`,{pedidoId:d.id,tipo:'retraso'});const roles=await db.collection('marketplaceRoles').where('activo','==',true).get();for(const r of roles.docs){if(['admin','almacen'].includes(r.data().rol))await addNotification(r.id,'Pedido fuera de fecha',`El pedido ${o.folio||d.id} superó la fecha estimada y requiere revisión logística.`,{pedidoId:d.id,tipo:'retraso'});}for(const sellerId of o.vendedorIds||[])await addNotification(sellerId,'Pedido con retraso',`El pedido ${o.folio||d.id} superó su fecha estimada. Revisa las solicitudes de preparación relacionadas.`,{pedidoId:d.id,tipo:'retraso'});}});

// OAuth: el vendedor autoriza su propia cuenta; tokens solo quedan en una colección de backend.
export const marketplaceIniciarOAuth = onCall({region:REGION,secrets:[MP_CLIENT_ID]},async request=>{const uid=requireAuth(request);if(!baseUrl()||!redirectUri())throw new HttpsError('failed-precondition','Configura MARKETPLACE_BASE_URL y MARKETPLACE_OAUTH_REDIRECT_URI.');const state=crypto.randomBytes(24).toString('hex');await db.doc(`marketplaceOAuthStates/${state}`).set({uid,expiraEn:Timestamp.fromMillis(Date.now()+10*60*1000),creadoEn:FieldValue.serverTimestamp()});const url=new URL('https://auth.mercadopago.com.mx/authorization');url.searchParams.set('client_id',MP_CLIENT_ID.value());url.searchParams.set('response_type','code');url.searchParams.set('platform_id','mp');url.searchParams.set('redirect_uri',redirectUri());url.searchParams.set('state',state);return {url:url.toString()};});
export const marketplaceEstadoConexionMP = onCall({region:REGION},async request=>{const uid=requireAuth(request);const snap=await db.doc(`marketplaceMPConnections/${uid}`).get();const c=snap.exists?snap.data():{};return {connected:!!c.accessToken,usuarioMP:c.userIdMP||null,cuentaNombre:c.cuentaNombreMP||null,entorno:c.entornoMP|| (testMode()?'pruebas':'produccion')};});
export const marketplaceDesconectarMP = onCall({region:REGION},async request=>{const uid=requireAuth(request);const ref=db.doc(`marketplaceMPConnections/${uid}`);const snap=await ref.get();if(!snap.exists)return {ok:true,connected:false};await ref.delete();return {ok:true,connected:false};});

export const marketplaceMpOAuthCallback = onRequest({region:REGION,secrets:[MP_CLIENT_ID,MP_CLIENT_SECRET]},async(req,res)=>{try{const code=String(req.query.code||''),state=String(req.query.state||'');if(!code||!state)throw new Error('Falta el código o el estado OAuth.');const stateRef=db.doc(`marketplaceOAuthStates/${state}`);const stateSnap=await stateRef.get();if(!stateSnap.exists||stateSnap.data().expiraEn.toDate()<new Date())throw new Error('El enlace de autorización expiró. Intenta de nuevo desde Marketplace.');const uid=stateSnap.data().uid;const resp=await fetch('https://api.mercadopago.com/oauth/token',{method:'POST',headers:{'content-type':'application/json'},body:new URLSearchParams({client_id:MP_CLIENT_ID.value(),client_secret:MP_CLIENT_SECRET.value(),grant_type:'authorization_code',code,redirect_uri:redirectUri()})});const data=await resp.json();if(!resp.ok){const detail=mpDiagnosticError(data);console.error('MP_OAUTH_TOKEN_FAILURE',{httpStatus:resp.status,requestId:resp.headers.get('x-request-id')||null,error:detail});throw new Error(`Mercado Pago OAuth HTTP ${resp.status}: ${detail.message||detail.error||'autorización rechazada'}.`);}console.info('MP_OAUTH_TOKEN_SUCCESS',{userIdMP:data.user_id||null,publicKeyPresente:!!data.public_key,scope:data.scope||null,expiresIn:data.expires_in||null});let mpProfile={};try{const profileResp=await fetch('https://api.mercadopago.com/users/me',{headers:{Authorization:`Bearer ${data.access_token}`}});if(profileResp.ok){const profileData=await profileResp.json();mpProfile={cuentaNombreMP:String(profileData.nickname||profileData.first_name||'').trim()||null};}}catch(profileError){console.warn('No se pudo consultar el perfil público de Mercado Pago:',profileError.message||profileError);}await db.doc(`marketplaceMPConnections/${uid}`).set({userId:uid,accessToken:data.access_token,refreshToken:data.refresh_token||null,publicKey:data.public_key||null,userIdMP:data.user_id||null,cuentaNombreMP:mpProfile.cuentaNombreMP||null,entornoMP:testMode()?'pruebas':'produccion',expiresAt:Timestamp.fromMillis(Date.now()+Number(data.expires_in||15552000)*1000),scopes:data.scope||'',actualizadoEn:FieldValue.serverTimestamp()},{merge:true});await stateRef.delete();const url=baseUrl();if(!url)throw new Error('Falta MARKETPLACE_BASE_URL.');res.redirect(`${url}/index.html?vista=vender&mp=conectado`);}catch(e){console.error('MP_OAUTH_CALLBACK_FAILURE',{message:String(e?.message||e)});res.status(400).send(`<h2>No se pudo vincular Mercado Pago</h2><p>${String(e.message||e).replace(/[<>]/g,'')}</p><p>Regresa a MOTI GO Marketplace e inténtalo de nuevo.</p>`);}});

export const marketplaceMpWebhook = onRequest(
  { region: REGION, secrets: [MP_CLIENT_ID, MP_CLIENT_SECRET] },
  async (req, res) => {
    try {
      if (req.method !== 'POST' && req.method !== 'GET') {
        res.status(405).send('Method not allowed');
        return;
      }

      // Mercado Pago puede notificar únicamente el ID de la orden. Primero
      // intentamos obtener el pedido desde el payload; si no viene, lo
      // resolvemos por mpOrderId guardado por el servidor.
      let pedidoId = String(
        req.query.pedidoId ||
        req.body?.data?.pedidoId ||
        req.body?.metadata?.pedidoId ||
        ''
      );
      const orderId = String(req.body?.data?.id || req.query['data.id'] || req.query.id || '');
      if (!orderId) {
        console.warn('Webhook sin ID de orden de Mercado Pago.');
        res.status(200).send('ignored-no-order-id');
        return;
      }
      if (!pedidoId) {
        const byMpOrder = await db.collection('marketplacePedidos')
          .where('mpOrderId', '==', orderId).limit(1).get();
        if (!byMpOrder.empty) pedidoId = byMpOrder.docs[0].id;
      }

      console.info('Marketplace webhook recibido', {
        pedidoId: pedidoId || null,
        orderId: orderId || null,
        tipo: String(req.query.type || req.query.topic || req.body?.type || '')
      });

      if (!pedidoId) {
        console.warn('No se encontró un pedido local asociado al ID de orden recibido.', { orderId });
        // Se responde 500 para que Mercado Pago reintente si la escritura local
        // del pedido y la notificación llegaron prácticamente al mismo tiempo.
        res.status(500).send('order-association-pending');
        return;
      }

      const orderRef = db.doc(`marketplacePedidos/${pedidoId}`);
      const orderSnap = await orderRef.get();
      if (!orderSnap.exists) {
        console.warn('Webhook refiere a un pedido inexistente', { pedidoId, orderId });
        res.status(200).send('order-not-found');
        return;
      }

      const order = orderSnap.data();
      const sellerId = (order.vendedorIds || [])[0];
      if (!sellerId) throw new Error(`El pedido ${pedidoId} no tiene vendedor asociado.`);

      const connection = await sellerToken(sellerId);
      const response = await fetch(
        `https://api.mercadopago.com/v1/orders/${encodeURIComponent(orderId)}`,
        { headers: { Authorization: `Bearer ${connection.accessToken}` } }
      );
      const mpOrder = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(mpOrder.message || mpOrder.error || `Mercado Pago HTTP ${response.status}`);
      const paymentTx = mpOrder.transactions?.payments?.[0] || {};
      const statusMap = {processed:'approved', processing:'in_process', action_required:'authorized', cancelled:'cancelled', failed:'rejected'};
      const status = String(paymentTx.status || statusMap[String(mpOrder.status || '').toLowerCase()] || mpOrder.status || '').toLowerCase();
      const paymentId = String(paymentTx.id || orderId);
      const paidAmount = Number(mpOrder.total_paid_amount || paymentTx.paid_amount || paymentTx.amount || mpOrder.total_amount || 0);
      const externalReference = String(mpOrder.external_reference || '');

      // Se consulta la order directamente; el webhook nunca confirma por el contenido recibido.
      if (externalReference !== pedidoId || money(Number(mpOrder.total_amount || 0)) !== money(order.total)) {
        console.error('Webhook rechazado por discrepancia de pedido/importe', {
          pedidoId,
          paymentId,
          externalReferenceMatches: externalReference === pedidoId,
          amountMatches: money(Number(mpOrder.total_amount || 0)) === money(order.total)
        });
        res.status(200).send('verification-mismatch');
        return;
      }

      const paymentRef = db.doc(`marketplacePagos/${paymentId}`);
      

      await db.runTransaction(async tx => {
        const [paymentSnap, liveOrderSnap] = await Promise.all([
          tx.get(paymentRef),
          tx.get(orderRef)
        ]);
        if (!liveOrderSnap.exists) return;

        const liveOrder = liveOrderSnap.data();
        const previousPaymentStatus = paymentSnap.exists
          ? String(paymentSnap.data()?.status || '').toLowerCase()
          : '';

        // La misma notificación repetida es idempotente, pero un cambio de estado
        // del MISMO paymentId (pending -> approved/rejected) sí debe procesarse.
        if (previousPaymentStatus === status) return;

        const paymentRecord = {
          pedidoId,
          paymentId,
          status,
          amount: paidAmount,
          moneda: mpOrder.currency || 'MXN',
          statusDetail: mpOrder.status_detail || paymentTx.status_detail || '',
          actualizadoEn: FieldValue.serverTimestamp()
        };

        if (status === 'approved') {
          if (liveOrder.pagoEstado === 'aprobado') {
            tx.set(paymentRef, paymentRecord, { merge: true });
            return;
          }

          // Si la reserva ya fue liberada o venció, jamás vendemos una unidad
          // que ya pudo quedar disponible para otro comprador.
          if (liveOrder.reservaActiva === false ||
              liveOrder.reservaLiberadaEn ||
              ['expirado', 'rejected', 'cancelled', 'rechazado', 'cancelado'].includes(String(liveOrder.pagoEstado || '').toLowerCase())) {
            tx.update(orderRef, {
              estado: 'reembolso_pendiente',
              pagoEstado: 'aprobado_posterior_a_expiracion',
              mpPaymentId: paymentId,
              mpStatus: status,
              incidencia: 'Mercado Pago aprobó el pago después de liberar la reserva. Requiere revisión y posible reembolso; no se descontó inventario.',
              actualizadoEn: FieldValue.serverTimestamp()
            });
            tx.set(paymentRef, { ...paymentRecord, revisionReembolso: true }, { merge: true });
            return;
          }

          const productRows = (liveOrder.items || []).map(item => ({
            item,
            ref: db.doc(`marketplaceProductos/${item.productoId}`)
          }));
          const productSnaps = [];
          for (const row of productRows) productSnaps.push(await tx.get(row.ref));

          productRows.forEach((row, i) => {
            const productSnap = productSnaps[i];
            if (!productSnap.exists) throw new Error(`Producto ${row.item.productoId} no existe al confirmar el pago.`);
            const product = productSnap.data();
            const quantity = Math.max(0, Number(row.item.cantidad || 0));
            const currentStock = Math.max(0, Number(product.stock ?? product.existencia ?? 0));
            const currentReserved = Math.max(0, Number(product.reservado || 0));

            // La reserva de este pedido se consume una sola vez junto con la venta.
            if (currentStock < quantity || currentReserved < quantity) {
              throw new Error(`Inventario inconsistente al confirmar pedido ${pedidoId}, producto ${row.item.productoId}.`);
            }

            tx.update(row.ref, {
              stock: currentStock - quantity,
              existencia: currentStock - quantity,
              reservado: currentReserved - quantity,
              actualizadoEn: FieldValue.serverTimestamp()
            });
          });

          tx.update(orderRef, {
            pagoEstado: 'aprobado',
            estado: 'esperando_vendedores',
            reservaActiva: false,
            mpPaymentId: paymentId,
            mpStatus: status,
            mpStatusDetail: mpOrder.status_detail || paymentTx.status_detail || '',
            reservaConfirmadaEn: FieldValue.serverTimestamp(),
            pagadoEn: FieldValue.serverTimestamp(),
            actualizadoEn: FieldValue.serverTimestamp()
          });
          tx.set(paymentRef, paymentRecord, { merge: true });
          return;
        }

        if (['rejected', 'cancelled'].includes(status)) {
          if (liveOrder.pagoEstado !== 'aprobado' &&
              liveOrder.reservaActiva !== false &&
              !liveOrder.reservaLiberadaEn &&
              liveOrder.estado === 'pendiente_pago') {
            const productRows = (liveOrder.items || []).map(item => ({
              item,
              ref: db.doc(`marketplaceProductos/${item.productoId}`)
            }));
            const productSnaps = [];
            for (const row of productRows) productSnaps.push(await tx.get(row.ref));

            productRows.forEach((row, i) => {
              const productSnap = productSnaps[i];
              if (!productSnap.exists) return;
              const product = productSnap.data();
              const quantity = Math.max(0, Number(row.item.cantidad || 0));
              const reserved = Math.max(0, Number(product.reservado || 0));
              tx.update(row.ref, {
                reservado: Math.max(0, reserved - quantity),
                actualizadoEn: FieldValue.serverTimestamp()
              });
            });

            tx.update(orderRef, {
              pagoEstado: status,
              estado: 'cancelado',
              reservaActiva: false,
              mpPaymentId: paymentId,
              mpStatus: status,
              reservaLiberadaEn: FieldValue.serverTimestamp(),
              reservaLiberadaMotivo: `Mercado Pago reportó el pago como ${status}.`,
              actualizadoEn: FieldValue.serverTimestamp()
            });
          } else {
            tx.update(orderRef, {
              mpPaymentId: paymentId,
              mpStatus: status,
              ultimoEstadoMpEn: FieldValue.serverTimestamp(),
              actualizadoEn: FieldValue.serverTimestamp()
            });
          }
          tx.set(paymentRef, paymentRecord, { merge: true });
          return;
        }

        // pending / in_process / authorized: guardar el nuevo estado sin cerrar
        // el pedido ni liberar su reserva. La siguiente notificación podrá cambiarlo.
        tx.update(orderRef, {
          mpPaymentId: paymentId,
          mpStatus: status,
          mpStatusDetail: mpOrder.status_detail || paymentTx.status_detail || '',
          ultimoEstadoMpEn: FieldValue.serverTimestamp(),
          actualizadoEn: FieldValue.serverTimestamp()
        });
        tx.set(paymentRef, paymentRecord, { merge: true });
      });

      const updated = await orderRef.get();
      if (updated.data()?.pagoEstado === 'aprobado') {
        await createSellerRequests(orderRef.id, updated.data());
      }
      res.status(200).send('ok');
    } catch (error) {
      console.error('Marketplace webhook error; se solicita reintento de Mercado Pago', error);
      if (!res.headersSent) res.status(500).send('temporary-error');
    }
  }
);

async function createSellerRequests(orderId,order){const existing=await db.collection('marketplaceSolicitudesTienda').where('pedidoId','==',orderId).get();if(!existing.empty)return;const groups=new Map();for(const item of order.items||[]){if(!groups.has(item.vendedorId))groups.set(item.vendedorId,[]);groups.get(item.vendedorId).push(item);}const batch=db.batch();for(const [sellerId,items] of groups){const profile=(await db.doc(`marketplacePerfiles/${sellerId}`).get()).data()||{};const id=`${orderId}_${sellerId}`;const ref=db.doc(`marketplaceSolicitudesTienda/${id}`);batch.set(ref,{pedidoId:orderId,folio:order.folio,clienteId:order.clienteId,vendedorId:sellerId,vendedorNombre:profile.tiendaNombre||profile.nombre||items[0].vendedorNombre,items,productosResumen:items.map(i=>`${i.nombre} × ${i.cantidad}`).join(', '),estado:'pendiente_preparacion',metodoAbastecimiento:profile.metodoAbastecimiento||items[0].metodoAbastecimiento||'recoleccion_motigo',direccionVendedor:profile.direccionVendedor||'',zonaVendedor:profile.zonaVendedor||'Cabecera municipal',latitud:profile.latitud??null,longitud:profile.longitud??null,creadoEn:FieldValue.serverTimestamp(),actualizadoEn:FieldValue.serverTimestamp()});}await batch.commit();}

export const marketplaceConsultarPagoRegreso = onCall({region:REGION,secrets:[MP_CLIENT_ID,MP_CLIENT_SECRET]},async request=>{
  const uid=requireAuth(request);
  const pedidoId=String(request.data?.pedidoId||'');
  if(!pedidoId)throw new HttpsError('invalid-argument','Falta el folio del pedido.');
  const orderRef=db.doc(`marketplacePedidos/${pedidoId}`);
  const snap=await orderRef.get();
  if(!snap.exists||snap.data().clienteId!==uid)throw new HttpsError('not-found','No se encontró ese pedido en tu cuenta.');
  let order=snap.data();
  const query=request.data?.query||{};
  const returnStatus=String(query.status||query.collection_status||'').toLowerCase();
  const explicitFailure=['failure','rejected','cancelled'].includes(returnStatus);
  if(explicitFailure && order.estado==='pendiente_pago' && order.pagoEstado==='pendiente'){
    try{
      const sellerId=(order.vendedorIds||[])[0];
      if(!sellerId)throw new Error('Pedido sin vendedor asociado.');
      const connection=await sellerToken(sellerId);
      const searchUrl=new URL('https://api.mercadopago.com/v1/payments/search');
      searchUrl.searchParams.set('external_reference',pedidoId);
      searchUrl.searchParams.set('sort','date_created');
      searchUrl.searchParams.set('criteria','desc');
      searchUrl.searchParams.set('limit','10');
      const mpResponse=await fetch(searchUrl,{headers:{Authorization:`Bearer ${connection.accessToken}`}});
      const mpData=await mpResponse.json();
      if(!mpResponse.ok)throw new Error(mpData.message||`Mercado Pago HTTP ${mpResponse.status}`);
      const payments=Array.isArray(mpData.results)?mpData.results:[];
      const approved=payments.some(p=>p.status==='approved');
      const pending=payments.some(p=>['pending','in_process','authorized'].includes(p.status));
      if(!approved&&!pending){
        await liberarReservaMarketplace(orderRef,'rechazado','Mercado Pago devolvió al comprador por fallo/cancelación y no existe un pago aprobado o pendiente.');
      }
    }catch(error){
      console.warn('No se pudo verificar el estado del pago al regresar de Mercado Pago:',error.message||error);
      // Ante cualquier duda no liberamos: el webhook o el vencimiento seguro resolverán la reserva.
    }
    const refreshed=await orderRef.get();
    if(refreshed.exists)order=refreshed.data();
  }
  return {pedidoId,estado:order.estado,pagoEstado:order.pagoEstado,message:'El estado de pago se confirma mediante consulta segura al servidor y el webhook de Mercado Pago.'};
});

export const marketplaceCrearRutaRecoleccion = onCall({region:REGION},async request=>{const uid=requireAuth(request);await requireRole(uid,['admin','almacen']);const config=await getOperationConfig();const snap=await db.collection('marketplaceSolicitudesTienda').where('estado','==','preparado').get();const existingRoutes=await db.collection('marketplaceRutas').where('tipo','==','recoleccion').get();const already=new Set();for(const rd of existingRoutes.docs){const r=rd.data();if(['propuesta','asignada','en_curso'].includes(r.estado))for(const id of r.solicitudIds||[])already.add(id);}const candidates=snap.docs.map(d=>({id:d.id,...d.data()})).filter(r=>(r.metodoAbastecimiento||'recoleccion_motigo')==='recoleccion_motigo'&&!already.has(r.id));if(!candidates.length)return {message:'No hay solicitudes preparadas que requieran recolección.'};const pendingIds=new Set();const routeRefs=[];const maxStops=Math.max(1,Math.min(12,Number(config.maxParadasRuta)||6));let remaining=[...candidates];while(remaining.length){const group=[];let current=null;while(remaining.length&&group.length<maxStops){let idx=0;if(current){let best=Infinity;remaining.forEach((r,i)=>{const d=haversine(current,{latitud:r.latitud,longitud:r.longitud});const score=d===null?9999:d;if(score<best){best=score;idx=i;}});}const next=remaining.splice(idx,1)[0];group.push(next);current={latitud:next.latitud,longitud:next.longitud};}const stops=group.map((r,i)=>({tipo:'recoleccion',solicitudId:r.id,pedidoId:r.pedidoId,vendedorId:r.vendedorId,nombre:r.vendedorNombre||'Vendedor',direccion:r.direccionVendedor||'',zona:r.zonaVendedor||'',latitud:r.latitud??null,longitud:r.longitud??null,orden:i+1,estado:'pendiente'}));const metrics=routeMetrics(stops,config,'recoleccion');const ref=db.collection('marketplaceRutas').doc();routeRefs.push(ref);await ref.set({folio:`MPR-${Date.now().toString().slice(-6)}-${routeRefs.length}`,tipo:'recoleccion',estado:'propuesta',paradas:stops,solicitudIds:group.map(r=>r.id),repartidorId:null,...metrics,capacidadParadas:maxStops,creadaPor:uid,creadoEn:FieldValue.serverTimestamp(),actualizadoEn:FieldValue.serverTimestamp()});group.forEach(r=>pendingIds.add(r.id));}return {message:`Se generaron ${routeRefs.length} propuesta(s) de recolección. La distancia es aproximada y debe revisarse antes de salir.`,rutas:routeRefs.map(r=>r.id)};});

export const marketplaceCrearRutasEntrega = onCall({region:REGION},async request=>{const uid=requireAuth(request);await requireRole(uid,['admin','almacen']);const config=await getOperationConfig();const snap=await db.collection('marketplacePedidos').where('estado','==','listo_para_ruta').get();let candidates=snap.docs.map(d=>({id:d.id,...d.data()})).filter(o=>o.modoEntrega==='domicilio');if(!candidates.length)return {message:'No hay pedidos completos listos para entrega a domicilio.'};candidates.sort((a,b)=>timestampDate(a.fechaEstimadaHasta)-timestampDate(b.fechaEstimadaHasta));const maxStops=Math.max(1,Math.min(12,Number(config.maxParadasRuta)||6));const byZone=new Map();for(const o of candidates){const z=o.zona||'Zona por confirmar';if(!byZone.has(z))byZone.set(z,[]);byZone.get(z).push(o);}const created=[];for(const [zone,list] of byZone){while(list.length){const group=[];let current=null;while(list.length&&group.length<maxStops){let idx=0;if(current){let best=Infinity;list.forEach((o,i)=>{const d=haversine(current,{latitud:o.destinoLat,longitud:o.destinoLng});const score=d===null?9999:d;if(score<best){best=score;idx=i;}});}const next=list.splice(idx,1)[0];group.push(next);current={latitud:next.destinoLat,longitud:next.destinoLng};}const stops=group.map((o,i)=>({tipo:'entrega',pedidoId:o.id,folio:o.folio,nombre:o.nombreRecibe,direccion:o.direccion,zona:o.zona,latitud:o.destinoLat??null,longitud:o.destinoLng??null,orden:i+1,estado:'pendiente'}));const metrics=routeMetrics(stops,config,'entrega');const ref=db.collection('marketplaceRutas').doc();const batch=db.batch();batch.set(ref,{folio:`MPD-${Date.now().toString().slice(-6)}-${created.length+1}`,tipo:'entrega',estado:'propuesta',zona,paradas:stops,pedidoIds:group.map(o=>o.id),repartidorId:null,...metrics,capacidadParadas:maxStops,creadaPor:uid,creadoEn:FieldValue.serverTimestamp(),actualizadoEn:FieldValue.serverTimestamp()});for(const o of group)batch.update(db.doc(`marketplacePedidos/${o.id}`),{estado:'programado',rutaId:ref.id,programadoEn:FieldValue.serverTimestamp(),actualizadoEn:FieldValue.serverTimestamp()});await batch.commit();created.push(ref.id);}}return {message:`Se generaron ${created.length} propuesta(s) de ruta. Revisa paradas y asigna un repartidor antes de aprobar la salida.`,rutas:created};});
function timestampDate(v){if(v?.toDate)return v.toDate().getTime();if(v?.seconds)return v.seconds*1000;return new Date(v||Date.now()).getTime();}

export const marketplaceConfirmarRecoleccion = onCall({region:REGION},async request=>{const uid=requireAuth(request);await requireRole(uid,['repartidor']);const {rutaId,solicitudId}=request.data||{};const routeRef=db.doc(`marketplaceRutas/${rutaId}`),reqRef=db.doc(`marketplaceSolicitudesTienda/${solicitudId}`);const [rs,ss]=await Promise.all([routeRef.get(),reqRef.get()]);if(!rs.exists||!ss.exists)throw new HttpsError('not-found','No se encontró la ruta o solicitud.');const route=rs.data(),sol=ss.data();if(route.repartidorId!==uid||route.tipo!=='recoleccion'||route.estado!=='en_curso'||!(route.solicitudIds||[]).includes(solicitudId))throw new HttpsError('permission-denied','La recolección no pertenece a una ruta activa asignada.');if(!['asignado_recoleccion','preparado','en_recoleccion'].includes(sol.estado))throw new HttpsError('failed-precondition','La solicitud no está lista para recolección.');await reqRef.update({estado:'recogido_por_motigo',recogidoPor:uid,recogidoEn:FieldValue.serverTimestamp(),actualizadoEn:FieldValue.serverTimestamp()});const stops=(route.paradas||[]).map(p=>p.solicitudId===solicitudId?{...p,estado:'recogido'}:p);await routeRef.update({paradas:stops,actualizadoEn:FieldValue.serverTimestamp()});return {ok:true};});

export const marketplaceConfirmarParada = onCall({region:REGION},async request=>{const uid=requireAuth(request);await requireRole(uid,['repartidor']);const {rutaId,pedidoId,codigo,resultado='entregado',incidencia=''}=request.data||{};const routeRef=db.doc(`marketplaceRutas/${rutaId}`),orderRef=db.doc(`marketplacePedidos/${pedidoId}`);const [rs,os]=await Promise.all([routeRef.get(),orderRef.get()]);if(!rs.exists||!os.exists)throw new HttpsError('not-found','No se encontró la ruta o el pedido.');const route=rs.data(),order=os.data();if(route.repartidorId!==uid||route.estado!=='en_curso'||!(route.pedidoIds||[]).includes(pedidoId))throw new HttpsError('permission-denied','El pedido no pertenece a una ruta activa asignada a tu cuenta.');if(resultado==='entregado'&&String(codigo||'')!==String(order.codigoEntrega||''))throw new HttpsError('permission-denied','El código de entrega no coincide.');const next=resultado==='entregado'?'entregado':'incidencia';await orderRef.update({estado:next,entregaResultado:resultado,incidencia:String(incidencia||''),entregadoEn:next==='entregado'?FieldValue.serverTimestamp():null,actualizadoEn:FieldValue.serverTimestamp()});const updatedStops=(route.paradas||[]).map(p=>p.pedidoId===pedidoId?{...p,estado:next}:p);await routeRef.update({paradas:updatedStops,paradasCompletadas:FieldValue.increment(1),actualizadoEn:FieldValue.serverTimestamp()});return {ok:true,estado:next};});
export const marketplaceConfirmarRecogidaAlmacen = onCall({region:REGION},async request=>{const uid=requireAuth(request);await requireRole(uid,['admin','almacen']);const {pedidoId,codigo}=request.data||{};const ref=db.doc(`marketplacePedidos/${pedidoId}`);const snap=await ref.get();if(!snap.exists)throw new HttpsError('not-found','Pedido no encontrado.');const o=snap.data();if(o.modoEntrega!=='almacen'||o.estado!=='listo_para_recoger')throw new HttpsError('failed-precondition','El pedido no está listo para recoger en almacén.');if(String(codigo||'')!==String(o.codigoEntrega||''))throw new HttpsError('permission-denied','El código de recogida no coincide.');await ref.update({estado:'recogido_cliente',recogidoClienteEn:FieldValue.serverTimestamp(),actualizadoEn:FieldValue.serverTimestamp()});return {ok:true};});

// Notifica al comprador y al vendedor cuando cambia el estado de un pedido.
export const marketplaceNotificarPedido = onDocumentWritten({region:REGION,document:'marketplacePedidos/{pedidoId}'},async event=>{const before=event.data?.before?.data(),after=event.data?.after?.data();if(!after)return;if(before?.estado===after.estado&&before?.pagoEstado===after.pagoEstado)return;const status=after.estado||'actualizado';const payment=after.pagoEstado||'pendiente';const message=`El pedido ${after.folio||event.params.pedidoId} ahora está: ${status.replaceAll('_',' ')} · pago: ${payment.replaceAll('_',' ')}.`;if(after.clienteId)await addOrderNotification(after.clienteId,event.params.pedidoId,'Actualización de tu pedido',message,status);if(after.pagoEstado==='aprobado'&&before?.pagoEstado!=='aprobado'){for(const sellerId of after.vendedorIds||[])await addNotification(sellerId,'Nueva venta en Marketplace',`Tienes una nueva solicitud de preparación del pedido ${after.folio}.`,{pedidoId:event.params.pedidoId});}});
export const marketplaceNotificarSolicitud = onDocumentWritten({region:REGION,document:'marketplaceSolicitudesTienda/{solicitudId}'},async event=>{const before=event.data?.before?.data(),after=event.data?.after?.data();if(!after||before?.estado===after.estado)return;if(after.estado==='preparado'||after.estado==='recibido_almacen'){const roles=await db.collection('marketplaceRoles').where('activo','==',true).get();for(const r of roles.docs){const d=r.data();if(['admin','almacen'].includes(d.rol))await addNotification(r.id,'Movimiento de almacén',`La solicitud ${after.folio||event.params.solicitudId} cambió a ${after.estado.replaceAll('_',' ')}.`,{pedidoId:after.pedidoId,solicitudId:event.params.solicitudId});}}});
export const marketplaceActualizarPedidoPorRecepciones = onDocumentWritten({region:REGION,document:'marketplaceSolicitudesTienda/{solicitudId}'},async event=>{const before=event.data?.before?.data(),after=event.data?.after?.data();if(!after||before?.estado===after.estado||after.estado!=='recibido_almacen'||!after.pedidoId)return;const reqs=await db.collection('marketplaceSolicitudesTienda').where('pedidoId','==',after.pedidoId).get();if(reqs.empty||reqs.docs.some(d=>d.data().estado!=='recibido_almacen'))return;const orderRef=db.doc(`marketplacePedidos/${after.pedidoId}`);const orderSnap=await orderRef.get();if(!orderSnap.exists)return;const o=orderSnap.data();if(!['esperando_vendedores','recepcion_parcial','recibido_almacen'].includes(o.estado))return;const next=o.modoEntrega==='almacen'?'listo_para_recoger':'listo_para_ruta';await orderRef.update({estado:next,recepcionEstado:'completa',recepcionEn:FieldValue.serverTimestamp(),actualizadoEn:FieldValue.serverTimestamp()});});
export const marketplaceNotificarRuta = onDocumentWritten({region:REGION,document:'marketplaceRutas/{rutaId}'},async event=>{const before=event.data?.before?.data(),after=event.data?.after?.data();if(!after||!after.repartidorId)return;if(before?.repartidorId===after.repartidorId&&before?.estado===after.estado)return;if(after.estado==='asignada')await addNotification(after.repartidorId,'Nueva ruta de Marketplace',`Se te asignó la ruta ${after.folio||event.params.rutaId} con ${(after.paradas||[]).length} paradas.`,{rutaId:event.params.rutaId,tipoRuta:after.tipo||'entrega'});});

export const marketplaceActualizarValoraciones = onDocumentCreated({region:REGION,document:'marketplaceResenas/{resenaId}'},async event=>{const r=event.data?.data();if(!r?.productoId)return;const productRef=db.doc(`marketplaceProductos/${r.productoId}`);const reviews=await db.collection('marketplaceResenas').where('productoId','==',r.productoId).get();const vals=reviews.docs.map(d=>Number(d.data().calificacion)||0).filter(n=>n>=1&&n<=5);if(!vals.length)return;await productRef.update({ratingPromedio:Math.round(vals.reduce((a,b)=>a+b,0)/vals.length*10)/10,totalResenas:vals.length,actualizadoEn:FieldValue.serverTimestamp()});});


// =====================================================
// MOTOR CENTRAL DE LISTA DE ESPERA DE MANDADITOS
// - FIFO por creadoEn.
// - Una oferta activa por pedido y por repartidor.
// - Usa los criterios del radar MOTI GO (radios progresivos,
//   distancia y rotación por viajesHoy).
// - El pedido completo nunca se expone en la colección pública.
// =====================================================

const motiRtdb = getDatabase(undefined, 'https://moti-go-c562c-default-rtdb.firebaseio.com');
const LISTA_ESPERA_TIEMPO_OFERTA_MS = 15000;
const LISTA_ESPERA_LOCK_MS = 120000;

function motiDistanciaMetros(a, b) {
  if (![a?.latitud, a?.longitud, b?.latitud, b?.longitud].every(v => Number.isFinite(Number(v)))) return null;
  const rad = v => Number(v) * Math.PI / 180;
  const dLat = rad(Number(b.latitud) - Number(a.latitud));
  const dLon = rad(Number(b.longitud) - Number(a.longitud));
  const x = Math.sin(dLat / 2) ** 2
    + Math.cos(rad(Number(a.latitud))) * Math.cos(rad(Number(b.latitud))) * Math.sin(dLon / 2) ** 2;
  return 6371000 * 2 * Math.atan2(Math.sqrt(x), Math.sqrt(1 - x));
}

function motiPuntajeRadar(distancia, viajesHoy) {
  let puntos = distancia <= 300 ? 100
    : distancia <= 500 ? 80
    : distancia <= 1000 ? 60
    : distancia <= 2000 ? 40 : 20;
  const viajes = Number(viajesHoy || 0);
  puntos += viajes === 0 ? 60
    : viajes === 1 ? 55
    : viajes === 2 ? 50
    : viajes === 3 ? 45
    : viajes === 4 ? 40
    : viajes === 5 ? 35
    : viajes === 6 ? 30
    : viajes === 7 ? 25
    : viajes === 8 ? 20
    : viajes === 9 ? 15 : 10;
  return puntos;
}

function motiFechaMs(value) {
  if (value?.toMillis) return value.toMillis();
  if (value instanceof Date) return value.getTime();
  const parsed = Date.parse(value || '');
  return Number.isFinite(parsed) ? parsed : 0;
}

async function motiLiberarOfertaListaEspera(pedidoId, repartidorId, motivo = 'expirada') {
  const waitRef = db.doc(`listaEsperaMandaditos/${pedidoId}`);
  const driverRef = db.doc(`usuarios/${repartidorId}`);
  return db.runTransaction(async tx => {
    const [waitSnap, driverSnap] = await Promise.all([tx.get(waitRef), tx.get(driverRef)]);
    if (!waitSnap.exists) return false;
    const wait = waitSnap.data();
    if (wait.estado !== 'ofertado' || wait.repartidorId !== repartidorId) return false;

    tx.update(waitRef, {
      estado: 'disponible',
      repartidorId: FieldValue.delete(),
      repartidorNombre: FieldValue.delete(),
      ofertaExpiraEn: FieldValue.delete(),
      ofertaToken: FieldValue.delete(),
      rechazadosPor: FieldValue.arrayUnion(repartidorId),
      ultimoIntentoEn: FieldValue.serverTimestamp(),
      ultimoIntentoMotivo: motivo,
      actualizadoEn: FieldValue.serverTimestamp()
    });

    if (driverSnap.exists && driverSnap.data()?.listaEsperaOfertaActiva === pedidoId) {
      tx.update(driverRef, {
        listaEsperaOfertaActiva: FieldValue.delete(),
        listaEsperaOfertaEn: FieldValue.delete(),
        actualizadoEn: FieldValue.serverTimestamp()
      });
    }
    return true;
  });
}

async function motiProcesarColaListaEspera() {
  const configSnap = await db.doc('configuracion/motigo').get();
  if (!configSnap.exists || configSnap.data()?.listaEsperaMandaditosActiva !== true) {
    return { procesada: false, motivo: 'desactivada' };
  }

  const lockRef = db.doc('motiGoControl/listaEsperaDispatcher');
  const token = crypto.randomUUID();
  const adquirido = await db.runTransaction(async tx => {
    const snap = await tx.get(lockRef);
    const actual = snap.exists ? snap.data() : {};
    if (actual.leaseHasta && actual.leaseHasta.toMillis() > Date.now()) {
      tx.set(lockRef, {
        reintentar: true,
        actualizadoEn: FieldValue.serverTimestamp()
      }, { merge: true });
      return false;
    }
    tx.set(lockRef, {
      token,
      reintentar: false,
      leaseHasta: Timestamp.fromMillis(Date.now() + LISTA_ESPERA_LOCK_MS),
      actualizadoEn: FieldValue.serverTimestamp()
    }, { merge: true });
    return true;
  });

  if (!adquirido) return { procesada: false, motivo: 'dispatcher_ocupado' };

  let ofertasCreadas = 0;
  try {
    const [waitSnap, driversSnap] = await Promise.all([
      db.collection('listaEsperaMandaditos').where('estado', '==', 'disponible').get(),
      db.collection('usuarios').where('tipo', '==', 'repartidor').get()
    ]);

    const cola = waitSnap.docs.slice().sort((a, b) =>
      motiFechaMs(a.data()?.creadoEn) - motiFechaMs(b.data()?.creadoEn)
      || a.id.localeCompare(b.id)
    );

    const solicitudesNormalesSnap = await db.collection('pedidos')
      .where('estado', '==', 'solicitud_repartidor').get();
    const repartidoresConOfertaNormal = new Set(
      solicitudesNormalesSnap.docs.map(d => d.data()?.repartidorId).filter(Boolean)
    );

    let repartidores = await Promise.all(driversSnap.docs.map(async driverDoc => {
      const perfil = driverDoc.data() || {};
      if (perfil.verificado !== true || perfil.estadoServicio !== 'disponible'
        || perfil.viajeActivo || perfil.listaEsperaOfertaActiva
        || repartidoresConOfertaNormal.has(driverDoc.id)) return null;

      try {
        const gpsSnap = await motiRtdb.ref(`ubicacionesRepartidores/${driverDoc.id}`).get();
        const gps = gpsSnap.exists() ? gpsSnap.val() || {} : {};
        if (gps.activo !== true) return null;
        const latitud = Number(gps.latitud);
        const longitud = Number(gps.longitud);
        if (!Number.isFinite(latitud) || !Number.isFinite(longitud)
          || latitud < -90 || latitud > 90 || longitud < -180 || longitud > 180) return null;

        return {
          id: driverDoc.id,
          nombre: String(perfil.nombre || '').slice(0, 100),
          perfil,
          latitud,
          longitud,
          ubicacionActiva: true,
          disponibleDesde: motiFechaMs(perfil.listaEsperaDisponibleDesde || perfil.actualizadoEn)
        };
      } catch (error) {
        console.warn('MOTI LISTA: no se pudo leer GPS del repartidor', driverDoc.id, error?.message || error);
        return null;
      }
    }));

    repartidores = repartidores.filter(Boolean).sort((a, b) =>
      a.disponibleDesde - b.disponibleDesde || a.id.localeCompare(b.id)
    );

    for (const waitDoc of cola) {
      if (!repartidores.length) break;
      const wait = waitDoc.data() || {};
      const pedidoRef = db.doc(`pedidos/${wait.pedidoId || waitDoc.id}`);
      const pedidoSnap = await pedidoRef.get();

      if (!pedidoSnap.exists) {
        await waitDoc.ref.update({
          estado: 'cancelado',
          motivoRetiro: 'pedido_inexistente',
          actualizadoEn: FieldValue.serverTimestamp()
        });
        continue;
      }

      const pedido = pedidoSnap.data() || {};
      if (pedido.estado !== 'sin_repartidor'
        || pedido.canceladoPor === 'cliente'
        || pedido.canceladoEn
        || (pedido.repartidorId && pedido.repartidorId !== null)) {
        await waitDoc.ref.update({
          estado: pedido.estado === 'cancelado' ? 'cancelado' : 'retirado',
          motivoRetiro: pedido.estado || 'pedido_no_disponible',
          actualizadoEn: FieldValue.serverTimestamp()
        });
        continue;
      }

      const destino = {
        latitud: Number(pedido.destino?.latitud),
        longitud: Number(pedido.destino?.longitud)
      };
      if (![destino.latitud, destino.longitud].every(Number.isFinite)) continue;

      const rechazados = Array.isArray(wait.rechazadosPor) ? wait.rechazadosPor : [];
      let candidatos = repartidores
        .filter(r => !rechazados.includes(r.id))
        .map(r => ({
          ...r,
          distancia: Math.round(motiDistanciaMetros(destino, r) ?? NaN)
        }))
        .filter(r => Number.isFinite(r.distancia));

      let dentroDelRadio = [];
      let radioElegido = 5000;
      for (const radio of [300, 500, 1000, 2000, 5000]) {
        const encontrados = candidatos.filter(r => r.distancia <= radio);
        if (encontrados.length) {
          dentroDelRadio = encontrados;
          radioElegido = radio;
          break;
        }
      }

      // Igual que el motor normal: el filtro de rutas especiales se aplica
      // después de elegir el primer radio que tenga candidatos.
      if (pedido.tipoViaje === 'especial') {
        dentroDelRadio = dentroDelRadio.filter(r =>
          Array.isArray(r.perfil.rutasEspeciales)
          && r.perfil.rutasEspeciales.some(route =>
            route?.destino === pedido.destino?.localidad && route?.activo === true
          )
        );
      }
      if (!dentroDelRadio.length) continue;

      // Reproduce el orden del motor normal: puntaje por distancia +
      // rotación de viajesHoy. Los grupos son bloques de prioridad de 3;
      // el dispatcher conserva la entrega UNO POR UNO, nunca simultánea.
      dentroDelRadio.forEach(candidato => {
        candidato.puntaje = motiPuntajeRadar(candidato.distancia, candidato.perfil.viajesHoy);
      });
      dentroDelRadio.sort((a, b) => b.puntaje - a.puntaje);
      const gruposPrioridad = [];
      for (let i = 0; i < dentroDelRadio.length; i += 3) {
        gruposPrioridad.push(dentroDelRadio.slice(i, i + 3));
      }
      const secuenciaCandidatos = gruposPrioridad.flat();

      let asignado = false;
      for (const candidato of secuenciaCandidatos) {
        const waitRef = waitDoc.ref;
        const driverRef = db.doc(`usuarios/${candidato.id}`);
        const resultado = await db.runTransaction(async tx => {
          const [actualWaitSnap, actualPedidoSnap, actualDriverSnap, normalQuerySnap] = await Promise.all([
            tx.get(waitRef),
            tx.get(pedidoRef),
            tx.get(driverRef),
            tx.get(db.collection('pedidos').where('repartidorId', '==', candidato.id))
          ]);

          if (!actualWaitSnap.exists || !actualPedidoSnap.exists || !actualDriverSnap.exists) return false;
          const actualWait = actualWaitSnap.data();
          const actualPedido = actualPedidoSnap.data();
          const actualDriver = actualDriverSnap.data();
          const tieneOfertaNormal = normalQuerySnap.docs.some(d => d.data()?.estado === 'solicitud_repartidor');

          if (actualWait.estado !== 'disponible'
            || (Array.isArray(actualWait.rechazadosPor) && actualWait.rechazadosPor.includes(candidato.id))
            || actualPedido.estado !== 'sin_repartidor'
            || actualPedido.canceladoPor === 'cliente'
            || actualPedido.canceladoEn
            || (actualPedido.repartidorId && actualPedido.repartidorId !== null)
            || actualDriver.tipo !== 'repartidor'
            || actualDriver.verificado !== true
            || actualDriver.estadoServicio !== 'disponible'
            || actualDriver.viajeActivo
            || actualDriver.listaEsperaOfertaActiva
            || tieneOfertaNormal) return false;

          tx.update(waitRef, {
            estado: 'ofertado',
            repartidorId: candidato.id,
            repartidorNombre: candidato.nombre,
            ofertaCreadaEn: FieldValue.serverTimestamp(),
            ofertaExpiraEn: Timestamp.fromMillis(Date.now() + LISTA_ESPERA_TIEMPO_OFERTA_MS),
            ofertaToken: crypto.randomUUID(),
            radioRadarMetros: radioElegido,
            actualizadoEn: FieldValue.serverTimestamp()
          });
          tx.update(driverRef, {
            listaEsperaOfertaActiva: waitDoc.id,
            listaEsperaOfertaEn: FieldValue.serverTimestamp()
          });
          return true;
        });

        if (resultado) {
          ofertasCreadas++;
          repartidores = repartidores.filter(r => r.id !== candidato.id);
          asignado = true;
          break;
        }
      }

      // Si no hay candidato para esta solicitud, permanece en su posición.
      if (!asignado) continue;
    }

    return { procesada: true, ofertasCreadas, pedidosEnCola: cola.length };
  } finally {
    const debeReintentar = await db.runTransaction(async tx => {
      const snap = await tx.get(lockRef);
      if (!snap.exists || snap.data()?.token !== token) return false;
      const reintentar = snap.data()?.reintentar === true;
      tx.set(lockRef, {
        token: FieldValue.delete(),
        reintentar: false,
        leaseHasta: Timestamp.fromMillis(0),
        actualizadoEn: FieldValue.serverTimestamp()
      }, { merge: true });
      return reintentar;
    });
    if (debeReintentar) {
      await motiProcesarColaListaEspera();
    }
  }
}

// ===== Incorporación y autorización de vendedores: SOLO Marketplace =====
export const marketplaceSolicitarAltaVendedor = onCall({region:REGION}, async request => {
  const uid = requireAuth(request), d = request.data || {};
  const nombre = String(d.nombre || '').trim(), telefono = String(d.telefono || '').trim();
  const tiendaNombre = String(d.tiendaNombre || '').trim(), direccionVendedor = String(d.direccionVendedor || '').trim();
  if (!nombre || !telefono || !tiendaNombre || !direccionVendedor) throw new HttpsError('invalid-argument','Completa nombre, teléfono, negocio y dirección.');
  if (nombre.length > 100 || telefono.length > 20 || tiendaNombre.length > 100 || direccionVendedor.length > 240) throw new HttpsError('invalid-argument','Uno de los campos supera la longitud permitida.');
  const profileRef = db.doc(`marketplacePerfiles/${uid}`), applicationRef = db.doc(`marketplaceSolicitudesVendedor/${uid}`);
  const [profileSnap, applicationSnap] = await Promise.all([profileRef.get(), applicationRef.get()]);
  if (profileSnap.exists && profileSnap.data()?.verificadoAdmin === true && profileSnap.data()?.activo === true && profileSnap.data()?.estadoVendedor === 'aprobado') throw new HttpsError('already-exists','Tu negocio ya está autorizado para vender.');
  if (applicationSnap.exists && ['pendiente','en_revision'].includes(applicationSnap.data()?.estado)) throw new HttpsError('already-exists','Ya tienes una solicitud pendiente de revisión.');
  const payload = {uid,nombre,telefono,tiendaNombre,email:String(request.auth.token.email||''),metodoAbastecimiento:['recoleccion_motigo','entrega_vendedor'].includes(d.metodoAbastecimiento)?d.metodoAbastecimiento:'recoleccion_motigo',direccionVendedor,zonaVendedor:String(d.zonaVendedor||'').trim().slice(0,100),latitud:Number.isFinite(Number(d.latitud))?Number(d.latitud):null,longitud:Number.isFinite(Number(d.longitud))?Number(d.longitud):null,estado:'pendiente',creadoEn:applicationSnap.exists?(applicationSnap.data().creadoEn||FieldValue.serverTimestamp()):FieldValue.serverTimestamp(),actualizadoEn:FieldValue.serverTimestamp()};
  await applicationRef.set(payload,{merge:true});
  await profileRef.set({uid,nombre,email:payload.email,telefono,tiendaNombre,metodoAbastecimiento:payload.metodoAbastecimiento,direccionVendedor,zonaVendedor:payload.zonaVendedor,latitud:payload.latitud,longitud:payload.longitud,rol:'vendedor',activo:false,verificadoAdmin:false,estadoVendedor:'pendiente',estadoSolicitud:'pendiente',actualizadoEn:FieldValue.serverTimestamp(),...(profileSnap.exists?{}:{creadoEn:FieldValue.serverTimestamp()})},{merge:true});
  const admins = await db.collection('marketplaceRoles').where('rol','==','admin').where('activo','==',true).get();
  for (const admin of admins.docs) await addNotification(admin.id,'Nueva solicitud de vendedor',`${tiendaNombre} solicitó incorporarse a MOTI GO Marketplace.`,{tipo:'solicitud_vendedor',vendedorId:uid});
  return {ok:true,estado:'pendiente'};
});

export const marketplaceListarSolicitudesVendedor = onCall({region:REGION}, async request => {
  const uid = requireAuth(request); await requireRole(uid,['admin']);
  const [apps, profiles] = await Promise.all([db.collection('marketplaceSolicitudesVendedor').limit(300).get(),db.collection('marketplacePerfiles').limit(300).get()]);
  const map = new Map();
  for (const d of profiles.docs) { const p=d.data(); if(p.verificadoAdmin!==true && (p.activo===true || p.estadoVendedor==='pendiente')) map.set(d.id,{uid:d.id,...p,estadoVendedor:p.estadoVendedor||'requiere_revision_legacy',legacy:true}); }
  for (const d of apps.docs) { const a=d.data(),p=profiles.docs.find(x=>x.id===d.id)?.data()||{}; map.set(d.id,{...p,...a,uid:d.id,estadoVendedor:p.estadoVendedor||a.estado||'pendiente',legacy:false}); }
  return {applications:[...map.values()].filter(a=>a.estadoVendedor!=='rechazada'&&a.estadoVendedor!=='suspendida').sort((a,b)=>{const ta=a.actualizadoEn?.toMillis?.()||0,tb=b.actualizadoEn?.toMillis?.()||0;return tb-ta;})};
});

export const marketplaceResolverSolicitudVendedor = onCall({region:REGION}, async request => {
  const adminUid=requireAuth(request); await requireRole(adminUid,['admin']);
  const uid=String(request.data?.uid||'').trim(),decision=String(request.data?.decision||''),motivo=String(request.data?.motivo||'').trim();
  if(!uid||uid===adminUid||!['aprobar','rechazar','suspender'].includes(decision)) throw new HttpsError('invalid-argument','Solicitud o decisión inválida.');
  const profileRef=db.doc(`marketplacePerfiles/${uid}`),appRef=db.doc(`marketplaceSolicitudesVendedor/${uid}`);
  const [ps,as]=await Promise.all([profileRef.get(),appRef.get()]); if(!ps.exists&&!as.exists)throw new HttpsError('not-found','No se encontró la solicitud del vendedor.');
  const now=FieldValue.serverTimestamp();
  if(decision==='aprobar'){
    const source={...(as.exists?as.data():{}),...(ps.exists?ps.data():{})};
    await profileRef.set({uid,nombre:source.nombre||'',email:source.email||'',telefono:source.telefono||'',tiendaNombre:source.tiendaNombre||'',metodoAbastecimiento:source.metodoAbastecimiento||'recoleccion_motigo',direccionVendedor:source.direccionVendedor||'',zonaVendedor:source.zonaVendedor||'',latitud:source.latitud??null,longitud:source.longitud??null,rol:'vendedor',activo:true,verificadoAdmin:true,estadoVendedor:'aprobado',aprobadoPor:adminUid,aprobadoEn:now,actualizadoEn:now},{merge:true});
    await db.doc(`marketplaceRoles/${uid}`).set({rol:'vendedor',activo:true,actualizadoEn:now},{merge:true});
    if(as.exists)await appRef.set({estado:'aprobada',resueltaPor:adminUid,resueltaEn:now,actualizadoEn:now},{merge:true});
    await addNotification(uid,'Solicitud aprobada','Tu negocio fue autorizado. Ya puedes acceder al panel de vendedor de MOTI GO Marketplace.',{tipo:'vendedor_aprobado'});
  } else if(decision==='rechazar') {
    await profileRef.set({activo:false,verificadoAdmin:false,estadoVendedor:'rechazada',motivoRechazo:motivo,actualizadoEn:now},{merge:true});
    await appRef.set({estado:'rechazada',motivo,resueltaPor:adminUid,resueltaEn:now,actualizadoEn:now},{merge:true});
    await addNotification(uid,'Solicitud no aprobada',motivo||'Tu solicitud de incorporación no fue aprobada.',{tipo:'vendedor_rechazado'});
  } else {
    await profileRef.set({activo:false,estadoVendedor:'suspendida',suspendidoPor:adminUid,suspendidoEn:now,actualizadoEn:now},{merge:true});
    await addNotification(uid,'Cuenta de vendedor suspendida','Tu panel de vendedor fue suspendido temporalmente. Contacta al administrador de Marketplace.',{tipo:'vendedor_suspendido'});
  }
  return {ok:true,decision};
});

// Aceptación segura y única para pedidos normales y de lista de espera.
// Se ejecuta en servidor para evitar que reglas de cliente bloqueen una
// aceptación válida por diferencias en campos secundarios del pedido.
export const motiGoAceptarPedido = onCall(
  { region: REGION },
  async request => {
    const uid = requireAuth(request);
    const pedidoId = String(request.data?.pedidoId || '').trim();
    const esListaEspera = request.data?.esListaEspera === true;
    if (!pedidoId) throw new HttpsError('invalid-argument', 'Falta el identificador del pedido.');

    const pedidoRef = db.doc(`pedidos/${pedidoId}`);
    const driverRef = db.doc(`usuarios/${uid}`);
    const waitRef = db.doc(`listaEsperaMandaditos/${pedidoId}`);

    return db.runTransaction(async tx => {
      const [pedidoSnap, driverSnap, waitSnap] = await Promise.all([
        tx.get(pedidoRef),
        tx.get(driverRef),
        esListaEspera ? tx.get(waitRef) : Promise.resolve(null)
      ]);

      if (!pedidoSnap.exists) throw new HttpsError('not-found', 'El pedido ya no existe.');
      if (!driverSnap.exists) throw new HttpsError('permission-denied', 'No existe el perfil del repartidor.');

      const pedido = pedidoSnap.data() || {};
      const driver = driverSnap.data() || {};
      if (driver.tipo !== 'repartidor' || driver.verificado !== true) {
        throw new HttpsError('permission-denied', 'Solo un repartidor verificado puede aceptar pedidos.');
      }
      if (driver.estadoServicio !== 'disponible' || driver.viajeActivo) {
        throw new HttpsError('failed-precondition', 'El repartidor ya no está disponible.');
      }

      if (esListaEspera) {
        if (!waitSnap?.exists) throw new HttpsError('not-found', 'La oferta de lista de espera ya no existe.');
        const oferta = waitSnap.data() || {};
        const expira = oferta.ofertaExpiraEn?.toMillis?.() || 0;
        if (oferta.estado !== 'ofertado' || oferta.repartidorId !== uid || !expira || expira <= Date.now()) {
          throw new HttpsError('failed-precondition', 'La oferta ya venció o fue retirada.');
        }
        if (pedido.estado !== 'sin_repartidor' || pedido.repartidorId != null) {
          throw new HttpsError('failed-precondition', 'El pedido ya no está disponible.');
        }
      } else if (pedido.estado !== 'solicitud_repartidor' || pedido.repartidorId !== uid) {
        throw new HttpsError('failed-precondition', 'La solicitud ya venció o no está asignada a este repartidor.');
      }

      const esFundador = driver.esFundador === true;
      const nombreRepartidor = String(driver.nombre || request.auth.token?.name || '').slice(0, 100);
      const ahora = FieldValue.serverTimestamp();
      tx.update(pedidoRef, {
        estado: 'asignado',
        repartidorId: uid,
        repartidorNombre: nombreRepartidor,
        esFundador,
        repartidorEsFundador: esFundador,
        fundadorId: esFundador ? uid : null,
        fundadorNombre: esFundador ? nombreRepartidor : null,
        fechaAsignacion: ahora,
        actualizadoEn: ahora
      });

      if (esListaEspera) {
        tx.update(waitRef, {
          estado: 'asignado',
          repartidorId: uid,
          repartidorNombre: nombreRepartidor,
          asignadoEn: ahora,
          actualizadoEn: ahora
        });
      }

      tx.update(driverRef, {
        viajeActivo: { pedidoId, estado: 'asignado', iniciadoEn: ahora },
        estadoServicio: 'ocupado',
        listaEsperaOfertaActiva: FieldValue.delete(),
        listaEsperaOfertaEn: FieldValue.delete(),
        actualizadoEn: ahora
      });

      return { ok: true, pedidoId, repartidorId: uid, repartidorNombre: nombreRepartidor, esListaEspera };
    });
  }
);

export const motiGoListaEsperaNuevaSolicitud = onDocumentCreated(
  { document: 'listaEsperaMandaditos/{pedidoId}', region: REGION },
  async () => motiProcesarColaListaEspera()
);

export const motiGoListaEsperaEstadoRepartidor = onDocumentWritten(
  { document: 'usuarios/{uid}', region: REGION },
  async event => {
    const before = event.data?.before?.exists ? event.data.before.data() : {};
    const after = event.data?.after?.exists ? event.data.after.data() : null;
    if (!after || after.tipo !== 'repartidor') return;

    // Un repartidor solo está realmente disponible cuando está verificado,
    // el servicio está disponible y no conserva un viaje activo.
    // Al finalizar un viaje, estadoServicio puede seguir en "disponible";
    // por eso también debemos detectar la transición viajeActivo -> null.
    const estabaDisponible = before.tipo === 'repartidor'
      && before.verificado === true
      && before.estadoServicio === 'disponible'
      && !before.viajeActivo;
    const estaDisponible = after.verificado === true
      && after.estadoServicio === 'disponible'
      && !after.viajeActivo;

    if (estaDisponible && !estabaDisponible) {
      await db.doc(`usuarios/${event.params.uid}`).set({
        listaEsperaDisponibleDesde: FieldValue.serverTimestamp()
      }, { merge: true });
      await motiProcesarColaListaEspera();
      return;
    }

    // Si el repartidor deja de estar realmente disponible durante una oferta,
    // liberamos esa oferta para que la cola pueda continuar con otro candidato.
    if ((!estaDisponible) && after.listaEsperaOfertaActiva) {
      await motiLiberarOfertaListaEspera(
        after.listaEsperaOfertaActiva,
        event.params.uid,
        'repartidor_ocupado'
      );
      await motiProcesarColaListaEspera();
    }
  }
);

export const motiGoListaEsperaCambios = onDocumentWritten(
  { document: 'listaEsperaMandaditos/{pedidoId}', region: REGION },
  async event => {
    const before = event.data?.before?.exists ? event.data.before.data() : {};
    const after = event.data?.after?.exists ? event.data.after.data() : null;
    if (!after || before.estado === after.estado) return;

    if (['asignado', 'cancelado', 'retirado'].includes(after.estado) && after.repartidorId) {
      const driverRef = db.doc(`usuarios/${after.repartidorId}`);
      const driverSnap = await driverRef.get();
      if (after.estado === 'asignado' && driverSnap.exists) {
        await driverRef.set({
          estadoServicio: 'ocupado',
          viajeActivo: {
            pedidoId: event.params.pedidoId,
            estado: 'asignado',
            iniciadoEn: FieldValue.serverTimestamp()
          },
          listaEsperaOfertaActiva: FieldValue.delete(),
          listaEsperaOfertaEn: FieldValue.delete(),
          actualizadoEn: FieldValue.serverTimestamp()
        }, { merge: true });
      } else if (driverSnap.exists && driverSnap.data()?.listaEsperaOfertaActiva === event.params.pedidoId) {
        await driverRef.update({
          listaEsperaOfertaActiva: FieldValue.delete(),
          listaEsperaOfertaEn: FieldValue.delete(),
          actualizadoEn: FieldValue.serverTimestamp()
        });
      }
      if (after.estado === 'cancelado' || after.estado === 'retirado') {
        await db.doc(`listaEsperaMandaditos/${event.params.pedidoId}`).update({
          repartidorId: FieldValue.delete(),
          repartidorNombre: FieldValue.delete(),
          ofertaExpiraEn: FieldValue.delete(),
          ofertaToken: FieldValue.delete(),
          actualizadoEn: FieldValue.serverTimestamp()
        });
      }
      if (after.estado === 'asignado') {
        await motiProcesarColaListaEspera();
        return;
      }
    }

    if (after.estado === 'disponible' || after.estado === 'cancelado' || after.estado === 'retirado') {
      await motiProcesarColaListaEspera();
    }
  }
);

export const motiGoResponderOfertaListaEspera = onCall(
  { region: REGION },
  async request => {
    const uid = requireAuth(request);
    const pedidoId = String(request.data?.pedidoId || '');
    const accion = String(request.data?.accion || '');
    if (!pedidoId || !['rechazar', 'expirar'].includes(accion)) {
      throw new HttpsError('invalid-argument', 'Solicitud de respuesta inválida.');
    }

    const driverSnap = await db.doc(`usuarios/${uid}`).get();
    if (!driverSnap.exists || driverSnap.data()?.tipo !== 'repartidor'
      || driverSnap.data()?.verificado !== true) {
      throw new HttpsError('permission-denied', 'Solo un repartidor verificado puede responder esta solicitud.');
    }

    const liberada = await motiLiberarOfertaListaEspera(pedidoId, uid, accion);
    if (liberada) await motiProcesarColaListaEspera();
    return { ok: true, liberada };
  }
);

export const motiGoListaEsperaVigilarExpiraciones = onSchedule(
  { region: REGION, schedule: 'every 1 minutes', timeZone: 'America/Mexico_City' },
  async () => {
    const ahora = Timestamp.now();
    const ofertasActivas = await db.collection('listaEsperaMandaditos')
      .where('estado', '==', 'ofertado')
      .limit(200)
      .get();

    for (const docSnap of ofertasActivas.docs) {
      const data = docSnap.data() || {};
      const expira = data.ofertaExpiraEn?.toMillis?.() || 0;
      const uid = data.repartidorId;
      if (uid && expira > 0 && expira <= ahora.toMillis()) {
        await motiLiberarOfertaListaEspera(docSnap.id, uid, 'expirada');
      }
    }
    await motiProcesarColaListaEspera();
  }
);

// =============================================================
// COMPRAS MARKETPLACE POR TRANSFERENCIA BANCARIA DIRECTA
// Cada tienda recibe su pedido individual. El envío asignado a
// cada tienda queda como deuda del vendedor con MOTI GO.
// =============================================================
export const marketplaceCrearPedidosTransferencia = onCall({region:REGION}, async request => {
  const uid=requireAuth(request), input=request.data||{}, rows=Array.isArray(input.items)?input.items:[];
  if(!rows.length||rows.length>50) throw new HttpsError('invalid-argument','El carrito está vacío o contiene demasiados artículos.');
  if(!['domicilio','almacen'].includes(input.modoEntrega)) throw new HttpsError('invalid-argument','Modalidad de entrega inválida.');
  if(!String(input.nombreRecibe||'').trim()||!String(input.telefono||'').trim()) throw new HttpsError('invalid-argument','Faltan el nombre o teléfono de contacto.');
  if(input.modoEntrega==='domicilio'&&(!String(input.direccion||'').trim()||!String(input.zona||'').trim()||!String(input.codigoPostal||'').trim())) throw new HttpsError('invalid-argument','Completa dirección, localidad y código postal.');
  const config=await getOperationConfig(); let coverage=null;
  if(input.modoEntrega==='domicilio'){
    const zone=String(input.zona).trim().toLowerCase(),cp=String(input.codigoPostal).trim(),municipality=String(input.municipio||'').trim().toLowerCase();
    const structured=Array.isArray(config.zonasCobertura)&&config.zonasCobertura.length?config.zonasCobertura.filter(z=>z.activa!==false):null;
    if(structured){coverage=structured.find(z=>String(z.localidad||z.nombre||'').trim().toLowerCase()===zone&&String(z.codigoPostal||'').trim()===cp&&(!municipality||String(z.municipio||'Ostuacán').trim().toLowerCase()===municipality));if(!coverage)throw new HttpsError('failed-precondition','La localidad y el código postal no coinciden con una zona de cobertura activa.');}
    else {const allowed=(config.zonasPermitidas||[]).map(x=>String(x).trim().toLowerCase());if(!allowed.includes(zone))throw new HttpsError('failed-precondition','La localidad no está habilitada para entregas.');}
  }
  const grouped=new Map(), seen=new Set();
  for (const row of rows) {
    const productId = String(row.productoId || '');
    const qty = Number(row.cantidad);
    const rawVariantIndex = row.varianteIndex;
    const selectedVariantIndex = rawVariantIndex === null || rawVariantIndex === undefined || rawVariantIndex === ''
      ? null
      : Number(rawVariantIndex);

    if (!productId || !Number.isInteger(qty) || qty < 1 || qty > 100) {
      throw new HttpsError('invalid-argument', 'Producto o cantidad inválida.');
    }
    if (selectedVariantIndex !== null && (!Number.isInteger(selectedVariantIndex) || selectedVariantIndex < 0)) {
      throw new HttpsError('invalid-argument', 'La variante seleccionada no es válida.');
    }

    const cartKey = `${productId}__${selectedVariantIndex === null ? 'base' : selectedVariantIndex}`;
    if (seen.has(cartKey)) {
      throw new HttpsError('invalid-argument', 'No repitas el mismo producto y variante en el carrito.');
    }
    seen.add(cartKey);

    const snap = await db.doc(`marketplaceProductos/${productId}`).get();
    if (!snap.exists) throw new HttpsError('not-found', 'Uno de los productos ya no existe.');

    const product = snap.data() || {};
    const sellerId = String(product.vendedorId || product.propietarioId || '');
    if (product.activo !== true || !sellerId || sellerId === uid) {
      throw new HttpsError('failed-precondition', `El producto ${product.nombre || ''} no está disponible para esta compra.`);
    }

    const price = Number(product.precio);
    if (!Number.isFinite(price) || price < 0) {
      throw new HttpsError('failed-precondition', `El precio de ${product.nombre || 'un producto'} no es válido.`);
    }

    const productVariants = Array.isArray(product.variantes) ? product.variantes : [];
    let variantName = '';
    if (productVariants.length > 0) {
      if (selectedVariantIndex === null || selectedVariantIndex >= productVariants.length) {
        throw new HttpsError('invalid-argument', `Selecciona una variante para ${product.nombre}.`);
      }
      const selectedVariant = productVariants[selectedVariantIndex];
      const availableVariantStock = Number(selectedVariant.stock || 0) - Number(selectedVariant.reservado || 0);
      if (availableVariantStock < qty) {
        throw new HttpsError('failed-precondition', `No hay existencias suficientes de ${selectedVariant.nombre || 'la variante'} de ${product.nombre}.`);
      }
      variantName = String(selectedVariant.nombre || [selectedVariant.talla, selectedVariant.color].filter(Boolean).join(' · '));
    } else if (selectedVariantIndex !== null) {
      throw new HttpsError('invalid-argument', 'La variante seleccionada ya no existe.');
    }

    const item = {
      productoId: productId,
      varianteIndex: selectedVariantIndex,
      varianteNombre: variantName,
      nombre: String(product.nombre || 'Producto'),
      precioSnapshot: money(price),
      cantidad: qty,
      imagenes: Array.isArray(product.imagenes) ? product.imagenes.slice(0, 8) : [product.imagenUrl].filter(Boolean),
      vendedorId: sellerId,
      vendedorNombre: String(product.vendedorNombre || product.tiendaNombre || 'Vendedor local')
    };

    if (!grouped.has(sellerId)) grouped.set(sellerId, []);
    grouped.get(sellerId).push(item);
  }
  const sellerIds=[...grouped.keys()];
  const [profiles,bankAccounts,sellerRoles]=await Promise.all([
    Promise.all(sellerIds.map(id=>db.doc(`marketplacePerfiles/${id}`).get())),
    Promise.all(sellerIds.map(id=>db.doc(`marketplaceCuentasBancarias/${id}`).get())),
    Promise.all(sellerIds.map(id=>db.doc(`marketplaceRoles/${id}`).get()))
  ]);
  const groups=sellerIds.map((sellerId,i)=>{
    const profile=profiles[i].data()||{},bank=bankAccounts[i].data()||{};
    if(!profiles[i].exists||profile.activo!==true||profile.verificadoAdmin!==true||profile.estadoVendedor!=='aprobado'||!sellerRoles[i].exists||sellerRoles[i].data()?.rol!=='vendedor'||sellerRoles[i].data()?.activo!==true)throw new HttpsError('failed-precondition','Una tienda no está aprobada para vender.');
    if(!bankAccounts[i].exists||bank.activa!==true||!bank.banco||!bank.titular||!bank.cuenta)throw new HttpsError('failed-precondition',`La tienda ${profile.tiendaNombre||profile.nombre||sellerId} todavía no configuró su cuenta bancaria.`);
    return {sellerId,sellerName:String(profile.tiendaNombre||profile.nombre||grouped.get(sellerId)[0].vendedorNombre),items:grouped.get(sellerId),bank:{banco:String(bank.banco),titular:String(bank.titular),cuenta:String(bank.cuenta),tipo:String(bank.tipo||'CLABE'),referencia:String(bank.referencia||'')}};
  });
  const totalDelivery=input.modoEntrega==='domicilio'?(()=>{const key=`${String(input.municipio||coverage?.municipio||'').trim()}::${String(input.zona||'').trim()}`;const exact=Number(config.tarifasPorZona?.[key]??config.tarifasPorZona?.[String(input.zona||'').trim()]);return Number.isFinite(exact)?exact:Number(config.tarifaEntregaBase);})():0;
  if(!Number.isFinite(totalDelivery)||totalDelivery<0)throw new HttpsError('failed-precondition','No hay tarifa de entrega configurada para esta localidad.');
  const totalCents=Math.round(totalDelivery*100),baseShare=Math.floor(totalCents/groups.length),remainder=totalCents-baseShare*groups.length;
  const effectiveZone=input.modoEntrega==='almacen'?'Almacén central':String(input.zona).trim(),effectiveMunicipality=input.modoEntrega==='almacen'?'':String(coverage?.municipio||input.municipio||'').trim();
  const win=deliveryWindow(config,effectiveZone,effectiveMunicipality);
  const orderRefs=groups.map(()=>db.collection('marketplacePedidos').doc()),requestRefs=groups.map(()=>db.collection('marketplaceSolicitudesTienda').doc());
  const productRefs=[...new Set(groups.flatMap(g=>g.items.map(i=>i.productoId)))].map(id=>db.doc(`marketplaceProductos/${id}`));
  await db.runTransaction(async tx=>{
    const snaps=[];for(const ref of productRefs)snaps.push(await tx.get(ref));
    const byId=new Map(productRefs.map((ref,i)=>[ref.id,snaps[i]]));
    const updates=new Map();for(const g of groups)for(const item of g.items){const snap=byId.get(item.productoId);if(!snap?.exists)throw new HttpsError('not-found',`El producto ${item.nombre} ya no existe.`);const p=snap.data();if(p.activo!==true||Number(p.stock??p.existencia??0)-Number(p.reservado||0)<item.cantidad)throw new HttpsError('aborted',`La existencia de ${item.nombre} cambió. Actualiza tu carrito.`);if(!updates.has(item.productoId))updates.set(item.productoId,{ref:db.doc(`marketplaceProductos/${item.productoId}`),data:p,qty:0,variants:{}});const u=updates.get(item.productoId);u.qty+=item.cantidad;if(item.varianteIndex!==null){const v=(p.variantes||[])[item.varianteIndex];if(!v)throw new HttpsError('aborted',`La variante ${item.varianteNombre} ya no existe.`);u.variants[item.varianteIndex]=(u.variants[item.varianteIndex]||0)+item.cantidad;}}for(const u of updates.values()){if(Number(u.data.stock??u.data.existencia??0)-Number(u.data.reservado||0)<u.qty)throw new HttpsError('aborted','La existencia total de uno de los productos cambió.');for(const [idx,qty] of Object.entries(u.variants)){const v=(u.data.variantes||[])[Number(idx)];if(Number(v.stock||0)-Number(v.reservado||0)<qty)throw new HttpsError('aborted',`La variante ${v.nombre||''} ya no tiene existencia suficiente.`);}const patch={reservado:FieldValue.increment(u.qty),actualizadoEn:FieldValue.serverTimestamp()};if(Object.keys(u.variants).length){const variants=[...(u.data.variantes||[])];for(const [idx,qty] of Object.entries(u.variants))variants[Number(idx)]={...variants[Number(idx)],reservado:Number(variants[Number(idx)].reservado||0)+qty};patch.variantes=variants;}tx.update(u.ref,patch);}
    groups.forEach((g,i)=>{
      const subtotal=money(g.items.reduce((sum,x)=>sum+x.precioSnapshot*x.cantidad,0)),share=money((baseShare+(i===groups.length-1?remainder:0))/100),total=money(subtotal+share),orderRef=orderRefs[i],requestRef=requestRefs[i];
      const order={folio:`MPT-${Date.now().toString().slice(-7)}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`,tipoPago:'transferencia',clienteId:uid,clienteEmail:String(request.auth.token.email||''),vendedorId:g.sellerId,vendedorIds:[g.sellerId],vendedorNombre:g.sellerName,items:g.items,subtotal,envioMonto:share,total,moneda:'MXN',modoEntrega:input.modoEntrega,nombreRecibe:String(input.nombreRecibe).trim(),telefono:String(input.telefono).trim(),direccion:String(input.direccion||'').trim(),referencias:String(input.referencias||'').trim(),zona:effectiveZone,municipio:effectiveMunicipality,codigoPostal:String(input.codigoPostal||'').trim(),destinoLat:input.destinoLat!==null&&input.destinoLat!==undefined&&Number.isFinite(Number(input.destinoLat))?Number(input.destinoLat):null,destinoLng:input.destinoLng!==null&&input.destinoLng!==undefined&&Number.isFinite(Number(input.destinoLng))?Number(input.destinoLng):null,notas:String(input.notas||'').trim().slice(0,500),cuentaTransferencia:g.bank,estado:'esperando_vendedores',pagoEstado:'pendiente_confirmacion',reservaActiva:true,fechaEstimadaDesde:Timestamp.fromDate(win.desde),fechaEstimadaHasta:Timestamp.fromDate(win.hasta),creadoEn:FieldValue.serverTimestamp(),actualizadoEn:FieldValue.serverTimestamp()};
      const profileForSeller=profiles[sellerIds.indexOf(g.sellerId)].data()||{};const requestDoc={pedidoId:orderRef.id,folio:order.folio,vendedorId:g.sellerId,vendedorNombre:g.sellerName,clienteId:uid,nombreRecibe:order.nombreRecibe,direccionVendedor:String(profileForSeller.direccionVendedor||''),zonaVendedor:String(profileForSeller.zonaVendedor||'Cabecera municipal'),latitud:profileForSeller.latitud??null,longitud:profileForSeller.longitud??null,productosResumen:g.items.map(x=>`${x.nombre} × ${x.cantidad}`).join(', '),items:g.items,estado:'pendiente_confirmacion',pagoEstado:'pendiente_confirmacion',metodoAbastecimiento:profileForSeller.metodoAbastecimiento||'recoleccion_motigo',fechaEstimadaDesde:order.fechaEstimadaDesde,fechaEstimadaHasta:order.fechaEstimadaHasta,creadoEn:FieldValue.serverTimestamp(),actualizadoEn:FieldValue.serverTimestamp()};
      tx.create(orderRef,order);tx.create(requestRef,requestDoc);
    });
  });
  await Promise.all(groups.map((g,i)=>addNotification(g.sellerId,'Nueva solicitud de compra',`Recibiste el pedido ${orderRefs[i].id}. Espera la confirmación del pago antes de preparar los productos.`,{pedidoId:orderRefs[i].id,tipo:'pedido_transferencia'}).catch(()=>{})));
  return {ok:true,totalPedidos:orderRefs.length,pedidos:orderRefs.map((ref,i)=>({pedidoId:ref.id,vendedorId:groups[i].sellerId,folio:`Pedido ${i+1}`})),totalProductos:money(groups.reduce((sum,g)=>sum+g.items.reduce((n,x)=>n+x.precioSnapshot*x.cantidad,0),0)),envioTotal:money(totalDelivery)};
});

export const marketplaceVendedorConfirmarDisponibilidad = onCall({region:REGION},async request=>{
  const uid=requireAuth(request);await requireRole(uid,['vendedor']);const solicitudId=String(request.data?.solicitudId||''),accion=String(request.data?.accion||''),motivo=String(request.data?.motivo||'').trim();
  if(!solicitudId||!['confirmar','rechazar'].includes(accion))throw new HttpsError('invalid-argument','Solicitud o acción inválida.');if(accion==='rechazar'&&!motivo)throw new HttpsError('invalid-argument','Escribe el motivo por el que no puedes surtir el pedido.');
  const reqRef=db.doc(`marketplaceSolicitudesTienda/${solicitudId}`),reqSnap=await reqRef.get();if(!reqSnap.exists||reqSnap.data().vendedorId!==uid)throw new HttpsError('not-found','No se encontró tu solicitud de compra.');
  const reqData=reqSnap.data(),orderRef=db.doc(`marketplacePedidos/${reqData.pedidoId}`);
  await db.runTransaction(async tx=>{
    const rs=await tx.get(reqRef),os=await tx.get(orderRef);if(!rs.exists||!os.exists)throw new HttpsError('not-found','No se encontró la solicitud o el pedido.');const r=rs.data(),o=os.data();
    if(r.vendedorId!==uid||r.estado!=='pendiente_confirmacion'||o.pagoEstado!=='pendiente_confirmacion')throw new HttpsError('failed-precondition','La solicitud ya fue procesada o no está pendiente de confirmación.');
    if(accion==='confirmar'){
      tx.update(reqRef,{estado:'pendiente_pago',pagoEstado:'pendiente',disponibilidadConfirmadaPor:uid,disponibilidadConfirmadaEn:FieldValue.serverTimestamp(),actualizadoEn:FieldValue.serverTimestamp()});
      tx.update(orderRef,{estado:'pendiente_pago',pagoEstado:'pendiente',disponibilidadConfirmadaEn:FieldValue.serverTimestamp(),actualizadoEn:FieldValue.serverTimestamp()});
    }else{
      const items=Array.isArray(o.items)?o.items:[],productIds=[...new Set(items.map(i=>i.productoId))],refs=productIds.map(id=>db.doc(`marketplaceProductos/${id}`)),snaps=[];for(const ref of refs)snaps.push(await tx.get(ref));
      const totals=new Map();for(const item of items){if(!totals.has(item.productoId))totals.set(item.productoId,{qty:0,variants:{}});const t=totals.get(item.productoId);t.qty+=Number(item.cantidad||0);if(item.varianteIndex!==null&&item.varianteIndex!==undefined)t.variants[item.varianteIndex]=(t.variants[item.varianteIndex]||0)+Number(item.cantidad||0);}
      totals.forEach((t,id)=>{const idx=refs.findIndex(ref=>ref.id===id),snap=snaps[idx];if(!snap.exists)return;const d=snap.data(),patch={reservado:Math.max(0,Number(d.reservado||0)-t.qty),actualizadoEn:FieldValue.serverTimestamp()};if(Object.keys(t.variants).length){const variants=[...(d.variantes||[])];for(const [storedVariantIndex,qty] of Object.entries(t.variants)){const index=Number(storedVariantIndex);const v=variants[index];if(v)variants[index]={...v,reservado:Math.max(0,Number(v.reservado||0)-qty)};}patch.variantes=variants;}tx.update(refs[idx],patch);});
      tx.update(reqRef,{estado:'cancelado',pagoEstado:'cancelado',motivoRechazoVendedor:motivo,rechazadoPorVendedor:uid,rechazadoEn:FieldValue.serverTimestamp(),actualizadoEn:FieldValue.serverTimestamp()});
      tx.update(orderRef,{estado:'cancelado',pagoEstado:'cancelado',reservaActiva:false,reservaLiberadaEn:FieldValue.serverTimestamp(),motivoCancelacion:motivo,actualizadoEn:FieldValue.serverTimestamp()});
    }
  });
  const o=(await orderRef.get()).data();await addNotification(o.clienteId,accion==='confirmar'?'Tienda confirmó tu pedido':'Tienda no puede surtir tu pedido',accion==='confirmar'?`El vendedor confirmó disponibilidad del pedido ${o.folio}. Ya puedes realizar la transferencia.`:`El vendedor no puede surtir el pedido ${o.folio}: ${motivo}`,{pedidoId:o.pedidoId||reqData.pedidoId,tipo:'disponibilidad'});
  return {ok:true,estado:accion==='confirmar'?'pendiente_pago':'cancelado'};
});

export const marketplaceEnviarComprobanteTransferencia = onCall({region:REGION},async request=>{
  const uid=requireAuth(request),pedidoId=String(request.data?.pedidoId||''),path=String(request.data?.archivoPath||''),url=String(request.data?.archivoUrl||'');
  if(!pedidoId||!path.startsWith(`marketplace-comprobantes/${uid}/${pedidoId}/`)||!url)throw new HttpsError('invalid-argument','El comprobante no corresponde a este pedido.');
  const ref=db.doc(`marketplacePedidos/${pedidoId}`),snap=await ref.get();if(!snap.exists||snap.data().clienteId!==uid)throw new HttpsError('not-found','No se encontró el pedido.');
  const order=snap.data();if(!['pendiente','rechazado'].includes(order.pagoEstado))throw new HttpsError('failed-precondition','Este pedido ya tiene un comprobante en revisión o un pago confirmado.');
  await ref.update({pagoEstado:'en_revision',estado:'pago_en_revision',comprobantePath:path,comprobanteUrl:url,comprobanteNombre:String(request.data?.archivoNombre||'comprobante').slice(0,120),comprobanteTipo:String(request.data?.archivoTipo||''),comprobanteEn:FieldValue.serverTimestamp(),actualizadoEn:FieldValue.serverTimestamp()});
  await addNotification(order.vendedorId,'Comprobante enviado',`El cliente envió el comprobante del pedido ${order.folio||pedidoId}. La preparación espera la verificación administrativa.`,{pedidoId,tipo:'comprobante'});
  return {ok:true,pagoEstado:'en_revision'};
});

export const marketplaceResolverPagoTransferencia = onCall({region:REGION},async request=>{
  const uid=requireAuth(request);await requireRole(uid,['admin']);const pedidoId=String(request.data?.pedidoId||''),accion=String(request.data?.accion||''),motivo=String(request.data?.motivo||'').trim();
  if(!pedidoId||!['aprobar','rechazar'].includes(accion))throw new HttpsError('invalid-argument','Acción de verificación inválida.');if(accion==='rechazar'&&!motivo)throw new HttpsError('invalid-argument','Escribe el motivo del rechazo.');
  const orderRef=db.doc(`marketplacePedidos/${pedidoId}`),debtRef=db.doc(`marketplaceDeudasVendedor/${pedidoId}`);
  const result=await db.runTransaction(async tx=>{
    const orderSnap=await tx.get(orderRef);if(!orderSnap.exists)throw new HttpsError('not-found','Pedido no encontrado.');const o=orderSnap.data();
    if(o.pagoEstado==='aprobado')return {already:true};if(o.pagoEstado!=='en_revision')throw new HttpsError('failed-precondition','El pedido no tiene un comprobante pendiente de revisión.');
    const reqSnap=await db.collection('marketplaceSolicitudesTienda').where('pedidoId','==',pedidoId).limit(1).get();if(reqSnap.empty)throw new HttpsError('failed-precondition','No se encontró la solicitud de preparación vinculada a este pedido.');
    if(accion==='aprobar'){
      const items=Array.isArray(o.items)?o.items:[],refs=items.map(i=>db.doc(`marketplaceProductos/${i.productoId}`)),snaps=[];for(const ref of refs)snaps.push(await tx.get(ref));
      items.forEach((item,i)=>{const p=snaps[i];if(!p.exists)throw new HttpsError('failed-precondition',`Falta el producto ${item.nombre}.`);const d=p.data();if(Number(d.stock??d.existencia??0)<Number(item.cantidad)||Number(d.reservado||0)<Number(item.cantidad))throw new HttpsError('failed-precondition',`No se puede confirmar inventario de ${item.nombre}.`);});
      const consumed=new Map();items.forEach(item=>{if(!consumed.has(item.productoId))consumed.set(item.productoId,{qty:0,variants:{}});const c=consumed.get(item.productoId);c.qty+=Number(item.cantidad||0);if(item.varianteIndex!==null&&item.varianteIndex!==undefined)c.variants[item.varianteIndex]=(c.variants[item.varianteIndex]||0)+Number(item.cantidad||0);});consumed.forEach((c,productId)=>{const index=refs.findIndex(ref=>ref.id===productId),d=snaps[index].data(),nextStock=Math.max(0,Number(d.stock??d.existencia??0)-c.qty),patch={stock:nextStock,existencia:nextStock,reservado:Math.max(0,Number(d.reservado||0)-c.qty),actualizadoEn:FieldValue.serverTimestamp()};if(Object.keys(c.variants).length){const variants=[...(d.variantes||[])];for(const [idx,qty] of Object.entries(c.variants)){const v=variants[Number(idx)];if(!v)throw new HttpsError('failed-precondition','Una variante del pedido ya no existe.');variants[Number(idx)]={...v,stock:Math.max(0,Number(v.stock||0)-qty),reservado:Math.max(0,Number(v.reservado||0)-qty)};}patch.variantes=variants;}tx.update(refs[index],patch);});
      tx.update(orderRef,{pagoEstado:'aprobado',estado:'esperando_vendedores',pagoVerificadoPor:uid,pagoVerificadoEn:FieldValue.serverTimestamp(),actualizadoEn:FieldValue.serverTimestamp()});
      if(!reqSnap.empty)tx.update(reqSnap.docs[0].ref,{pagoEstado:'aprobado',estado:'pendiente_preparacion',pagoVerificadoEn:FieldValue.serverTimestamp(),actualizadoEn:FieldValue.serverTimestamp()});
      if(Number(o.envioMonto||0)>0)tx.set(debtRef,{pedidoId,vendedorId:o.vendedorId,vendedorNombre:o.vendedorNombre,clienteId:o.clienteId,folio:o.folio,monto:o.envioMonto||0,concepto:'Servicio de entrega Marketplace',estado:'pendiente',creadoEn:FieldValue.serverTimestamp(),actualizadoEn:FieldValue.serverTimestamp()},{merge:true});
    }else{
      // Se conserva la reserva mientras el cliente corrige el comprobante.
      tx.update(orderRef,{pagoEstado:'rechazado',estado:'pendiente_pago',motivoRechazo:motivo,actualizadoEn:FieldValue.serverTimestamp()});
      if(!reqSnap.empty)tx.update(reqSnap.docs[0].ref,{pagoEstado:'rechazado',estado:'pago_rechazado',motivoRechazo:motivo,actualizadoEn:FieldValue.serverTimestamp()});
    }
    return {already:false};
  });
  const order=(await orderRef.get()).data();if(!result.already)await addNotification(order.clienteId,accion==='aprobar'?'Pago confirmado':'Comprobante rechazado',accion==='aprobar'?`Tu transferencia del pedido ${order.folio||pedidoId} fue confirmada.`:`El comprobante del pedido ${order.folio||pedidoId} fue rechazado: ${motivo}`,{pedidoId,tipo:'pago_transferencia'});
  if(accion==='aprobar'&&!result.already)await addNotification(order.vendedorId,'Pedido pagado y confirmado',`El pedido ${order.folio||pedidoId} ya puede prepararse. El envío de ${money(order.envioMonto||0)} quedó registrado como deuda con MOTI GO.`,{pedidoId,tipo:'deuda_envio'});
  return {ok:true,already:result.already,pagoEstado:accion==='aprobar'?'aprobado':'rechazado'};
});

// Registra una liquidación completa de las deudas pendientes de un vendedor.
export const marketplaceRegistrarLiquidacionVendedor = onCall({region:REGION},async request=>{
  const uid=requireAuth(request);await requireRole(uid,['admin']);const vendedorId=String(request.data?.vendedorId||''),ids=Array.isArray(request.data?.deudaIds)?request.data.deudaIds.map(String):[],referencia=String(request.data?.referencia||'').trim();
  if(!vendedorId||!ids.length||ids.length>200||!referencia)throw new HttpsError('invalid-argument','Faltan datos para registrar la liquidación.');
  const liquidacionRef=db.collection('marketplaceLiquidacionesVendedor').doc();let total=0;
  await db.runTransaction(async tx=>{const refs=ids.map(id=>db.doc(`marketplaceDeudasVendedor/${id}`)),snaps=[];for(const ref of refs)snaps.push(await tx.get(ref));const selected=[];snaps.forEach((snap,i)=>{if(!snap.exists)throw new HttpsError('not-found','Una deuda seleccionada ya no existe.');const d=snap.data();if(d.vendedorId!==vendedorId||d.estado!=='pendiente')throw new HttpsError('failed-precondition','Una deuda ya fue liquidada o pertenece a otro vendedor.');selected.push({ref:refs[i],data:d});});total=money(selected.reduce((sum,x)=>sum+Number(x.data.monto||0),0));for(const x of selected)tx.update(x.ref,{estado:'liquidada',liquidacionId:liquidacionRef.id,liquidadaPor:uid,liquidadaEn:FieldValue.serverTimestamp(),referenciaLiquidacion:referencia,actualizadoEn:FieldValue.serverTimestamp()});tx.create(liquidacionRef,{vendedorId,vendedorNombre:selected[0]?.data.vendedorNombre||vendedorId,deudaIds:ids,total,referencia,registradaPor:uid,estado:'registrada',creadoEn:FieldValue.serverTimestamp()});});
  await addNotification(vendedorId,'Liquidación registrada',`MOTI GO registró la liquidación de ${money(total)} correspondiente a tus servicios de entrega.`,{liquidacionId:liquidacionRef.id,tipo:'liquidacion'});return {ok:true,liquidacionId:liquidacionRef.id,total};
});
