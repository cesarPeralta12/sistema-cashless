package lat.proshop.cashless

import android.app.Application
import android.content.Context
import android.nfc.Tag
import androidx.compose.runtime.mutableStateOf
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.viewModelScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONObject
import java.util.UUID
import java.util.concurrent.atomic.AtomicBoolean

enum class Pantalla { Cargando, Servidor, Ingreso, Evento, Inicio }
// Pestañas de la app, en este orden: Ingreso (puerta y manillas), Recarga (cajas) y Cobro (puntos de consumo).
enum class Seccion(val etiqueta: String) { Ingreso("Ingreso"), Recarga("Recarga"), Cobro("Cobro") }

// Lo que identificó a la manilla: su chip (uid y el chip en sí, para grabarlo) o su código (QR o escrito a mano).
class Lectura(val uid: String? = null, val cod: String? = null, val tag: Tag? = null)

// Se espera que el cliente acerque su manilla; al leerla se ejecuta la acción.
// conCodigo: también se acepta escanear el QR o escribir el código (respaldo si el NFC falla).
class Espera(val titulo: String, val detalle: String, val conCodigo: Boolean = true, val accion: suspend (Lectura) -> Unit)

// Registro de chips en serie: cada chip que se acerca se vincula a la manilla siguiente y se le graba el enlace de saldo.
data class Registro(val cod: String, val ok: Boolean, val texto: String)
class Serie(val siguiente: Long, val hechos: List<Registro> = emptyList(), val claves: Map<String, String> = emptyMap())

// Resultado de una operación. Si "reintentar" no es nulo, no sabemos si se registró: se reintenta con el mismo identificador.
class Resultado(val ok: Boolean, val titulo: String, val lineas: List<String>, val reintentar: (() -> Unit)? = null)

class AppModel(app: Application) : AndroidViewModel(app) {
    val api = Api(app.getSharedPreferences("cashless", Context.MODE_PRIVATE))

    val pantalla = mutableStateOf(Pantalla.Cargando)
    val seccion = mutableStateOf(Seccion.Ingreso)
    val usuarios = mutableStateOf<List<Usuario>>(emptyList())
    val yo = mutableStateOf<Usuario?>(null)
    val estado = mutableStateOf<Estado?>(null)
    val espera = mutableStateOf<Espera?>(null)
    val leyendo = mutableStateOf(false)
    val resultado = mutableStateOf<Resultado?>(null)
    // Manilla leída en la sección Manillas (ficha con acciones).
    val manilla = mutableStateOf<Manilla?>(null)
    val aviso = mutableStateOf<String?>(null)
    val ocupado = mutableStateOf(false)
    val hayNfc = mutableStateOf(true)
    val nfcActivo = mutableStateOf(true)
    val serie = mutableStateOf<Serie?>(null)
    // Lo pone la actividad: abre el lector de QR de la cámara y entrega el texto leído.
    var escanear: (((String) -> Unit) -> Unit)? = null
    private val procesando = AtomicBoolean(false)

    init { iniciar() }

    private fun <T> trabajo(accion: suspend () -> T, listo: (T) -> Unit = {}) {
        if (ocupado.value) return
        ocupado.value = true
        viewModelScope.launch {
            try { listo(withContext(Dispatchers.IO) { accion() }) }
            catch (e: ApiError) { if (e.status == 401) salirLocal() else if (e.elegirEvento) irAElegirEvento(); aviso.value = e.message }
            catch (e: Exception) { aviso.value = e.message ?: "Algo salió mal" }
            finally { ocupado.value = false }
        }
    }

    fun iniciar() {
        pantalla.value = Pantalla.Cargando
        viewModelScope.launch {
            try {
                if (api.conSesion) {
                    withContext(Dispatchers.IO) { cargarYo() }
                    pantalla.value = pantallaTrasIngreso()
                } else {
                    cargarUsuarios()
                }
            } catch (e: ApiError) {
                if (e.status == 401) cargarUsuarios() else { aviso.value = e.message; pantalla.value = Pantalla.Servidor }
            }
        }
    }

    private suspend fun cargarUsuarios() {
        try {
            val a = withContext(Dispatchers.IO) { api.getLista("usuarios") }
            usuarios.value = (0 until a.length()).map { a.getJSONObject(it) }
                .filter { it.optBoolean("activo") && it.getString("rol") in (Roles.cobrar + Roles.recargar + Roles.manillas) }
                .map { Usuario(it.getString("id"), it.getString("nombre"), it.getString("rol"), it.optBoolean("pin")) }
            pantalla.value = Pantalla.Ingreso
        } catch (e: ApiError) {
            aviso.value = e.message
            pantalla.value = Pantalla.Servidor
        }
    }

