package lat.proshop.cashless

import android.app.Application
import android.content.Context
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

enum class Pantalla { Cargando, Servidor, Ingreso, Inicio }
enum class Seccion { Cobrar, Recargar, Manillas }

// Se espera que el cliente acerque su manilla; al leerla se ejecuta la acción con el número del chip.
class Espera(val titulo: String, val detalle: String, val accion: suspend (String) -> Unit)

// Resultado de una operación. Si "reintentar" no es nulo, no sabemos si se registró: se reintenta con el mismo identificador.
class Resultado(val ok: Boolean, val titulo: String, val lineas: List<String>, val reintentar: (() -> Unit)? = null)

class AppModel(app: Application) : AndroidViewModel(app) {
    val api = Api(app.getSharedPreferences("cashless", Context.MODE_PRIVATE))

    val pantalla = mutableStateOf(Pantalla.Cargando)
    val seccion = mutableStateOf(Seccion.Cobrar)
    val usuarios = mutableStateOf<List<Usuario>>(emptyList())
    val yo = mutableStateOf<Usuario?>(null)
    val estado = mutableStateOf<Estado?>(null)
    val espera = mutableStateOf<Espera?>(null)
    val leyendo = mutableStateOf(false)
    val resultado = mutableStateOf<Resultado?>(null)
    val aviso = mutableStateOf<String?>(null)
    val ocupado = mutableStateOf(false)
    val hayNfc = mutableStateOf(true)
    val nfcActivo = mutableStateOf(true)
    private val procesando = AtomicBoolean(false)

    init { iniciar() }

    private fun <T> trabajo(accion: suspend () -> T, listo: (T) -> Unit = {}) {
        if (ocupado.value) return
        ocupado.value = true
        viewModelScope.launch {
            try { listo(withContext(Dispatchers.IO) { accion() }) }
            catch (e: ApiError) { if (e.status == 401) salirLocal(); aviso.value = e.message }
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
                    pantalla.value = Pantalla.Inicio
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
            in Roles.cobrar -> Seccion.Cobrar
            in Roles.recargar -> Seccion.Recargar
            else -> Seccion.Manillas
        }
    }

    fun refrescar() = trabajo({ estado.value = leerEstado(api.get("estado")) })

    fun guardarServidor(url: String) {
        api.servidor = url
        api.olvidarSesion()
        iniciar()
    }

    fun ingresar(u: Usuario, clave: String) = trabajo({
        api.post("login", JSONObject().put("usuario", u.id).put("clave", clave))
        cargarYo()
    }) { pantalla.value = Pantalla.Inicio }

    fun salir() = trabajo({ runCatching { api.post("logout") } }) { salirLocal() }

    private fun salirLocal() {
        api.olvidarSesion()
        yo.value = null
        viewModelScope.launch { cargarUsuarios() }
    }

    // ---------- lectura de manillas ----------
    fun pedirManilla(titulo: String, detalle: String, accion: suspend (String) -> Unit) {
        resultado.value = null
        espera.value = Espera(titulo, detalle, accion)
    }

    fun cancelarEspera() { if (!procesando.get()) espera.value = null }

    // Llega desde el hilo de NFC.
    fun alLeerChip(uid: String) {
        val e = espera.value ?: return
        if (!procesando.compareAndSet(false, true)) return
        viewModelScope.launch {
            leyendo.value = true
            try {
                withContext(Dispatchers.IO) { e.accion(uid) }
                espera.value = null
            } catch (x: ApiError) {
                espera.value = null
                if (x.status == 401) salirLocal()
                if (resultado.value == null) resultado.value = Resultado(false, "No se pudo completar", listOf(x.message ?: ""))
            } catch (x: Exception) {
                espera.value = null
                resultado.value = Resultado(false, "No se pudo completar", listOf(x.message ?: "Error"))
            } finally {
                leyendo.value = false
                procesando.set(false)
            }
        }
    }

    private fun codDeChip(uid: String): JSONObject = api.get("chip/$uid")

    // ---------- cobro ----------
    fun cobrar(punto: String, items: Map<Long, Int>, monto: Double?) {
        val idem = UUID.randomUUID().toString()
        val m = estado.value?.moneda ?: "Bs"
        pedirManilla("Acerca la manilla", if (monto != null) "Cobro de ${dinero(m, monto)} en $punto" else "Cobro en $punto") { uid ->
            val cod = codDeChip(uid).getString("cod")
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
    fun recargar(monto: Double, metodo: String) {
        val idem = UUID.randomUUID().toString()
        val m = estado.value?.moneda ?: "Bs"
        pedirManilla("Acerca la manilla", "Recarga de ${dinero(m, monto)} · $metodo") { uid ->
            val cod = codDeChip(uid).getString("cod")
            enviarRecarga(cod, monto, metodo, idem)
        }
    }

    private fun enviarRecarga(cod: String, monto: Double, metodo: String, idem: String) {
        val m = estado.value?.moneda ?: "Bs"
        try {
            val r = api.post("recargas", JSONObject().put("cod", cod).put("monto", monto).put("metodo", metodo).put("idem", idem))
            resultado.value = Resultado(true, "Recarga registrada", listOf("Manilla #$cod", "${dinero(m, r.getDouble("antes"))} → ${dinero(m, r.getDouble("saldo"))}"))
        } catch (e: ApiError) {
            resultado.value = if (e.red) Resultado(false, "Sin respuesta del servidor",
                listOf("No sabemos si la recarga se registró.", "Pulsa «Reintentar»: si ya se cargó, no se cargará de nuevo.")) {
                trabajo({ enviarRecarga(cod, monto, metodo, idem) })
            } else Resultado(false, "Rechazada", listOf(e.message ?: ""))
        }
    }

    // ---------- manillas ----------
    fun vincular(cod: String) {
        val c = cod.trim()
        pedirManilla("Acerca el chip", "Se vinculará a la manilla #$c") { uid ->
            val r = api.post("manillas/$c/chip", JSONObject().put("uid", uid))
            resultado.value = Resultado(true, "Chip vinculado", listOf("Manilla #${r.getString("cod")}", "Chip $uid"))
        }
    }

    fun consultar() {
        val m = estado.value?.moneda ?: "Bs"
        pedirManilla("Acerca la manilla", "Para ver su saldo") { uid ->
            val r = codDeChip(uid)
            resultado.value = Resultado(r.getString("est") == "Activa", "Manilla #${r.getString("cod")}",
                listOf("Saldo: ${dinero(m, r.getDouble("saldo"))}", "Estado: ${r.getString("est")}"))
        }
    }
}