    private fun cargarYo() {
        val u = api.get("yo")
        val usuario = Usuario(u.getString("id"), u.getString("nombre"), u.getString("rol"))
        val e = leerEstado(api.get("estado"))
        yo.value = usuario
        estado.value = e
        seccion.value = when (usuario.rol) {
            "admin", in Roles.manillas -> Seccion.Ingreso
            in Roles.recargar -> Seccion.Recarga
            else -> Seccion.Cobro
        }
    }

    // Sin evento elegido (varios abiertos o ninguno asignado) se muestra la lista de eventos.
    private fun pantallaTrasIngreso() = if (estado.value?.evento == null) Pantalla.Evento else Pantalla.Inicio

    private fun irAElegirEvento() {
        viewModelScope.launch {
            runCatching { withContext(Dispatchers.IO) { estado.value = leerEstado(api.get("estado")) } }
            pantalla.value = Pantalla.Evento
        }
    }

    fun cambiarEvento() = trabajo({ estado.value = leerEstado(api.get("estado")) }) { pantalla.value = Pantalla.Evento }

    fun elegirEvento(ev: Evento) = trabajo({
        api.post("sesion/evento", JSONObject().put("id", ev.id))
        estado.value = leerEstado(api.get("estado"))
        manilla.value = null
    }) { pantalla.value = pantallaTrasIngreso() }

    fun refrescar() = trabajo({ estado.value = leerEstado(api.get("estado")) })

    fun guardarServidor(url: String) {
        api.servidor = url
        api.olvidarSesion()
        iniciar()
    }

    fun ingresar(u: Usuario, clave: String) = trabajo({
        api.post("login", JSONObject().put("usuario", u.id).put("clave", clave))
        cargarYo()
    }) { pantalla.value = pantallaTrasIngreso() }

    fun salir() = trabajo({ runCatching { api.post("logout") } }) { salirLocal() }

    private fun salirLocal() {
        api.olvidarSesion()
        yo.value = null
        viewModelScope.launch { cargarUsuarios() }
    }

    // ---------- lectura de manillas ----------
    fun pedirManilla(titulo: String, detalle: String, conCodigo: Boolean = true, accion: suspend (Lectura) -> Unit) {
        resultado.value = null
        espera.value = Espera(titulo, detalle, conCodigo, accion)
    }

    fun cancelarEspera() { if (!procesando.get()) espera.value = null }

    // Llega desde el hilo de NFC.
    fun alLeerChip(tag: Tag) {
        if (serie.value != null && espera.value == null) { registrarEnSerie(tag); return }
        procesar(Lectura(uid = uidDe(tag), tag = tag))
    }

    // QR escaneado o código escrito a mano.
    fun alLeerCodigo(texto: String) {
        val cod = codDeQr(texto) ?: run { aviso.value = "Ese QR no es de una manilla."; return }
        if (espera.value?.conCodigo != true) return
        procesar(Lectura(cod = cod))
    }

    private fun procesar(l: Lectura) {
        val e = espera.value ?: return
        if (!procesando.compareAndSet(false, true)) return
        viewModelScope.launch {
            leyendo.value = true
            try {
                withContext(Dispatchers.IO) { e.accion(l) }
                espera.value = null
                if (resultado.value?.ok == true) pitar(true)
            } catch (x: ApiError) {
                espera.value = null
                if (x.status == 401) salirLocal() else if (x.elegirEvento) irAElegirEvento()
                if (resultado.value == null) resultado.value = Resultado(false, "No se pudo completar", listOf(x.message ?: ""))
                pitar(false)
            } catch (x: Exception) {
                espera.value = null
                resultado.value = Resultado(false, "No se pudo completar", listOf(x.message ?: "Error"))
                pitar(false)
            } finally {
                leyendo.value = false
                procesando.set(false)
            }
        }
    }

    // Datos de la manilla leída. Por código: la ficha si el perfil puede verla; si no, solo el código (el servidor valida al operar).
    private fun manillaDe(l: Lectura): JSONObject {
        if (l.cod != null) {
            return try { api.get("manillas/${l.cod}") } catch (e: ApiError) {
                if (e.status == 403) JSONObject().put("cod", l.cod) else throw e
            }
        }
        return api.get("chip/${l.uid}")
    }

    private fun pitar(ok: Boolean) {
        runCatching {
            val t = android.media.ToneGenerator(android.media.AudioManager.STREAM_NOTIFICATION, 90)
            t.startTone(if (ok) android.media.ToneGenerator.TONE_PROP_ACK else android.media.ToneGenerator.TONE_PROP_NACK, 180)
            android.os.Handler(android.os.Looper.getMainLooper()).postDelayed({ t.release() }, 400)
        }
    }

    // Puntos donde puedo operar: del tipo pedido, abiertos y (si tengo puntos asignados) solo los míos.
    fun misPuntos(tipo: String): List<String> {
        val e = estado.value ?: return emptyList()
        val yoId = yo.value?.id
        val delTipo = e.puntosInfo.filter { it.tipo == tipo && it.abierto }
        if (yo.value?.rol == "admin") return delTipo.map { it.nombre }
        val asignados = e.puntosInfo.filter { yoId != null && yoId in it.operadores }
        return (if (asignados.isEmpty()) delTipo else delTipo.filter { yoId in it.operadores }).map { it.nombre }
    }

    // ---------- cobro ----------
    fun cobrar(punto: String, items: Map<Long, Int>, monto: Double?) {
        val idem = UUID.randomUUID().toString()
        val m = estado.value?.moneda ?: "Bs"
        pedirManilla("Acerca la manilla", if (monto != null) "Cobro de ${dinero(m, monto)} en $punto" else "Cobro en $punto") { l ->
            val cod = manillaDe(l).getString("cod")
            enviarCobro(cod, punto, items, monto, idem)
        }
    }

    private fun enviarCobro(cod: String, punto: String, items: Map<Long, Int>, monto: Double?, idem: String) {
        val m = estado.value?.moneda ?: "Bs"
        val body = JSONObject().put("cod", cod).put("punto", punto).put("idem", idem)
        if (items.isNotEmpty()) body.put("items", JSONArray(items.map { (id, c) -> JSONObject().put("id", id).put("cant", c) }))
        else body.put("monto", monto)
        try {
            val r = api.post("cobros", body)
            val antes = r.getDouble("antes"); val saldo = r.getDouble("saldo")
            resultado.value = Resultado(true, "Pago aprobado", listOf("Manilla #$cod", "Cobrado: ${dinero(m, antes - saldo)}", "Saldo: ${dinero(m, saldo)}"))
            runCatching { estado.value = leerEstado(api.get("estado")) }
        } catch (e: ApiError) {
            resultado.value = if (e.red) Resultado(false, "Sin respuesta del servidor",
                listOf("No sabemos si el cobro se registró.", "Pulsa «Reintentar»: si ya se cobró, no se cobrará de nuevo.")) {
                trabajo({ enviarCobro(cod, punto, items, monto, idem) })
            } else Resultado(false, "Rechazado", listOf(e.message ?: ""))
        }
    }

    // ---------- recarga ----------
    fun recargar(monto: Double, metodo: String, punto: String?) {
        val idem = UUID.randomUUID().toString()
        val m = estado.value?.moneda ?: "Bs"
        pedirManilla("Acerca la manilla", "Recarga de ${dinero(m, monto)} · $metodo${punto?.let { " · $it" } ?: ""}") { l ->
            val cod = manillaDe(l).getString("cod")
            enviarRecarga(cod, monto, metodo, punto, idem)
        }
    }

    private fun enviarRecarga(cod: String, monto: Double, metodo: String, punto: String?, idem: String) {
        val m = estado.value?.moneda ?: "Bs"
        try {
            val body = JSONObject().put("cod", cod).put("monto", monto).put("metodo", metodo).put("idem", idem)
            if (punto != null) body.put("punto", punto)
            val r = api.post("recargas", body)
            resultado.value = Resultado(true, "Recarga registrada", listOf("Manilla #$cod", "${dinero(m, r.getDouble("antes"))} → ${dinero(m, r.getDouble("saldo"))}"))
        } catch (e: ApiError) {
            resultado.value = if (e.red) Resultado(false, "Sin respuesta del servidor",
                listOf("No sabemos si la recarga se registró.", "Pulsa «Reintentar»: si ya se cargó, no se cargará de nuevo.")) {
                trabajo({ enviarRecarga(cod, monto, metodo, punto, idem) })
            } else Resultado(false, "Rechazada", listOf(e.message ?: ""))
        }
    }

    // ---------- manillas ----------
    fun vincular(cod: String) {
        val c = cod.trim()
        val cod6 = codDeQr(c) ?: c
        pedirManilla("Acerca el chip", "Se vinculará a la manilla #$cod6", conCodigo = false) { l ->
            val tag = l.tag ?: return@pedirManilla
            val r = api.post("manillas/$cod6/chip", JSONObject().put("uid", l.uid))
            val grabado = enlaceDe(cod6)?.let { grabarEnlace(tag, it) } ?: "sin enlace"
            resultado.value = Resultado(true, "Chip vinculado", listOf("Manilla #${r.getString("cod")}", "Chip ${l.uid}",
                if (grabado == null) "Enlace de saldo grabado en el chip" else "No se grabó el enlace: $grabado"))
        }
    }

    fun consultar() {
        val m = estado.value?.moneda ?: "Bs"
        pedirManilla("Acerca la manilla", "") { l ->
            val r = manillaDe(l)
            val cort = r.optDouble("cortesia", 0.0)
            resultado.value = Resultado(r.getString("est") == "Activa", "Manilla #${r.getString("cod")}",
                listOfNotNull("Saldo: ${dinero(m, r.getDouble("saldo"))}", if (cort > 0) "Incluye ${dinero(m, cort)} de crédito incluido" else null, "Estado: ${r.getString("est")}"))
        }
    }

    // Lee la manilla y abre su ficha (titular, saldo y acciones según su estado).
    fun abrirFicha() {
        val m = estado.value?.moneda ?: "Bs"
        manilla.value = null
        pedirManilla("Acerca la manilla", "") { l ->
            // Ficha completa (titular, documento, entrada iPass, movimientos) si el perfil puede verla.
            val base = manillaDe(l)
            val full = if (base.has("movs")) base else runCatching { api.get("manillas/${base.getString("cod")}") }.getOrNull() ?: base
            manilla.value = leerManilla(full, m)
        }
    }

    private fun recargarManilla(cod: String) {
        val m = estado.value?.moneda ?: "Bs"
        manilla.value = leerManilla(api.get("manillas/$cod"), m)
    }

    fun activar(cod: String, cli: String, doc: String, tel: String, tipo: String?) = trabajo({
        val r = api.post("manillas/$cod/activar", JSONObject().put("cli", cli).put("doc", doc).put("tel", tel).put("tipo", tipo ?: ""))
        recargarManilla(cod)
        r
    }) { r ->
        val m = estado.value?.moneda ?: "Bs"
        val cort = r.optDouble("cortesia", 0.0)
        resultado.value = Resultado(true, "Manilla #$cod activada", listOfNotNull(cli.ifBlank { null }, if (cort > 0) "Recibió ${dinero(m, cort)} de crédito incluido" else null))
    }

    fun bloquear(cod: String, motivo: String = "") = trabajo({ api.post("manillas/$cod/bloquear", JSONObject().put("motivo", motivo)); runCatching { recargarManilla(cod) } }) {
        resultado.value = Resultado(true, "Manilla #$cod bloqueada", listOf("Ya no se puede usar. Si apareció, desbloquéala; si se perdió, repónla con otra."))
    }

    fun desbloquear(cod: String) = trabajo({ api.post("manillas/$cod/desbloquear"); recargarManilla(cod) }) {
        resultado.value = Resultado(true, "Manilla #$cod desbloqueada", listOf("Vuelve a usarse con su saldo."))
    }

    // Reponer una manilla perdida (ya bloqueada): se acerca la manilla nueva, que debe estar disponible y con su chip vinculado.
    fun reponer(perdida: String) {
        val m = estado.value?.moneda ?: "Bs"
        val p = perdida.trim()
        pedirManilla("Acerca la manilla NUEVA", "Recibirá el saldo y los datos de la manilla #$p") { l ->
            val nueva = try { manillaDe(l).getString("cod") } catch (e: ApiError) {
                if (e.status == 404) throw ApiError("La manilla nueva no tiene su chip vinculado. Vincúlalo primero (abajo, «Vincular chip»).", 404) else throw e
            }
            val r = api.post("manillas/$p/reponer", JSONObject().put("nueva", nueva))
            manilla.value = null
            resultado.value = Resultado(true, "Manilla repuesta", listOf("#$p → #$nueva", "Saldo traspasado: ${dinero(m, r.getDouble("saldo"))}"))
        }
    }

    // ---------- registro de chips en serie ----------
    // Enlace de consulta de saldo de una manilla (el mismo que lleva su QR impreso).
    private val claves = java.util.concurrent.ConcurrentHashMap<String, String>()
    private fun enlaceDe(cod: String): String? {
        val k = claves[cod] ?: runCatching {
            val n = cod.toLong()
            val a = api.getLista("etiquetas?desde=$n&hasta=$n")
            a.getJSONObject(0).getString("clave").also { claves[cod] = it }
        }.getOrNull() ?: return null
        return "${api.servidor}/saldo.html?c=$cod&k=$k"
    }

    fun empezarSerie(desde: Long) = trabajo({
        // Trae de una vez las claves de las próximas 500 manillas: así grabar cada chip no espera a la red.
        val a = api.getLista("etiquetas?desde=$desde&hasta=${desde + 499}")
        for (i in 0 until a.length()) a.getJSONObject(i).let { claves[it.getString("cod")] = it.getString("clave") }
    }) { serie.value = Serie(desde) }

    fun terminarSerie() { if (!procesando.get()) serie.value = null }
    fun saltarSerie(n: Long) { serie.value = serie.value?.let { Serie(n.coerceAtLeast(1), it.hechos) } }

    private fun registrarEnSerie(tag: Tag) {
        val s = serie.value ?: return
        if (!procesando.compareAndSet(false, true)) return
        val cod = codDeNumero(s.siguiente)
        val uid = uidDe(tag)
        viewModelScope.launch {
            leyendo.value = true
            try {
                // Primero se vincula en el servidor (si lo rechaza, el chip no se toca); después se graba el enlace.
                withContext(Dispatchers.IO) {
                    try { api.post("manillas/$cod/chip", JSONObject().put("uid", uid)) }
                    catch (e: ApiError) {
                        // La manilla aún no existe en el evento: se registra en el momento y se vincula.
                        if (e.status != 404) throw e
                        api.post("manillas/registrar", JSONObject().put("desde", s.siguiente).put("cantidad", 1))
                        api.post("manillas/$cod/chip", JSONObject().put("uid", uid))
                    }
                }
                val grabado = withContext(Dispatchers.IO) { enlaceDe(cod)?.let { grabarEnlace(tag, it) } ?: "sin enlace" }
                val r = Registro(cod, true, if (grabado == null) "Listo" else "Listo (sin enlace)")
                serie.value = Serie(s.siguiente + 1, listOf(r) + s.hechos)
                pitar(true)
            } catch (x: ApiError) {
                if (x.status == 401) { serie.value = null; salirLocal() }
                else serie.value = Serie(s.siguiente, listOf(Registro(cod, false, x.message ?: "Error")) + s.hechos)
                pitar(false)
            } finally {
                leyendo.value = false
                procesando.set(false)
            }
        }
    }

    // ---------- canje de entrada iPass ----------
    // Se lee el QR de la entrada (o se escribe su código) y luego se acerca la manilla que se le entrega.
    // iPass confirma la entrada; la manilla queda a nombre del titular con su tipo y crédito incluido.
    fun canjear(entrada: String) {
        val m = estado.value?.moneda ?: "Bs"
        // El QR de iPass trae un token firmado «TK1.<código>.<firma>»: se usa el código del medio.
        val crudo = entrada.trim()
        val ent = if (crudo.startsWith("TK1.") && crudo.count { it == '.' } >= 2) crudo.split('.')[1] else crudo
        if (ent.isEmpty()) return
        val corto = ent.substringAfterLast("code=").substringAfterLast('/').take(24)
        pedirManilla("Acerca la manilla", "Entrada $corto") { l ->
            val cod = try { manillaDe(l).getString("cod") } catch (e: ApiError) {
                if (e.status == 404 && l.uid != null) throw ApiError("Este chip no está registrado. Regístralo primero en «Registrar chips en serie».", 404) else throw e
            }
            val r = api.post("manillas/$cod/canjear", JSONObject().put("entrada", ent))
            val cort = r.optDouble("cortesia", 0.0)
            val tipo = r.optString("tipo").ifBlank { r.optString("tipoEntrada").let { if (it.isBlank()) "" else "$it (sin tipo de cliente)" } }
            resultado.value = Resultado(true, "Entrada canjeada", listOfNotNull("Manilla #$cod",
                r.optString("cli").ifBlank { null }, tipo.ifBlank { null },
                if (cort > 0) "Crédito incluido: ${dinero(m, cort)}" else null))
        }
    }
}
